// The same tiny print shop with the eight bugs fixed.
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import * as db from './db.mjs';
import * as payments from './payments.mjs';

const PRICES = { print: 30.00, frame: 20.00, mug: 19.99 }; // dollars
const SELLERS = ['artist', 'printer', 'framer']; // each gets a third of the order

// 19.99 * 100 is 1998.9999999999998, so round to the nearest cent. Everything after this is whole cents.
const cents = (sku) => Math.round(PRICES[sku] * 100);

const findOrder = (id) => db.read().orders.find((o) => o.id === id);

// If the same job is already running, wait for that one instead of starting another.
const running = new Map();
function once(key, job) {
  if (!running.has(key)) running.set(key, job().finally(() => running.delete(key)));
  return running.get(key);
}

function createOrder({ items }) {
  const total = items.reduce((sum, item) => sum + cents(item.sku) * item.qty, 0);
  const order = { id: `ord-${randomBytes(8).toString('hex')}`, items, total, currency: 'usd',
    status: 'pending', chargeId: null, paid: false, refunded: 0 };
  db.update((data) => data.orders.push(order));
  return [201, { orderId: order.id, total, currency: order.currency }];
}

// The browser chooses the card. The price and currency come from the order.
const pay = (id, { card }) => once(`pay-${id}`, async () => {
  const order = findOrder(id);
  if (!order) return [404, { error: 'No such order' }];
  if (order.chargeId) return [200, { ok: true, chargeId: order.chargeId }];
  const chargeId = await payments.charge({ orderId: id, card, amount: order.total, currency: order.currency });
  db.update((data) => { data.orders.find((o) => o.id === id).chargeId = chargeId; });
  return [200, { ok: true, chargeId }];
});

const refundItem = (id, { sku }) => once(`refund-${id}-${sku}`, async () => {
  const order = findOrder(id);
  const item = order?.items.find((i) => i.sku === sku);
  if (!item) return [404, { error: 'No such item' }];
  const done = db.read().refunds.find((r) => r.orderId === id && r.sku === sku);
  if (done) return [200, { ok: true, refundId: done.refundId }];
  const amount = cents(sku) * item.qty;
  const refundId = await payments.refund({ chargeId: order.chargeId, amount, refundKey: `${id}-${sku}` });
  db.update((data) => data.refunds.push({ orderId: id, sku, amount, refundId }));
  return [200, { ok: true, refundId }];
});

// Gives each seller a whole number of cents, then hands out the cents left over.
function split(total, sellers) {
  const share = Math.floor(total / sellers.length);
  const left = total - share * sellers.length;
  return sellers.map((seller, i) => ({ seller, amount: share + (i < left ? 1 : 0) }));
}

function webhook(raw, headers) {
  if (!payments.signatureIsValid(raw, headers)) return [401, { error: 'Bad signature' }];
  const event = payments.parseEvent(raw);
  db.update((data) => {
    if (event.type === 'other' || data.events.includes(event.id)) return;
    data.events.push(event.id);
    const order = data.orders.find((o) => (event.type === 'paid' ? o.id === event.orderId : o.chargeId === event.chargeId));
    if (!order) return;

    if (event.type === 'paid' && event.amount === order.total && event.currency === order.currency) order.paid = true;
    if (event.type === 'refunded') order.refunded = event.refundedSoFar ?? order.refunded + event.amount;

    // Worked out from what is known about the order, so the order of events does not matter.
    if (order.refunded >= order.total) order.status = 'refunded';
    else if (order.refunded > 0) order.status = 'partly_refunded';
    else if (order.paid) order.status = 'paid';

    const shipped = data.fulfilments.some((f) => f.orderId === order.id);
    if (order.paid && order.refunded < order.total && !shipped) {
      data.fulfilments.push({ orderId: order.id, qty: 1 });
      for (const part of split(order.total, SELLERS)) data.payouts.push({ orderId: order.id, ...part });
    }
  });
  return [200, { received: true }];
}

async function route(req, raw) {
  const [, resource, id, action] = req.url.split('/');
  if (req.method === 'GET' && !resource) return [200, { shop: 'safe-shop' }];
  if (req.method === 'GET' && resource === 'orders') return [200, findOrder(id)];
  if (req.method === 'POST' && resource === 'webhook') return webhook(raw, req.headers);
  if (req.method === 'POST' && resource === 'orders') {
    const body = JSON.parse(raw);
    if (!id) return createOrder(body);
    if (action === 'pay') return pay(id, body);
    if (action === 'refund') return refundItem(id, body);
  }
  return [404, { error: 'Not found' }];
}

const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const [status, body] = await route(req, Buffer.concat(chunks))
    .catch((err) => [502, { error: err.message }]);
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
});
server.listen(process.env.PORT ?? 4000, '127.0.0.1', () => console.log(`safe-shop is open on port ${server.address().port}`));
