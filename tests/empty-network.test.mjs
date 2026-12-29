// Linux: the runner restarts itself in an empty network, with a way through to the one
// database that passed the safety gate. These tests start outside it, in the normal network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { demo, root } from './helpers/attack.mjs';

const skip = process.platform !== 'linux' && 'Linux only';
const scripts = path.join(root, 'skills/break-my-payments/scripts');
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'network test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const service = async (t, answer, host = '127.0.0.1') => {
  const server = net.createServer((s) => { s.on('error', () => {}); s.end(answer); }).listen(0, host);
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
  t.after(() => server.close());
  return server.address().port;
};
// Enters the network the way the runner does, then says what each place answered.
const PROBE = `
  import net from 'node:net';
  import fs from 'node:fs';
  import os from 'node:os';
  const { enterEmptyNetwork, systemIsolation } = await import(process.argv[2]);
  await enterEmptyNetwork(JSON.parse(process.argv[3]));
  const ask = (host, port) => new Promise((done) => {
    let text = '';
    const s = net.connect({ host, port });
    s.setTimeout(3000, () => { s.destroy(); done('timeout'); });
    s.on('data', (d) => { text += d; }).on('error', (e) => done(e.code)).on('end', () => done(text));
  });
  const answers = [];
  for (const [host, port] of JSON.parse(process.argv[4])) answers.push(await ask(host, port));
  console.log(JSON.stringify({ answers, block: Boolean(await systemIsolation()), user: process.env.PGUSER }));
  process.exitCode = 7;`;
function probe(t, map, places, options = {}) {
  const file = path.join(tmp(t), 'probe.mjs');
  fs.writeFileSync(file, PROBE);
  const child = spawn(process.execPath, [file, path.join(scripts, 'isolation.mjs'), JSON.stringify(map), JSON.stringify(places)], { stdio: ['ignore', 'pipe', 'pipe'], ...options });
  let out = '', err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  const done = new Promise((resolve) => child.on('close', (status, signal) => resolve({ status, signal, out, err, ...(out && JSON.parse(out)) })));
  return Object.assign(done, { child });
}
const link = (dir, tool) => fs.symlinkSync(spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim(), path.join(dir, tool));
const postgres = (address) => ({ database: { type: 'postgres', source: address } });

test('only the database gets through: not its neighbours, not this machine\'s own address, not the outside', { skip }, async (t) => {
  const db = await service(t, 'the database'), other = await service(t, 'another service'), wide = await service(t, 'open to the network', '0.0.0.0');
  const own = Object.values(os.networkInterfaces()).flat().find((n) => !n.internal && n.family === 'IPv4')?.address;
  assert.ok(own, 'this test needs a machine with a network');
  const run = await probe(t, postgres(`postgres://me:pw@127.0.0.1:${db}/shop`), [['127.0.0.1', db], ['127.0.0.1', other], [own, wide], ['192.0.2.1', 443], ['127.0.0.1', db]]);
  assert.deepEqual(run.answers, ['the database', 'ECONNREFUSED', 'ENETUNREACH', 'ENETUNREACH', 'the database'], run.err);
  assert.equal(run.block, true);
  assert.equal(run.status, 7, 'the exit code comes through');
});
test('localhost finds a database on either loopback address', { skip }, async (t) => {
  const db = await service(t, 'the database', '::1').catch((err) => {
    if (['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(err.code)) return null; // IPv6 is missing, or turned off
    throw err;
  });
  if (!db) return t.skip('no IPv6 here');
  assert.deepEqual((await probe(t, postgres(`postgres://localhost:${db}/shop`), [['localhost', db]])).answers, ['the database']);
});
test('an app without Postgres gets no way through at all', { skip }, async (t) => {
  const db = await service(t, 'the database');
  assert.deepEqual((await probe(t, { database: { type: 'json' } }, [['127.0.0.1', db], ['192.0.2.1', 443]])).answers, ['ECONNREFUSED', 'ENETUNREACH']);
});
test('a database address that fails the safety gate gets no way through', { skip }, async (t) => {
  const wide = await service(t, 'open to the network', '0.0.0.0');
  const own = Object.values(os.networkInterfaces()).flat().find((n) => !n.internal && n.family === 'IPv4').address;
  assert.deepEqual((await probe(t, postgres(`postgres://${own}:${wide}/shop`), [[own, wide], ['127.0.0.1', wide]])).answers, ['ENETUNREACH', 'ECONNREFUSED']);
});
test('the database still sees your own user name, not root', { skip }, async (t) => {
  const env = { ...process.env };
  delete env.PGUSER;
  assert.equal((await probe(t, { database: { type: 'json' } }, [], { env })).user, os.userInfo().username);
});
test('no sockets are left behind, even when the run is stopped', { skip }, async (t) => {
  const left = (pid) => fs.readdirSync('/tmp').filter((f) => f.startsWith(`bmp-relay-${pid}-`));
  const db = await service(t, '');
  const quiet = net.createServer(() => {}).listen(0, '127.0.0.1');
  await new Promise((r) => quiet.once('listening', r));
  t.after(() => quiet.close());
  const whole = probe(t, postgres(`postgres://127.0.0.1:${db}/shop`), []);
  assert.equal((await whole).status, 7);
  assert.deepEqual(left(whole.child.pid), []);
  const { port } = quiet.address();
  const run = probe(t, postgres(`postgres://127.0.0.1:${port}/shop`), [['127.0.0.1', port]]);
  // Stop it the moment the relay appears, which is before the command inside has started.
  for (const end = Date.now() + 20_000; Date.now() < end && !left(run.child.pid).length;) await new Promise((r) => setImmediate(r));
  assert.equal(left(run.child.pid).length, 1, 'the relay is open while the run goes on');
  run.child.kill('SIGTERM');
  assert.notEqual((await run).status, 7);
  assert.deepEqual(left(run.child.pid), []);
});
test('being offline is not a block: a network that is only empty for now is not trusted', { skip }, async (t) => {
  // An empty network that the runner did not make itself. unshare is hidden, so it cannot make its own.
  const dir = tmp(t);
  for (const tool of ['ip', 'sh']) link(dir, tool);
  const out = spawnSync('unshare', ['-rn', 'sh', '-c', 'ip link set lo up; PATH="$1"; shift; exec "$@"', 'sh', dir, process.execPath, path.join(scripts, 'run.mjs'), demo('safe-shop')], { cwd: dir, encoding: 'utf8' });
  assert.equal(out.status, 3, out.stdout + out.stderr);
  assert.match(out.stderr, /unshare/);
});
for (const [missing, pack] of [['ip', 'iproute2'], ['unshare', 'util-linux']]) {
  test(`refuses when the ${missing} command is missing, and says how to install it`, { skip }, (t) => {
    const dir = tmp(t);
    for (const tool of ['ip', 'unshare', 'sh'].filter((x) => x !== missing)) link(dir, tool);
    const out = spawnSync(process.execPath, [path.join(scripts, 'run.mjs'), demo('safe-shop')], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: dir } });
    assert.equal(out.status, 3, out.stdout + out.stderr);
    assert.match(out.stderr, new RegExp(`Refused: .*the ${missing} command is missing`, 's'));
    assert.match(out.stderr, new RegExp(`apt install ${pack}`));
    assert.equal(out.stdout, '');
  });
}
