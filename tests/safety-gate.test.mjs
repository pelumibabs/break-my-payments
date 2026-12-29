// Every refusal in the safety gate, proved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkTarget, checkResolvesLocally, checkKeys, findLiveKeys, childEnv, checkDatabaseHandover } from '../skills/break-my-payments/scripts/gate.mjs';
import { canary, guardEnv, requireBlock, systemIsolation } from '../skills/break-my-payments/scripts/isolation.mjs';
import { openDatabase } from '../skills/break-my-payments/scripts/database.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const nodeIsolation = (dir, providerUrl) => ({ wrap: (cmd) => cmd, env: guardEnv(dir, providerUrl) });
const has = (cmd) => spawnSync(cmd, ['--version']).status === 0;
// Put together here so this file never contains something that looks like a real key.
const liveKey = (kind) => [kind, 'live', 'a1B2c3D4e5F6g7H8'].join('_');

// ---- targets
for (const url of ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000', 'http://shop.test:3000', 'http://LOCALHOST']) {
  test(`allows ${url}`, () => assert.doesNotThrow(() => checkTarget(url)));
}
for (const url of ['https://example.com', 'http://192.168.1.10:3000', 'http://10.0.0.5', 'http://0.0.0.0:3000', 'http://127.0.0.2',
  'http://localhost.example.com', 'http://localhost@example.com', 'http://shop.test.example.com', 'http://test',
  'https://api.stripe.com', 'https://api.paystack.co', 'file:///etc/hosts', 'ftp://localhost', 'not a url']) {
  test(`refuses ${url}`, () => assert.throws(() => checkTarget(url), /Refused/));
}

test('refuses a .test name that points at another machine', async () => {
  const lookup = (address) => async () => [{ address }];
  await assert.rejects(checkResolvesLocally('http://shop.test', lookup('203.0.113.9')), /Refused/);
  await assert.doesNotReject(checkResolvesLocally('http://shop.test', lookup('127.0.0.1')));
});

// ---- live keys
for (const kind of ['sk', 'rk', 'pk']) {
  test(`refuses a live ${kind} key in the environment and does not print it`, (t) => {
    const key = liveKey(kind);
    assert.throws(() => checkKeys({ env: { MY_KEY: key }, dir: tmp(t) }), (err) => {
      assert.match(err.message, /MY_KEY/);
      assert.ok(!err.message.includes(key) && !err.message.includes('a1B2c3D4'));
      return true;
    });
  });
}
test('finds live keys in .env files at any depth, with file and line, and does not print them', (t) => {
  const dir = tmp(t);
  fs.mkdirSync(path.join(dir, 'apps/api'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'node_modules/x'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.env'), 'PORT=1\nSTRIPE_SECRET_KEY=sk_test_abc\n');
  fs.writeFileSync(path.join(dir, 'apps/api/.env.production'), `A=1\nexport PAYSTACK_SECRET_KEY="${liveKey('sk')}"\n`);
  fs.writeFileSync(path.join(dir, 'prod.env'), `# ${liveKey('sk')}\n`);
  fs.writeFileSync(path.join(dir, 'node_modules/x/.env'), `K=${liveKey('sk')}\n`);
  const found = findLiveKeys({ env: {}, dir });
  assert.equal(found.length, 2);
  assert.ok(found.some((f) => f.includes(path.join('apps/api', '.env.production')) && f.includes('line 2') && f.includes('PAYSTACK_SECRET_KEY')));
  assert.ok(!JSON.stringify(found).includes('a1B2c3D4'));
});
test('test keys are allowed', (t) => {
  assert.doesNotThrow(() => checkKeys({ env: { STRIPE_SECRET_KEY: 'sk_test_abc123' }, dir: tmp(t) }));
});
test('the app is started without the keys, proxies or database address in your shell', () => {
  const env = childEnv({ PATH: '/bin', HOME: '/h', STRIPE_SECRET_KEY: 'sk_test_mine', DATABASE_URL: 'postgres://x', HTTPS_PROXY: 'http://p' }, { A: 'b' });
  assert.equal(env.PATH, '/bin');
  assert.equal(env.A, 'b');
  for (const name of ['STRIPE_SECRET_KEY', 'DATABASE_URL', 'HTTPS_PROXY']) assert.equal(env[name], undefined);
});

// ---- outgoing calls
const CALL_PROVIDERS = `
  const results = [];
  for (const url of ['https://api.stripe.com/', 'https://api.paystack.co/']) {
    try { await fetch(url, { signal: AbortSignal.timeout(4000) }); results.push('REACHED'); }
    catch (err) { results.push(err.name === 'TimeoutError' ? 'timeout' : 'blocked'); }
  }
  console.log(results.join());`;
function runIn(isolation, command, args) {
  const [cmd, ...rest] = isolation.wrap([command, ...args]);
  return spawnSync(cmd, rest, { encoding: 'utf8', timeout: 15000, env: childEnv(process.env, isolation.env ?? {}) });
}
const system = await systemIsolation();
const noSystem = !system && 'this machine has no system-level network block';
test('system block: a Node app cannot reach Stripe or Paystack', { skip: noSystem }, () => {
  const out = runIn(system, process.execPath, ['--input-type=module', '-e', CALL_PROVIDERS]);
  assert.equal(out.stdout.trim(), 'blocked,blocked', out.stderr);
});
test('system block: a program that is not Node cannot reach Stripe or Paystack', { skip: noSystem || (!has('curl') && 'no curl') }, () => {
  for (const url of ['https://api.stripe.com/', 'https://api.paystack.co/', 'https://192.0.2.1/']) {
    const out = runIn(system, 'curl', ['-sS', '-m', '5', '-o', os.devNull, url]);
    assert.ok([6, 7].includes(out.status), `curl exit ${out.status}: ${out.stderr}`); // could not resolve, or could not connect
  }
});
test('system block: child processes are blocked too', { skip: noSystem }, () => {
  const out = runIn(system, 'sh', ['-c', `"${process.execPath}" --input-type=module -e "${CALL_PROVIDERS.replaceAll('"', '\\"')}"`]);
  assert.equal(out.stdout.trim(), 'blocked,blocked', out.stderr);
});
test('Node guard: a Node app cannot reach Stripe or Paystack', (t) => {
  const out = runIn(nodeIsolation(tmp(t)), process.execPath, ['--input-type=module', '-e', CALL_PROVIDERS]);
  assert.equal(out.stdout.trim(), 'blocked,blocked', out.stderr);
});
test('Node guard: calls written for the real provider address go to the local one', async (t) => {
  const seen = [];
  const local = http.createServer((req, res) => { seen.push(req.headers['x-from'] + ' ' + req.url); res.end('{}'); });
  await new Promise((r) => local.listen(0, '127.0.0.1', r));
  t.after(() => local.close());
  const guard = nodeIsolation(tmp(t), `http://127.0.0.1:${local.address().port}`);
  const code = `import https, { request } from 'node:https';
    await fetch('https://api.stripe.com/v1/a', { headers: { 'x-from': 'fetch' } });
    for (const [name, fn] of [['https', https.request], ['named', request]])
      await new Promise((r) => fn({ host: 'api.paystack.co', path: '/b', port: 443, headers: { 'x-from': name } }, (res) => res.resume().on('end', r)).end());`;
  const { spawn } = await import('node:child_process');
  const [cmd, ...args] = guard.wrap([process.execPath, '--input-type=module', '-e', code]);
  const status = await new Promise((r) => spawn(cmd, args, { env: childEnv(process.env, guard.env), stdio: 'inherit' }).on('exit', r));
  assert.equal(status, 0);
  assert.deepEqual(seen, ['fetch /v1/a', 'https /b', 'named /b']);
});
test('refuses when the block does not hold', async () => {
  const none = { name: 'nothing', wrap: (cmd) => cmd };
  assert.equal((await canary(none)).blocked, false);
  await assert.rejects(requireBlock(none), /Refused/);
});
test('refuses on Windows, where there is no network block, even for a Node app', async () => {
  assert.equal(await systemIsolation({ platform: 'win32' }), null);
  await assert.rejects(requireBlock(null), /Refused: .*network/);
});
test('refuses the whole run on Windows: no plan, no app started, no report', (t) => {
  const dir = tmp(t), fake = path.join(dir, 'windows.cjs');
  fs.writeFileSync(fake, "Object.defineProperty(process, 'platform', { value: 'win32' });");
  for (const extra of [[], ['--confirm', 'anything']]) {
    const out = spawnSync(process.execPath, ['--require', fake, path.join(root, 'skills/break-my-payments/scripts/run.mjs'), path.join(root, 'demo/maps/leaky-shop.json'), ...extra], { cwd: dir, encoding: 'utf8' });
    assert.equal(out.status, 3, out.stdout + out.stderr);
    assert.match(out.stderr, /Refused: .*network/);
    assert.equal(out.stdout, '');
    assert.deepEqual(fs.readdirSync(dir), ['windows.cjs']);
  }
});

// ---- nothing starts before the plan has been shown
const runner = (dir, args) => spawnSync(process.execPath, [path.join(root, 'skills/break-my-payments/scripts/run.mjs'), ...args], { cwd: dir, encoding: 'utf8' });
function markedMap(dir, change = () => {}) {
  const map = JSON.parse(fs.readFileSync(path.join(root, 'demo/maps/leaky-shop.json'), 'utf8'));
  fs.cpSync(path.join(root, 'demo/leaky-shop'), path.join(dir, 'shop'), { recursive: true });
  map.dir = './shop';
  map.app.setup = [['sh', '-c', 'echo ran >> ../started.txt']]; // leaves a mark if anything runs
  map.app.env.EXTRA = 'sk_test_do_not_print';
  change(map);
  fs.writeFileSync(path.join(dir, 'map.json'), JSON.stringify(map));
}
test('without --confirm: prints the plan, runs nothing', (t) => {
  const dir = tmp(t);
  markedMap(dir);
  const out = runner(dir, ['map.json']);
  assert.equal(out.status, 4, out.stderr);
  for (const part of [/node server\.mjs/, /echo ran/, /shop\.json/, /macOS sandbox|Linux/, /POST \/orders/, /Two refunds at the same moment/, /EXTRA/, /--confirm \w{8}/]) assert.match(out.stdout, part);
  assert.doesNotMatch(out.stdout, /do_not_print/);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['map.json', 'shop']);
});
test('a made-up code, or the code of a plan that has since changed, starts nothing', (t) => {
  const dir = tmp(t);
  markedMap(dir);
  const code = runner(dir, ['map.json', '--only', '8']).stdout.match(/--confirm (\w+)/)[1];
  assert.equal(runner(dir, ['map.json', '--only', '8', '--confirm', 'yes']).status, 4);
  assert.equal(runner(dir, ['map.json', '--only', '7', '--confirm', code]).status, 4);
  markedMap(dir, (m) => m.app.setup.push(['sh', '-c', 'echo something else']));
  assert.equal(runner(dir, ['map.json', '--only', '8', '--confirm', code]).status, 4);
  assert.ok(!fs.existsSync(path.join(dir, 'started.txt')));
  markedMap(dir);
  assert.equal(runner(dir, ['map.json', '--only', '8', '--confirm', code]).status, 1);
  assert.ok(fs.existsSync(path.join(dir, 'started.txt')));
});

// ---- code the user did not write
test('confine: the app sees its own folder, not the rest of your files', { skip: noSystem || (process.platform !== 'darwin' && 'macOS only') }, async (t) => {
  const dir = tmp(t), other = tmp(t), work = tmp(t);
  fs.writeFileSync(path.join(other, 'private.txt'), 'private');
  fs.writeFileSync(path.join(dir, 'own.txt'), 'own');
  const box = await systemIsolation({ confine: dir, workdir: work });
  const sh = (script) => { const [cmd, ...args] = box.wrap(['sh', '-c', script]); return spawnSync(cmd, args, { cwd: dir, encoding: 'utf8', env: childEnv(process.env) }); };
  assert.equal(sh('cat own.txt && echo x > new.txt').status, 0);
  assert.equal(sh(`echo x > "${work}/new.txt"`).status, 0);
  for (const bad of [`cat "${other}/private.txt"`, `ls "${other}"`, `echo x > "${other}/new.txt"`, `ls "${os.homedir()}"`, `ls "${root}"`, `echo x > "${path.dirname(os.homedir())}/Shared/bmp-test.txt"`]) {
    assert.notEqual(sh(bad).status, 0, bad);
  }
  const [cmd, ...args] = box.wrap([process.execPath, '-e', 'console.log("node works")']);
  assert.match(spawnSync(cmd, args, { cwd: dir, encoding: 'utf8', env: childEnv(process.env, guardEnv(work)) }).stdout, /node works/);
});

// ---- database
test('refuses when the app is not told to use the database copy', () => {
  assert.throws(() => checkDatabaseHandover({ app: { start: ['node', 'server.mjs'], env: { DB_FILE: 'data/shop.json' } } }), /Refused/);
  assert.doesNotThrow(() => checkDatabaseHandover({ app: { start: ['node', 'server.mjs'], env: { DB_FILE: '{{db}}' } } }));
});
test('JSON: each attack gets its own fresh copy and the original is never written', async (t) => {
  const dir = tmp(t), source = path.join(dir, 'shop.json');
  fs.writeFileSync(source, '{"orders":[{"id":"a","n":1},{"id":"b","n":5}]}');
  const db = await openDatabase({ type: 'json', source }, dir);
  const one = await db.fresh();
  assert.notEqual(one.location, source);
  assert.deepEqual(one.read({ from: 'orders', where: { id: '{{orderId}}' }, select: 'n' }, { orderId: 'b' }), [5]);
  assert.deepEqual(one.read({ from: 'orders', count: true }, {}), [2]);
  fs.writeFileSync(one.location, '{"orders":[]}');
  const two = await db.fresh();
  assert.deepEqual(two.read({ from: 'orders', count: true }, {}), [2]);
  assert.equal(db.originalChanged(), false);
  fs.writeFileSync(source, '{}');
  assert.equal(db.originalChanged(), true);
});
test('SQLite: copies without opening the original, and quotes values', { skip: !has('sqlite3') && 'sqlite3 is not installed' }, async (t) => {
  const dir = tmp(t), source = path.join(dir, "it's a shop.db");
  spawnSync('sqlite3', [source, "PRAGMA journal_mode=WAL; CREATE TABLE orders(id TEXT, n INT); INSERT INTO orders VALUES('a',1),('x''y',7);"]);
  const before = fs.readdirSync(dir).filter((f) => f.startsWith('it')).sort();
  const db = await openDatabase({ type: 'sqlite', source }, dir);
  const one = await db.fresh();
  assert.deepEqual(one.read('SELECT n FROM orders WHERE id = {{orderId}}', { orderId: "x'y" }), ['7']);
  assert.deepEqual(one.read('SELECT n FROM orders WHERE id = {{orderId}}', { orderId: "' OR 1=1 --" }), []);
  spawnSync('sqlite3', [one.location, 'DELETE FROM orders;']);
  assert.deepEqual((await db.fresh()).read('SELECT COUNT(*) FROM orders', {}), ['2']);
  assert.equal(db.originalChanged(), false);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('it')).sort(), before);
});
test('system block: the app cannot write to the original database', { skip: noSystem || (process.platform !== 'darwin' && 'macOS only') }, async (t) => {
  const dir = tmp(t), source = path.join(dir, 'shop.json');
  fs.writeFileSync(source, '{}');
  const guarded = await systemIsolation({ protect: [source] });
  const out = runIn(guarded, 'sh', ['-c', `echo changed > "${source}"`]);
  assert.notEqual(out.status, 0);
  assert.equal(fs.readFileSync(source, 'utf8'), '{}');
});
test('Postgres: refuses a server that is not local', async (t) => {
  await assert.rejects(openDatabase({ type: 'postgres', source: 'postgres://u:hunter2@db.example.com/shop' }, tmp(t)), (err) => {
    assert.match(err.message, /Refused/);
    assert.ok(!err.message.includes('hunter2'));
    return true;
  });
});
test('says which database tool is missing instead of guessing', async (t) => {
  const dir = tmp(t), old = process.env.PATH;
  t.after(() => { process.env.PATH = old; });
  fs.writeFileSync(path.join(dir, 'shop.db'), '');
  process.env.PATH = dir;
  await assert.rejects(openDatabase({ type: 'sqlite', source: path.join(dir, 'shop.db') }, dir), /sqlite3 .*not installed/);
  await assert.rejects(openDatabase({ type: 'postgres', source: 'postgres://localhost/shop' }, dir), /psql .*not installed/);
});
test('refuses a database it does not know how to copy', async (t) => {
  await assert.rejects(openDatabase({ type: 'mysql', source: 'x' }, tmp(t)), /Refused/);
});
test('refuses a missing or damaged database', { skip: !has('sqlite3') && 'sqlite3 is not installed' }, async (t) => {
  const dir = tmp(t), source = path.join(dir, 'shop.db');
  await assert.rejects(openDatabase({ type: 'sqlite', source }, dir), /Refused: .*does not exist/);
  spawnSync('sqlite3', [source, "CREATE TABLE a(x); WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<5000) INSERT INTO a SELECT hex(randomblob(50)) FROM n;"]);
  fs.truncateSync(source, 40960); // as if it was copied half-way through a write
  await assert.rejects(openDatabase({ type: 'sqlite', source }, dir));
});
