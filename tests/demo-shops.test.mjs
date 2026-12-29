// Checks each demo shop directly, before any attack runner exists.
// One order is a print (30.00) and a frame (20.00): 50.00 USD.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStub } from './helpers/stub-provider.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
// Fake keys, made up for these tests. In two pieces, so that secret scanners do not take them for real ones.
const SECRET = 'whsec_' + 'local_test_only', KEY = 'sk_test_' + 'local';
const freePort = () => new Promise((r) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); });
});

async function openShop(t, name, stubOptions) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-'));
  const dbFile = path.join(dir, 'shop.json');
  fs.copyFileSync(path.join(root, 'demo', name, 'data/shop.json'), dbFile);
  const stub = await startStub(stubOptions);
  const port = await freePort();
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: path.join(root, 'demo', name),
    env: { PATH: process.env.PATH, PORT: port, DB_FILE: dbFile, STRIPE_API_BASE: stub.url,
      STRIPE_SECRET_KEY: KEY, STRIPE_WEBHOOK_SECRET: SECRET },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => { child.kill(); stub.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await new Promise((r) => child.stdout.once('data', r));
  const post = async (url, body, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, { method: 'POST',
      headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const shop = { stub, post, db: () => JSON.parse(fs.readFileSync(dbFile, 'utf8')) };
  shop.order = async (items = [{ sku: 'print', qty: 1 }, { sku: 'frame', qty: 1 }]) => (await post('/orders', { items })).body;
  shop.pay = (id, extra = {}) => post(`/orders/${id}/pay`, { card: 'pm_card_visa', amount: 5000, currency: 'usd', ...extra });
  shop.webhook = (event, { sign = true, secret = SECRET } = {}) => {
    const raw = JSON.stringify(event), at = Math.floor(Date.now() / 1000);
    const v1 = createHmac('sha256', secret).update(`${at}.${raw}`).digest('hex');
    return post('/webhook', raw, sign ? { 'stripe-signature': `t=${at},v1=${v1}` } : {});
  };
  return shop;
}
const paid = (orderId, chargeId = 'pi_1', id = 'evt_paid') => ({ id, type: 'payment_intent.succeeded',
  data: { object: { id: chargeId, amount: 5000, amount_received: 5000, currency: 'usd', metadata: { orderId } } } });
const refunded = (chargeId) => ({ id: 'evt_refunded', type: 'charge.refunded',
  data: { object: { id: 'ch_1', payment_intent: chargeId, amount: 5000, amount_refunded: 5000, currency: 'usd' } } });
const sum = (rows) => rows.reduce((n, r) => n + r.amount, 0);

// What each bug costs, in cents, worked out by hand. The safe shop must match the second column.
const cases = [
  ['1 double click charges once', 10000, 5000, async (t, name) => {
    const s = await openShop(t, name); const { orderId } = await s.order();
    await Promise.all([s.pay(orderId), s.pay(orderId)]);
    return sum(s.stub.charges);
  }],
  ['2 lost reply charges once', 10000, 5000, async (t, name) => {
    const s = await openShop(t, name, { dropFirstReply: true }); const { orderId } = await s.order();
    await s.pay(orderId);
    return sum(s.stub.charges);
  }],
  ['3 repeated webhook ships once', 3, 1, async (t, name) => {
    const s = await openShop(t, name); const { orderId } = await s.order(); await s.pay(orderId);
    await Promise.all([s.webhook(paid(orderId)), s.webhook(paid(orderId))]);
    await s.webhook(paid(orderId));
    return s.db().fulfilments.length;
  }],
  ['4 refund before payment event ends refunded', 'paid, shipped 1', 'refunded, shipped 0', async (t, name) => {
    const s = await openShop(t, name); const { orderId } = await s.order(); await s.pay(orderId);
    await s.webhook(refunded('pi_1')); await s.webhook(paid(orderId));
    return `${s.db().orders[0].status}, shipped ${s.db().fulfilments.length}`;
  }],
  ['5 forged webhook ships nothing', 1, 0, async (t, name) => {
    const s = await openShop(t, name); const { orderId } = await s.order();
    await s.webhook(paid(orderId), { sign: false });
    return s.db().fulfilments.length;
  }],
  ['6 double refund of the frame pays once', 4000, 2000, async (t, name) => {
    const s = await openShop(t, name); const { orderId } = await s.order(); await s.pay(orderId); await s.webhook(paid(orderId));
    await Promise.all([1, 2].map(() => s.post(`/orders/${orderId}/refund`, { sku: 'frame' })));
    return sum(s.stub.refunds);
  }],
  ['7 browser cannot set the price or currency', '100 ngn', '5000 usd', async (t, name) => {
    const s = await openShop(t, name); const { orderId } = await s.order();
    await s.pay(orderId, { amount: 100, currency: 'ngn' });
    return `${s.stub.charges[0].amount} ${s.stub.charges[0].currency}`;
  }],
  ['8 three equal shares add up to 5000', 5001, 5000, async (t, name) => {
    const s = await openShop(t, name); const { orderId } = await s.order(); await s.pay(orderId); await s.webhook(paid(orderId));
    return sum(s.db().payouts);
  }],
  ['8 a 19.99 mug is charged as 1999 cents', 1998, 1999, async (t, name) => {
    const s = await openShop(t, name); const { orderId, total } = await s.order([{ sku: 'mug', qty: 1 }]);
    await s.pay(orderId, { amount: total });
    return sum(s.stub.charges);
  }],
];
for (const [title, leaky, safe, run] of cases) {
  test(`leaky-shop gets it wrong: ${title}`, async (t) => assert.equal(await run(t, 'leaky-shop'), leaky));
  test(`safe-shop: ${title}`, async (t) => assert.equal(await run(t, 'safe-shop'), safe));
}

for (const name of ['leaky-shop', 'safe-shop']) {
  test(`${name}: an ordinary purchase works`, async (t) => {
    const s = await openShop(t, name); const order = await s.order();
    assert.equal(order.total, 5000);
    assert.equal((await s.pay(order.orderId)).status, 200);
    assert.equal((await s.webhook(paid(order.orderId))).status, 200);
    assert.equal(s.db().orders[0].status, 'paid');
    assert.equal(s.db().fulfilments.length, 1);
  });
}
test('safe-shop refuses a webhook signed with the wrong secret', async (t) => {
  const s = await openShop(t, 'safe-shop'); const { orderId } = await s.order();
  assert.equal((await s.webhook(paid(orderId), { secret: 'whsec_' + 'wrong' })).status, 401);
  assert.equal(s.db().fulfilments.length, 0);
});
