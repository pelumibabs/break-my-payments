import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startProvider, SECRETS } from '../skills/break-my-payments/scripts/fake-provider.mjs';

const open = async (t, options) => { const p = await startProvider({ holdMs: 200, ...options }); t.after(() => p.close()); return p; };
const stripe = async (p, path, fields, key) => {
  const res = await fetch(p.url + path, { method: fields ? 'POST' : 'GET', body: fields && new URLSearchParams(fields),
    headers: { authorization: `Bearer ${SECRETS.stripe.key}`, ...(key && { 'idempotency-key': key }) } });
  return { status: res.status, body: await res.json(), replayed: res.headers.get('idempotent-replayed') };
};
const paystack = async (p, path, fields) => {
  const res = await fetch(p.url + path, { method: fields ? 'POST' : 'GET', body: fields && JSON.stringify(fields),
    headers: { authorization: `Bearer ${SECRETS.paystack.key}`, 'content-type': 'application/json' } });
  return { status: res.status, body: await res.json() };
};
const PAY = { amount: 5000, currency: 'usd', confirm: 'true', payment_method: 'pm_card_visa', 'metadata[orderId]': 'o1' };
const CHARGE = { amount: 5000, currency: 'NGN', email: 'a@example.test', authorization_code: 'AUTH_x', metadata: { orderId: 'o1' } };

test('Stripe: the same idempotency key charges once and replays the first answer', async (t) => {
  const p = await open(t);
  const a = await stripe(p, '/v1/payment_intents', PAY, 'k1'), b = await stripe(p, '/v1/payment_intents', PAY, 'k1');
  assert.equal(p.charges.length, 1);
  assert.equal(a.body.id, b.body.id);
  assert.equal(b.replayed, 'true');
  assert.equal((await stripe(p, '/v1/payment_intents', { ...PAY, amount: 1 }, 'k1')).status, 400);
  assert.equal((await stripe(p, '/v1/payment_intents', PAY)).body.status, 'succeeded');
  assert.equal(p.charges.length, 2);
});
test('Stripe: the same key twice at once answers 409 and charges once', async (t) => {
  const p = await open(t); p.hold(2);
  const both = await Promise.all([1, 2].map(() => stripe(p, '/v1/payment_intents', PAY, 'k')));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal(both.find((r) => r.status === 409).body.error.code, 'idempotency_key_in_use');
  assert.equal(p.charges.length, 1);
});
test('Stripe: refunds can never pass what was paid', async (t) => {
  const p = await open(t); const { body } = await stripe(p, '/v1/payment_intents', PAY);
  assert.equal((await stripe(p, '/v1/refunds', { payment_intent: body.id, amount: 4000 })).status, 200);
  assert.equal((await stripe(p, '/v1/refunds', { payment_intent: body.id, amount: 4000 })).status, 400);
  assert.equal((await stripe(p, '/v1/refunds', { payment_intent: body.id })).body.amount, 1000);
  assert.equal((await stripe(p, '/v1/refunds', { payment_intent: body.id })).body.error.code, 'charge_already_refunded');
});
test('Stripe: an unconfirmed payment and an unpaid checkout page move no money', async (t) => {
  const p = await open(t);
  const { confirm, ...draft } = PAY;
  const intent = await stripe(p, '/v1/payment_intents', draft);
  assert.equal(intent.body.status, 'requires_confirmation');
  const session = await stripe(p, '/v1/checkout/sessions', { mode: 'payment', 'line_items[0][price_data][unit_amount]': 1500,
    'line_items[0][price_data][currency]': 'usd', 'line_items[0][quantity]': 2, 'metadata[orderId]': 'o2' });
  assert.equal(session.body.amount_total, 3000);
  assert.equal(p.charges.length, 0);
  p.customerPays();
  assert.deepEqual(p.charges.map((c) => c.amount), [3000]);
  assert.equal((await stripe(p, `/v1/checkout/sessions/${session.body.id}`)).body.payment_status, 'paid');
});
test('both: a lost reply still takes the money', async (t) => {
  const p = await open(t); p.dropNextReply();
  await assert.rejects(stripe(p, '/v1/payment_intents', PAY));
  assert.equal(p.charges.length, 1);
  p.dropNextReply();
  await assert.rejects(paystack(p, '/transaction/charge_authorization', CHARGE));
  assert.equal(p.charges.length, 2);
});
test('Paystack: a reference works once for charges and once for refunds', async (t) => {
  const p = await open(t);
  assert.equal((await paystack(p, '/transaction/charge_authorization', { ...CHARGE, reference: 'ref-1' })).body.data.status, 'success');
  assert.equal((await paystack(p, '/transaction/charge_authorization', { ...CHARGE, reference: 'ref-1' })).status, 400);
  assert.equal((await paystack(p, '/transaction/verify/ref-1')).body.data.amount, 5000);
  assert.equal((await paystack(p, '/transaction/verify/none')).status, 404);
  const refund = { transaction: 'ref-1', amount: 1000, reference: 'my-refund-1' };
  assert.equal((await paystack(p, '/refund', refund)).status, 200);
  assert.equal((await paystack(p, '/refund', refund)).status, 409);
  assert.equal((await paystack(p, '/refund?reference=my-refund-1')).body.data.length, 1);
  assert.equal((await paystack(p, '/refund', { transaction: 'ref-1', amount: 4500 })).status, 400);
  assert.equal(p.refunds.length, 1);
});
test('a call it does not know is refused and remembered', async (t) => {
  const p = await open(t);
  assert.equal((await stripe(p, '/v1/subscriptions', { a: 1 })).status, 404);
  assert.deepEqual(p.unknown, ['POST /v1/subscriptions']);
});

// The checks below follow the two providers' own instructions for verifying by hand.
test('Stripe webhooks are signed the way Stripe documents', async (t) => {
  const p = await open(t); await stripe(p, '/v1/payment_intents', PAY);
  const { raw, headers } = p.sign(p.event('payment_intent.succeeded', p.charges[0]));
  const parts = Object.fromEntries(headers['stripe-signature'].split(',').map((x) => x.split('=')));
  assert.equal(parts.v1, createHmac('sha256', SECRETS.stripe.webhook).update(`${parts.t}.${raw}`).digest('hex'));
  assert.ok(Math.abs(Date.now() / 1000 - parts.t) < 5);
  assert.equal(JSON.parse(raw).data.object.metadata.orderId, 'o1');
});
test('Paystack webhooks carry both documented signature headers', async (t) => {
  const p = await open(t); await paystack(p, '/transaction/charge_authorization', CHARGE);
  const { raw, headers } = p.sign(p.event('charge.success', p.charges[0]));
  const [, at, kid, hex] = headers['paystack-signature'].match(/^t=(\d+),v1=(whk_\w+):([0-9a-f]{128})$/);
  assert.ok(kid);
  assert.equal(hex, createHmac('sha512', SECRETS.paystack.webhook).update(`${at}.`).update(raw).digest('hex'));
  assert.equal(headers['x-paystack-signature'], createHmac('sha512', SECRETS.paystack.key).update(raw).digest('hex'));
});
test('a forged webhook has a wrong signature, or none', async (t) => {
  const p = await open(t); await stripe(p, '/v1/payment_intents', PAY);
  const event = p.event('payment_intent.succeeded', p.charges[0]);
  assert.equal(p.sign(event, 'missing').headers['stripe-signature'], undefined);
  const { raw, headers } = p.sign(event, 'wrong');
  const [, at, v1] = headers['stripe-signature'].match(/t=(\d+),v1=(\w+)/);
  assert.notEqual(v1, createHmac('sha256', SECRETS.stripe.webhook).update(`${at}.${raw}`).digest('hex'));
});

test('Stripe: checkout pages can be listed and expired, and one refund looked up', async (t) => {
  const p = await startProvider({ holdMs: 50 });
  t.after(() => p.close());
  const call = async (method, where, form) => {
    const res = await fetch(p.url + where, { method, ...(form && { body: new URLSearchParams(form) }) });
    return { status: res.status, body: await res.json() };
  };
  const page = { mode: 'payment', 'line_items[0][price_data][currency]': 'eur', 'line_items[0][price_data][unit_amount]': '1999' };
  const unpaid = (await call('POST', '/v1/checkout/sessions', page)).body;
  assert.equal((await call('POST', `/v1/checkout/sessions/${unpaid.id}/expire`)).body.status, 'expired');
  assert.equal(p.customerPays(), false, 'nobody can pay on an expired page');
  assert.equal((await call('POST', `/v1/checkout/sessions/${unpaid.id}/expire`)).status, 400);
  const paid = (await call('POST', '/v1/checkout/sessions', page)).body;
  p.customerPays();
  const intent = (await call('GET', `/v1/checkout/sessions/${paid.id}`)).body.payment_intent;
  assert.equal((await call('POST', `/v1/checkout/sessions/${paid.id}/expire`)).status, 400);
  assert.deepEqual((await call('GET', `/v1/checkout/sessions?payment_intent=${intent}`)).body.data.map((s) => s.id), [paid.id]);
  assert.equal((await call('GET', '/v1/checkout/sessions')).body.data.length, 2);
  const refund = (await call('POST', '/v1/refunds', { payment_intent: intent })).body;
  assert.equal((await call('GET', `/v1/refunds/${refund.id}`)).body.id, refund.id);
  assert.equal((await call('GET', '/v1/refunds/re_unknown')).status, 404);
});
test('Stripe: a repeated refund counts as refused only when no key protected it', async (t) => {
  const p = await open(t);
  const pay = async () => (await stripe(p, '/v1/payment_intents', PAY)).body.id;
  const safe = { payment_intent: await pay() }, unsafe = { payment_intent: await pay() };
  await Promise.all([stripe(p, '/v1/refunds', safe, 'r1'), stripe(p, '/v1/refunds', safe, 'r1')]);
  assert.equal(p.refusedRefunds.length, 0);
  await stripe(p, '/v1/refunds', unsafe);
  await stripe(p, '/v1/refunds', unsafe);
  assert.equal(p.refusedRefunds.length, 1);
  assert.equal(p.refunds.length, 2);
});
