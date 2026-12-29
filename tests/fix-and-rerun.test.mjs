// Fixes a copy of leaky-shop and reruns the same attacks. The demo itself keeps its bugs.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compareText } from '../skills/break-my-payments/scripts/report.mjs';
import { confirmed, demo, root } from './helpers/attack.mjs';

const scripts = path.join(root, 'skills/break-my-payments/scripts');
const node = (args, cwd) => new Promise((resolve) => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // otherwise the inner test run reports to this one
  const child = spawn(process.execPath, args, { cwd, env });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('close', (status) => resolve({ status, out }));
});
const attack = (args, cwd) => confirmed((all) => node([path.join(scripts, 'run.mjs'), ...all], cwd), args);
function shopCopy(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my shop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(path.join(root, 'demo/leaky-shop'), path.join(dir, 'shop'), { recursive: true });
  const map = JSON.parse(fs.readFileSync(demo('leaky-shop'), 'utf8'));
  map.dir = './shop';
  fs.writeFileSync(path.join(dir, 'map.json'), JSON.stringify(map));
  return dir;
}
const edit = (file, pairs) => {
  let text = fs.readFileSync(file, 'utf8');
  for (const [from, to] of pairs) { assert.ok(text.includes(from), from); text = text.replace(from, to); }
  fs.writeFileSync(file, text);
};
const useSafeCode = (dir) => { for (const f of ['server.mjs', 'payments.mjs']) fs.copyFileSync(path.join(root, 'demo/safe-shop', f), path.join(dir, 'shop', f)); };

// Each of these works in its own folder with its own processes, so they can overlap.
describe('on a copy of leaky-shop', { concurrency: 3 }, () => {
test('a full fix goes from 419.02 USD to nothing, and the report shows both', async (t) => {
  const dir = shopCopy(t);
  const before = await attack(['map.json', '--save', 'before.json'], dir);
  assert.equal(before.status, 1, before.out);
  useSafeCode(dir);
  const after = await attack(['map.json', '--compare', 'before.json'], dir);
  assert.equal(after.status, 0, after.out);
  assert.match(after.out, /Before the fix: 419\.02 USD wrong, 8 bugs\./);
  assert.match(after.out, /After the fix: +0\.00 USD wrong, 0 bugs\./);
  assert.match(fs.readFileSync(path.join(dir, 'payment-report.md'), 'utf8'), /## Before and after/);
});

test('fixing one bug clears only that one', async (t) => {
  const dir = shopCopy(t);
  await attack(['map.json', '--save', 'before.json', '--only', '7,8'], dir);
  edit(path.join(dir, 'shop/server.mjs'), [['card, amount, currency });', 'card, amount: order.total, currency: order.currency });']]);
  const after = await attack(['map.json', '--compare', 'before.json', '--only', '7,8'], dir);
  assert.equal(after.status, 1, after.out);
  assert.match(after.out, /7 +99\.00 USD +-> +fixed/);
  assert.match(after.out, /8 +0\.02 USD +-> +still 0\.02 USD/);
});

test('leaves one regression test per bug: they fail on the bug and pass on the fix', async (t) => {
  const dir = shopCopy(t);
  const left = await node([path.join(scripts, 'leave-tests.mjs'), 'map.json', '--bugs', '5,8', '--to', 'shop/tests/payments'], dir);
  assert.equal(left.status, 0, left.out);
  const run = () => node(['--test', '--test-reporter=tap', 'tests/payments/payments.test.mjs'], path.join(dir, 'shop'));
  const buggy = await run();
  assert.match(buggy.out, /# pass 0\n# fail 2/, buggy.out);
  useSafeCode(dir);
  const fixed = await run();
  assert.match(fixed.out, /# pass 2\n# fail 0/, fixed.out);
});
});

const make = (...attacks) => ({ provider: 'stripe', price: { amount: 5000, currency: 'usd' }, attacks });
const wrong = (id, amount) => ({ id, name: 'x', status: 'bug', money: [{ side: 'lost', amount, currency: 'usd' }] });
test('an attack that can no longer run is not called fixed', () => {
  const text = compareText(make(wrong(3, 100)), make({ id: 3, name: 'x', status: 'not tested', reason: 'the app did not start', money: [] }));
  assert.match(text, /3 +1\.00 USD +-> +not proven: the app did not start/);
  assert.doesNotMatch(text, /-> +fixed/);
});
test('a bug the fix brought in is called new', () => {
  assert.match(compareText(make({ id: 3, name: 'x', status: 'ok', money: [] }), make(wrong(3, 100))), /3 +nothing wrong +-> +NEW 1\.00 USD/);
});
test('an attack missing from the rerun is not called fixed', () => {
  assert.match(compareText(make(wrong(3, 100)), make()), /3 +1\.00 USD +-> +not proven: it was not run again/);
});
