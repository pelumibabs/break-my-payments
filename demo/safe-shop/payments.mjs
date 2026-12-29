// Talks to Stripe or Paystack. Set PAYMENT_PROVIDER=paystack to switch.
import { createHmac, timingSafeEqual } from 'node:crypto';

const paystack = process.env.PAYMENT_PROVIDER === 'paystack';
const base = paystack
  ? process.env.PAYSTACK_API_BASE ?? 'https://api.paystack.co'
  : process.env.STRIPE_API_BASE ?? 'https://api.stripe.com';
const key = paystack ? process.env.PAYSTACK_SECRET_KEY : process.env.STRIPE_SECRET_KEY;
const webhookSecret = paystack ? process.env.PAYSTACK_WEBHOOK_SECRET : process.env.STRIPE_WEBHOOK_SECRET;

async function call(method, path, fields, idempotencyKey) {
  const res = await fetch(base + path, {
    method,
    headers: {
      authorization: `Bearer ${key}`,
      ...(fields && { 'content-type': paystack ? 'application/json' : 'application/x-www-form-urlencoded' }),
      ...(idempotencyKey && !paystack && { 'idempotency-key': idempotencyKey }),
    },
    body: fields && (paystack ? JSON.stringify(fields) : new URLSearchParams(fields)),
  });
  const body = await res.json();
  if (!res.ok) {
    // A 409 or a 5xx does not say whether money moved. Any other error means it did not.
    const refused = res.status < 500 && res.status !== 409;
    throw Object.assign(new Error(body.message ?? body.error?.message), { refused, status: res.status });
  }
  return paystack ? body.data : body;
}

// Repeats a request that got no clear answer. Only safe because every request
// carries a key or reference the provider will accept once.
async function untilAnswered(send) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await send();
    } catch (err) {
      if (err.refused || attempt === 4) throw err;
      await new Promise((r) => setTimeout(r, 50 * attempt));
    }
  }
}

export async function charge({ orderId, amount, currency, card }) {
  if (!paystack) {
    const intent = await untilAnswered(() => call('POST', '/v1/payment_intents', {
      amount, currency, confirm: 'true', payment_method: card,
      'payment_method_types[]': 'card', 'metadata[orderId]': orderId,
    }, `charge-${orderId}`));
    return intent.id;
  }
  // Paystack takes each reference once, so the order id is the reference.
  // Before sending it again, ask whether the last attempt went through.
  let sent = false;
  return untilAnswered(async () => {
    if (sent) {
      const tx = await call('GET', `/transaction/verify/${orderId}`).catch((err) => {
        if (err.refused) return null; // Paystack never saw it
        throw err;
      });
      if (tx?.status === 'success') return tx.reference;
    }
    sent = true;
    const tx = await call('POST', '/transaction/charge_authorization', {
      email: 'buyer@example.test', amount, currency: currency.toUpperCase(),
      authorization_code: card, reference: orderId, metadata: { orderId },
    });
    return tx.reference;
  });
}

export async function refund({ chargeId, amount, refundKey }) {
  if (!paystack) {
    const done = await untilAnswered(() =>
      call('POST', '/v1/refunds', { payment_intent: chargeId, amount }, `refund-${refundKey}`));
    return done.id;
  }
  const reference = `refund-${refundKey}`;
  return untilAnswered(async () => {
    const [existing] = await call('GET', `/refund?reference=${reference}`);
    return (existing ?? await call('POST', '/refund', { transaction: chargeId, amount, reference })).id;
  });
}

const TOLERANCE_SECONDS = 300;

// Stripe-Signature:   t=<time>,v1=<hmac sha256>
// Paystack-Signature: t=<time>,v1=<key id>:<hmac sha512>
// Both sign "<time>.<raw body>" with the webhook signing secret.
export function signatureIsValid(raw, headers) {
  const header = headers[paystack ? 'paystack-signature' : 'stripe-signature'];
  if (!webhookSecret || !header) return false;
  const parts = header.split(',').map((part) => {
    const at = part.indexOf('=');
    return [part.slice(0, at).trim(), part.slice(at + 1).trim()];
  });
  const time = parts.find(([name]) => name === 't')?.[1];
  if (!/^\d+$/.test(time ?? '') || Math.abs(Date.now() / 1000 - time) > TOLERANCE_SECONDS) return false;
  const expected = createHmac(paystack ? 'sha512' : 'sha256', webhookSecret).update(`${time}.`).update(raw).digest();
  return parts.some(([name, value]) => {
    if (name !== 'v1') return false;
    const given = Buffer.from(paystack ? value.slice(value.indexOf(':') + 1) : value, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

// Turns a Stripe or Paystack webhook into one simple shape.
export function parseEvent(raw) {
  const event = JSON.parse(raw);
  if (paystack) {
    const d = event.data;
    if (event.event === 'charge.success') {
      return { type: 'paid', id: `paid-${d.reference}`, orderId: d.metadata.orderId, amount: d.amount, currency: d.currency.toLowerCase() };
    }
    if (event.event === 'refund.processed') {
      return { type: 'refunded', id: `refund-${d.refund_reference}`, chargeId: d.transaction_reference, amount: Number(d.amount) };
    }
    return { type: 'other' };
  }
  const o = event.data.object;
  if (event.type === 'payment_intent.succeeded') {
    return { type: 'paid', id: event.id, orderId: o.metadata.orderId, amount: o.amount_received, currency: o.currency };
  }
  if (event.type === 'charge.refunded') {
    return { type: 'refunded', id: event.id, chargeId: o.payment_intent, refundedSoFar: o.amount_refunded };
  }
  return { type: 'other' };
}
