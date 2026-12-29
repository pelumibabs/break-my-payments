import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findPaymentCode } from '../skills/break-my-payments/scripts/find.mjs';
import { root } from './helpers/attack.mjs';

const files = (found, kind) => [...new Set((found[kind] ?? []).map((hit) => hit.file))];

test('finds the payment code in a JavaScript shop', () => {
  const found = findPaymentCode(path.join(root, 'demo/leaky-shop'));
  assert.ok(files(found, 'charge').includes('payments.mjs'));
  assert.ok(files(found, 'webhook').includes('server.mjs'));
  assert.ok(files(found, 'refund').includes('server.mjs'));
  assert.ok(files(found, 'split').includes('server.mjs'));
  assert.ok(found.setting.some((hit) => hit.text.includes('STRIPE_API_BASE')));
});
test('finds the payment code in a Python shop', () => {
  const found = findPaymentCode(path.join(root, 'tests/fixtures/python-shop'));
  for (const kind of ['charge', 'webhook', 'signature', 'setting', 'refund']) assert.ok(files(found, kind).includes('app.py'), kind);
  assert.equal(found.split, undefined);
});
test('skips installed packages and never shows a key', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'find-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const key = ['sk', 'test', 'abc123DEF456'].join('_');
  fs.mkdirSync(path.join(dir, 'node_modules/stripe'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules/stripe/index.js'), 'stripe.refunds.create()');
  fs.writeFileSync(path.join(dir, 'pay.js'), `const s = new Stripe('${key}'); s.paymentIntents.create({})`);
  const found = findPaymentCode(dir);
  assert.deepEqual(files(found, 'charge'), ['pay.js']);
  assert.equal(found.refund, undefined);
  assert.ok(!JSON.stringify(found).includes(key));
});
