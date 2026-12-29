// Linux only. The run happens in an empty network, where even a database on this machine
// is out of reach. This passes one address through and nothing else:
//   app -> 127.0.0.1:5432 inside -> a Unix socket -> 127.0.0.1:5432 outside
// The outside end always dials the one address that passed the safety gate. Nothing the
// app sends can change where it goes.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { SIGNALS } from './cleanup.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';

async function forward(from, to) {
  const server = net.createServer({ allowHalfOpen: true }, (near) => {
    const far = net.connect({ ...to, allowHalfOpen: true });
    near.pipe(far).pipe(near);
    for (const [one, other] of [[near, far], [far, near]]) one.on('error', () => other.destroy()).on('close', () => other.destroy());
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(from, resolve));
  return server;
}
const answers = (to) => new Promise((resolve) => {
  const socket = net.connect(to);
  socket.on('connect', () => { socket.destroy(); resolve(true); }).on('error', () => resolve(false));
});

// Asked to stop: pass that on to the command if it is running, and always clean up on the way out.
let running = null, watching = false;
function watchForStop() {
  if (watching) return;
  watching = true;
  for (const name of Object.keys(SIGNALS)) process.on(name, () => (running ? running.kill(name) : process.exit(SIGNALS[name])));
}

// The outside end. Gives back the command that starts the inside end, or null if no database answers.
export async function openRelay({ hosts, port }) {
  for (const host of hosts) {
    if (!await answers({ host, port })) continue;
    // /tmp, because a Unix socket's path may only be about 100 characters long. mkdtemp makes it private to this user.
    watchForStop();
    const dir = fs.mkdtempSync(`/tmp/bmp-relay-${process.pid}-`);
    process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
    const server = await forward({ path: path.join(dir, 'db') }, { host, port });
    server.unref();
    return [process.execPath, fileURLToPath(import.meta.url), path.join(dir, 'db'), String(port), hosts.join()];
  }
  return null;
}

// Starts a command and gives back its exit code. The run inside does its own cleaning up when it is
// asked to stop, and needs the relay for that, so this end stays open until the run is gone.
export function runToEnd([command, ...args], options = {}) {
  watchForStop();
  running = spawn(command, args, { stdio: 'inherit', ...options });
  return new Promise((resolve) => running.on('error', () => resolve(1)).on('close', (status, signal) => resolve(status ?? 128 + os.constants.signals[signal])));
}

// The inside end: node relay.mjs <socket> <port> <hosts> <command...>
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const [socket, port, hosts, ...command] = process.argv.slice(2);
  const open = await Promise.allSettled(hosts.split(',').map((host) => forward({ host, port: Number(port) }, { path: socket })));
  if (!open.some((o) => o.status === 'fulfilled')) { console.error(`Stopped: could not open port ${port} for the database.`); process.exit(2); }
  process.exit(await runToEnd(command));
}
