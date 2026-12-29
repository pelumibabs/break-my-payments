// A tiny print shop with eight payment bugs in it, on purpose. Do not copy this code.
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import * as db from './db.mjs';
import * as payments from './payments.mjs';

const PRICES = { print: 30.00, frame: 20.00, mug: 19.99 }; // dollars
const SELLERS = ['artist', 'printer', 'framer']; // each gets a third of the order

const findOrder = (id) => db.read().orders.find((o) => o.id === id);

function createOrder({ items }) {
  const total = Math.trunc(items.reduce((sum, item) => sum + PRICES[item.sku] * item.qty, 0) * 100); // cents
  const order = { id: `ord-${randomBytes(8).toString('hex')}`, items, total, currency: 'usd', status: 'pending', chargeId: null };
  db.update((data) => data.orders.push(order));
  return [201, { orderId: order.id, total, currency: order.currency }];
}

async function pay(id, { card, amount, currency }) {
  const order = findOrder(id);
  if (!order) return [404, { error: 'No such order' }];
  if (order.chargeId) return [409, { error: 'Already paid' }];
  const chargeId = await payments.charge({ orderId: id, card, amount, currency });
  db.update((data) => { data.orders.find((o) => o.id === id).chargeId = chargeId; });
  return [200, { ok: true, chargeId }];
}

async function refundItem(id, { sku }) {
  const order = findOrder(id);
  const item = order?.items.find((i) => i.sku === sku);
  if (!item) return [404, { error: 'No such item' }];
  if (db.read().refunds.some((r) => r.orderId === id && r.sku === sku)) return [409, { error: 'Already refunded' }];
  const amount = Math.trunc(PRICES[sku] * item.qty * 100);
  const refundId = await payments.refund({ chargeId: order.chargeId, amount });
  db.update((data) => data.refunds.push({ orderId: id, sku, amount, refundId }));
  return [200, { ok: true, refundId }];
}

function webhook(raw) {
  const event = payments.parseEvent(raw);
  db.update((data) => {
    if (event.type === 'paid') {
      const order = data.orders.find((o) => o.id === event.orderId);
      order.status = 'paid';
      data.fulfilments.push({ orderId: order.id, qty: 1 });
      const share = Math.round(order.total / SELLERS.length);
      for (const seller of SELLERS) data.payouts.push({ orderId: order.id, seller, amount: share });
    }
    if (event.type === 'refunded') {
      const order = data.orders.find((o) => o.chargeId === event.chargeId);
      order.status = event.amount >= order.total ? 'refunded' : 'partly_refunded';
    }
  });
  return [200, { received: true }];
}

async function route(req, raw) {
  const [, resource, id, action] = req.url.split('/');
  if (req.method === 'GET' && !resource) return [200, { shop: 'leaky-shop' }];
  if (req.method === 'GET' && resource === 'orders') return [200, findOrder(id)];
  if (req.method === 'POST' && resource === 'webhook') return webhook(raw);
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
  const [status, body] = await route(req, Buffer.concat(chunks).toString())
    .catch((err) => [502, { error: err.message }]);
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
});
server.listen(process.env.PORT ?? 4000, '127.0.0.1', () => console.log(`leaky-shop is open on port ${server.address().port}`));
