import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { attack, brief, demo, root } from './helpers/attack.mjs';

test('a Python app with SQLite, cookies and forms: finds its two bugs and says what it could not test',
  { skip: ['python3', 'sqlite3'].some((c) => spawnSync(c, ['--version']).status !== 0) && 'needs python3 and sqlite3' }, async () => {
    const run = await attack(path.join(root, 'tests/fixtures/python-shop/payment-map.json'));
    assert.deepEqual(brief(run), {
      1: 'overcharged 1299 gbp', 2: 'overcharged 1299 gbp', 3: 'lost 2598 gbp',
      4: 'not tested', 5: 'not tested', 6: 'not tested', 7: 'ok', 8: 'not tested',
    }, JSON.stringify(run.attacks, null, 1));
    for (const a of run.attacks.filter((x) => x.status === 'not tested')) assert.ok(a.reason, `attack ${a.id} gives a reason`);
  });

test('a shop that hides a failed payment behind a redirect: the customer tries again and pays twice',
  { skip: ['python3', 'sqlite3'].some((c) => spawnSync(c, ['--version']).status !== 0) && 'needs python3 and sqlite3' }, async (t) => {
    const map = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/python-shop/payment-map.json'), 'utf8'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redirect-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    map.dir = path.join(root, 'tests/fixtures/python-shop');
    map.app.env.NO_WEBHOOK = '1';
    delete map.webhook;
    fs.writeFileSync(path.join(dir, 'map.json'), JSON.stringify(map));
    const found = brief(await attack(path.join(dir, 'map.json')));
    assert.equal(found[1], 'overcharged 1299 gbp');
    assert.equal(found[2], 'overcharged 1299 gbp');
    assert.equal(found[3], 'not tested');
  });

// ---- when the run must not go ahead
function changedMap(t, change) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'map-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const map = JSON.parse(fs.readFileSync(demo('leaky-shop'), 'utf8'));
  map.dir = path.join(root, 'demo/leaky-shop');
  change(map);
  fs.writeFileSync(path.join(dir, 'map.json'), JSON.stringify(map));
  return path.join(dir, 'map.json');
}
const allNotTested = (run, reason) => {
  assert.deepEqual([...new Set(run.attacks.map((a) => a.status))], ['not tested']);
  for (const a of run.attacks) assert.match(a.reason, reason);
};
test('an app that cannot be pointed at the local provider is not attacked', async (t) => {
  const run = await attack(changedMap(t, (m) => { m.app.env.STRIPE_API_BASE = 'http://127.0.0.1:9'; }));
  allNotTested(run, /never reached the local provider/);
});
test('an app that does not start is not tested', async (t) => {
  const run = await attack(changedMap(t, (m) => { m.app.start = ['node', 'missing.mjs']; }));
  allNotTested(run, /did not start/);
});
test('an app whose ordinary purchase goes wrong is not attacked', async (t) => {
  const run = await attack(changedMap(t, (m) => { m.price.amount = 4000; }));
  allNotTested(run, /ordinary purchase/);
});
test('refuses a target that is not this machine', async (t) => {
  await assert.rejects(attack(changedMap(t, (m) => { m.app.url = 'https://shop.example.com'; })), /Refused/);
});
test('refuses an app whose folder holds a live key', async (t) => {
  const file = changedMap(t, (m) => { m.dir = '.'; });
  fs.writeFileSync(path.join(path.dirname(file), '.env'), `K=${['sk', 'live', 'abcdefgh1234'].join('_')}\n`);
  await assert.rejects(attack(file), /live payment keys found/);
});
test('the shop\'s own database is untouched and no copies are left behind', async (t) => {
  const file = path.join(root, 'demo/leaky-shop/data/shop.json'), before = fs.readFileSync(file, 'utf8');
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'own-')), old = process.env.TMPDIR;
  process.env.TMPDIR = own;
  t.after(() => { process.env.TMPDIR = old; fs.rmSync(own, { recursive: true, force: true }); });
  const count = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('break-my-payments-')).length;
  await attack(demo('leaky-shop'));
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal(count(), 0);
});
