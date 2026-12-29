// Stops the app under attack from reaching anything outside this machine.
// "system": the operating system refuses the connection, whatever language the app is in.
// "node":   a guard loaded into the app refuses it. Node apps only.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Refusal, childEnv } from './gate.mjs';

const GUARD = fileURLToPath(new URL('./guard.cjs', import.meta.url));

export function guardEnv(workdir, providerUrl) {
  return {
    NODE_OPTIONS: `--require ${JSON.stringify(GUARD)}`,
    BMP_GUARD_LOG: path.join(workdir, 'guard.log'),
    ...(providerUrl && { BMP_PROVIDER_URL: providerUrl }),
  };
}
export function nodeIsolation(workdir, providerUrl) {
  return { name: 'Node guard', level: 'node', wrap: (command) => command, env: guardEnv(workdir, providerUrl) };
}

// macOS: sandbox-exec. Linux: the whole runner is restarted in an empty network
// (see enterEmptyNetwork), so the app needs no wrapper of its own.
export async function systemIsolation({ protect = [] } = {}) {
  let isolation = null;
  if (process.platform === 'darwin') {
    const quote = (file) => JSON.stringify(file);
    const files = protect.flatMap((file) => {
      const real = fs.existsSync(file) ? fs.realpathSync(file) : path.resolve(file);
      return ['', '-wal', '-shm', '-journal'].map((end) => `(deny file-write* (literal ${quote(real + end)}))`);
    });
    const profile = ['(version 1)', '(allow default)', '(deny network-outbound)',
      '(allow network-outbound (remote ip "localhost:*"))',
      '(allow network-outbound (remote unix-socket (path-regex #"/\\.s\\.PGSQL\\.[0-9]+$")))', ...files].join('\n');
    isolation = { name: 'macOS sandbox', level: 'system', wrap: (command) => ['/usr/bin/sandbox-exec', '-p', profile, ...command] };
  } else if (process.platform === 'linux' && inEmptyNetwork()) {
    isolation = { name: 'Linux empty network', level: 'system', wrap: (command) => command };
  }
  return isolation && (await canary(isolation)).blocked ? isolation : null;
}
const inEmptyNetwork = () => Object.values(os.networkInterfaces()).flat().every((n) => n.internal);

// Linux only: starts this same command again in a network that contains nothing but localhost.
export function enterEmptyNetwork() {
  if (process.platform !== 'linux' || process.env.BMP_RESTARTED || inEmptyNetwork()) return;
  const restart = ['-rn', 'sh', '-c', 'ip link set lo up && exec "$@"', 'sh'];
  if (spawnSync('unshare', [...restart, 'true']).status !== 0) return;
  const { status } = spawnSync('unshare', [...restart, process.execPath, ...process.argv.slice(1)],
    { stdio: 'inherit', env: { ...process.env, BMP_RESTARTED: '1' } });
  process.exit(status ?? 1);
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
  const { stdout = '' } = spawnSync(command, args, { encoding: 'utf8', timeout: 10000, env: childEnv(process.env, isolation.env) });
  const [outside, inside] = (stdout ?? '').trim().split(' ');
  // A machine that is offline also fails to connect, so only a refusal counts as a block.
  const refusals = process.platform === 'linux' && isolation.level === 'system' ? ['ENETUNREACH'] : ['EPERM', 'EACCES', 'EBLOCKED'];
  return { blocked: refusals.includes(outside) && inside === 'connected', outside, inside };
}

const NODE_COMMANDS = new Set(['node', 'npm', 'npx', 'yarn', 'pnpm', path.basename(process.execPath)]);
export async function chooseIsolation({ command, candidates }) {
  for (const isolation of candidates.filter(Boolean)) {
    if (isolation.level === 'node' && !NODE_COMMANDS.has(path.basename(command[0]))) continue;
    if ((await canary(isolation)).blocked) return isolation;
  }
  throw new Refusal('nothing on this machine can stop the app reaching a real payment provider, so no attack was run.');
}
