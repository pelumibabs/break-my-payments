// A whole run against a real Postgres server. It makes its own database there and drops it afterwards.
// BMP_TEST_POSTGRES=postgres://user:password@127.0.0.1:5432/postgres node --test tests/postgres.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { confirmed, root } from './helpers/attack.mjs';

const server = process.env.BMP_TEST_POSTGRES;
const skip = !server && 'set BMP_TEST_POSTGRES to a Postgres server on this machine';

test('Postgres: attacks an app on copies of its database, while everywhere else stays blocked', { skip }, async (t) => {
  const sql = (address, query) => {
    const out = spawnSync('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', address, '-c', query], { encoding: 'utf8' });
    assert.equal(out.status, 0, out.stderr);
    return out.stdout.trim();
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg test-'));
  const name = `shop_${process.pid}`, shop = Object.assign(new URL(server), { pathname: `/${name}` }).href;
  sql(server, `CREATE DATABASE ${name}`);
  // Another service on this machine that is not the database.
  const other = net.createServer((s) => s.destroy()).listen(0, '127.0.0.1');
  await new Promise((r) => other.once('listening', r));
  t.after(() => { other.close(); sql(server, `DROP DATABASE ${name} WITH (FORCE)`); fs.rmSync(dir, { recursive: true, force: true }); });
  sql(shop, "CREATE TABLE orders(id SERIAL PRIMARY KEY, status TEXT); CREATE TABLE shipped(order_id INT); INSERT INTO orders(status) VALUES ('mine')");

  const map = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/postgres-shop/payment-map.json'), 'utf8'));
  map.dir = path.join(root, 'tests/fixtures/postgres-shop');
  const { hostname, port } = new URL(server), database = `${hostname}:${port || 5432}`, neighbour = `127.0.0.1:${other.address().port}`;
  Object.assign(map.app.env, { PROBE_FILE: path.join(dir, 'probe.json'), PROBE: ['192.0.2.1:443', neighbour].join() });
  fs.writeFileSync(path.join(dir, 'map.json'), JSON.stringify(map));

  const run = (args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(root, 'skills/break-my-payments/scripts/run.mjs'), ...args], { cwd: dir, env: { ...process.env, SHOP_DATABASE: shop } });
    let out = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { out += d; });
    child.on('close', (status) => resolve({ status, out }));
  });
  const { status, out } = await confirmed(run, ['map.json', '--save', 'run.json']);
  assert.equal(status, 1, out);
  const found = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8')).attacks.map((a) => [a.id, [a.status, ...a.money.map((m) => m.amount)].join(' ')]));
  // One order costs 15.00 EUR. The shop sends no idempotency key, so two clicks and a retry each charge 1500 too much.
  assert.deepEqual(found, { 1: 'bug 1500', 2: 'bug 1500', 3: 'ok', 4: 'not tested', 5: 'ok', 6: 'not tested', 7: 'ok', 8: 'not tested' }, out);

  const probe = JSON.parse(fs.readFileSync(path.join(dir, 'probe.json'), 'utf8'));
  assert.equal(probe['192.0.2.1:443'], 7, 'curl could not connect to an outside address'); // 7: could not connect
  if (process.platform === 'linux') assert.equal(probe[neighbour], 7, `only ${database} may be reached on this machine`);

  assert.equal(sql(shop, 'SELECT count(*), min(status) FROM orders'), '1|mine', 'the original is untouched');
  assert.equal(sql(server, "SELECT count(*) FROM pg_database WHERE datname LIKE 'bmp\\_%'"), '0', 'no copies are left behind');
  const { password } = new URL(server);
  if (password) {
    assert.match(out, /copies of postgres(ql)?:\/\/[^:]*:\[hidden\]@/, 'the password is hidden');
    assert.ok(!out.includes(`:${password}@`), 'the password is not printed');
  }
});
