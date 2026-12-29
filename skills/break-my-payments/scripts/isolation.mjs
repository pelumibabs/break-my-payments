// Stops the app under attack from reaching anything outside this machine. The operating
// system refuses the connection, whatever language the app is in. If this machine has no
// such block (Windows, for one), the run is refused.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Refusal, checkPostgres, childEnv, userName } from './gate.mjs';
import { openRelay, runToEnd } from './relay.mjs';

const GUARD = fileURLToPath(new URL('./guard.cjs', import.meta.url));

// Loaded into Node apps so that calls written for the real provider go to the fake one.
export function guardEnv(workdir, providerUrl) {
  return {
    NODE_OPTIONS: `--require ${JSON.stringify(GUARD)}`,
    BMP_GUARD_LOG: path.join(workdir, 'guard.log'),
    ...(providerUrl && { BMP_PROVIDER_URL: providerUrl }),
  };
}

// For code the user did not write. Closes every place where people keep files, then opens
// the app's own folder, this run's temporary folder and the running copy of Node.
function confineRules(folder, workdir) {
  const real = (file) => fs.realpathSync(file);
  const sub = (file) => `(subpath ${JSON.stringify(file)})`;
  const own = [folder, workdir].filter(Boolean).map(real);
  const programs = [path.dirname(path.dirname(real(process.execPath))), real(GUARD)];
  const parents = new Set();
  for (let at of [...own, ...programs]) while (at !== '/') parents.add(at = path.dirname(at));
  return [
    `(deny file-read* ${['/Users', '/Volumes', '/private/tmp', '/private/var/folders'].map(sub).join(' ')})`,
    '(deny file-write*)',
    `(allow file-read* ${[...own, ...programs].map(sub).join(' ')})`,
    `(allow file-read-metadata ${[...parents].map((p) => `(literal ${JSON.stringify(p)})`).join(' ')})`,
    `(allow file-write* (subpath "/dev") ${own.map(sub).join(' ')})`,
    '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc") (global-name "com.apple.pasteboard.1"))',
  ];
}

// macOS: sandbox-exec. Linux: the whole runner is restarted in an empty network
// (see enterEmptyNetwork), so the app needs no wrapper of its own.
export async function systemIsolation({ protect = [], confine, workdir, platform = process.platform } = {}) {
  let isolation = null;
  if (platform === 'darwin') {
    const quote = (file) => JSON.stringify(file);
    const files = protect.flatMap((file) => {
      const real = fs.existsSync(file) ? fs.realpathSync(file) : path.resolve(file);
      return ['', '-wal', '-shm', '-journal'].map((end) => `(deny file-write* (literal ${quote(real + end)}))`);
    });
    const profile = ['(version 1)', '(allow default)', '(deny network-outbound)',
      '(allow network-outbound (remote ip "localhost:*"))',
      '(allow network-outbound (remote unix-socket (path-regex #"/\\.s\\.PGSQL\\.[0-9]+$")))', ...(confine ? confineRules(confine, workdir) : []), ...files].join('\n');
    isolation = { name: 'macOS sandbox', wrap: (command) => ['/usr/bin/sandbox-exec', '-p', profile, ...command] };
  } else if (platform === 'linux' && !confine && inOwnNetwork()) {
    isolation = { name: 'Linux empty network', wrap: (command) => command };
  }
  return isolation && (await canary(isolation)).blocked ? isolation : null;
}

// ---- Linux: a network that contains nothing but localhost
const NETWORK = ['-rn', 'sh', '-c', 'ip link set lo up && exec "$@"', 'sh'];
const networkId = () => { try { return fs.readlinkSync('/proc/self/ns/net'); } catch { return ''; } };
// Looking empty is not enough: a laptop with its wifi off looks empty too, until it is back on.
const inOwnNetwork = () => Boolean(process.env.BMP_OUTSIDE_NETWORK) && networkId() !== process.env.BMP_OUTSIDE_NETWORK
  && Object.values(os.networkInterfaces()).flat().every((n) => n.internal);

const runTool = (command, args) => spawnSync(command, args, { encoding: 'utf8' });
const readFile = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const install = (command, name) => `the ${command} command is missing. It is in the ${name} package. On Debian and Ubuntu: sudo apt install ${name}`;

function whyNoNetwork(run = runTool, read = readFile) {
  if (run('unshare', ['--version']).error) return install('unshare', 'util-linux');
  if (run('ip', ['-V']).error) return install('ip', 'iproute2');
  const tried = run('unshare', [...NETWORK, 'sh', '-c', ':']);
  if (tried.status === 0) return null;
  const said = (tried.stderr ?? '').trim().split('\n').pop() || 'no reason given';
  // Ubuntu lets programs without an AppArmor profile make the network, but not set it up.
  if (read('/proc/sys/kernel/apparmor_restrict_unprivileged_userns').trim() === '1' && read('/proc/self/attr/current').trim() === 'unconfined') {
    return `AppArmor, a protection in Ubuntu, stops ordinary programs from setting up a separate network, and this tool needs one (${said}). `
      + 'Leave that protection on. Ubuntu\'s own way to allow one program is an AppArmor profile, here for /usr/bin/unshare, and only an administrator can add it. '
      + 'Every program on the machine could then use unshare like this, so a virtual machine kept for testing is the best place for it. '
      + 'Ubuntu explains it under "Unprivileged user namespace restrictions": https://documentation.ubuntu.com/release-notes/24.04/';
  }
  return `this system did not allow a separate network to be made (${said}). Containers often forbid it.`;
}

// Starts this same command again inside such a network. If the app uses Postgres, the one
// address that passes the safety gate can still be reached. If the network cannot be made,
// this returns, and the safety gate then refuses the run and says why.
export async function enterEmptyNetwork({ database } = {}) {
  if (process.platform !== 'linux' || inOwnNetwork() || whyNoNetwork()) return;
  let relay = [];
  if (database?.type === 'postgres') {
    // A refused address is not reported here: the run inside refuses it again, with the reason.
    const allowed = await checkPostgres(database.source).catch(() => null);
    relay = (allowed && await openRelay(allowed)) ?? [];
  }
  const command = ['unshare', ...NETWORK, ...relay, process.execPath, ...process.execArgv, ...process.argv.slice(1)];
  // Detached, so that Ctrl-C in a terminal reaches it once, through this program, and not twice.
  // Inside, every program believes it is root. Postgres should still be given the real name.
  process.exit(await runToEnd(command, { detached: true, env: { ...process.env, BMP_OUTSIDE_NETWORK: networkId(), PGUSER: process.env.PGUSER || userName() } }));
}

// Tries the block before trusting it. 192.0.2.1 is reserved for documentation, so
// even if the block failed this would reach nobody. Localhost must still work.
const CANARY = `
  const net = require('node:net');
  const attempt = (port, host) => new Promise((done) => {
    const socket = net.connect(port, host);
    socket.on('connect', () => { socket.destroy(); done('connected'); });
    socket.on('error', (err) => done(err.code));
    setTimeout(() => done('timeout'), 1500);
  });
  const server = net.createServer().listen(0, '127.0.0.1', async () => {
    console.log(await attempt(443, '192.0.2.1'), await attempt(server.address().port, '127.0.0.1'));
    process.exit();
  });`;
export async function canary(isolation) {
  const [command, ...args] = isolation.wrap([process.execPath, '-e', CANARY]);
  const { stdout = '' } = spawnSync(command, args, { encoding: 'utf8', timeout: 10000, cwd: '/', env: childEnv(process.env) });
  const [outside, inside] = (stdout ?? '').trim().split(' ');
  // A machine that is offline also fails to connect, so only a refusal counts as a block.
  const refusals = process.platform === 'linux' ? ['ENETUNREACH'] : ['EPERM', 'EACCES'];
  return { blocked: refusals.includes(outside) && inside === 'connected', outside, inside };
}

export function whyNoBlock({ platform = process.platform, confine, run, read } = {}) {
  if (platform === 'linux' && confine) return 'the map sets "confine", which only works on macOS. Nothing here would keep the app out of your other files.';
  const reason = platform === 'linux' && !inOwnNetwork() && whyNoNetwork(run, read);
  return `nothing on this machine can block the app's network access, so it could reach a real payment provider.${reason ? `\nThe reason: ${reason}` : ' This needs macOS with sandbox-exec, or Linux with unshare and ip.'}`;
}
export async function requireBlock(isolation, { confine } = {}) {
  if (isolation && (await canary(isolation)).blocked) return isolation;
  throw new Refusal(`${whyNoBlock({ confine })}\nNothing was run.`);
}
