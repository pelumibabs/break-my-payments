// Talks to Stripe or Paystack. Set PAYMENT_PROVIDER=paystack to switch.
import { randomUUID } from 'node:crypto';

const paystack = process.env.PAYMENT_PROVIDER === 'paystack';
const base = paystack
  ? process.env.PAYSTACK_API_BASE ?? 'https://api.paystack.co'
  : process.env.STRIPE_API_BASE ?? 'https://api.stripe.com';
const key = paystack ? process.env.PAYSTACK_SECRET_KEY : process.env.STRIPE_SECRET_KEY;

async function call(path, fields) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': paystack ? 'application/json' : 'application/x-www-form-urlencoded',
    },
    body: paystack ? JSON.stringify(fields) : new URLSearchParams(fields),
  });
  const body = await res.json();
  if (!res.ok) throw Object.assign(new Error(body.message ?? body.error?.message), { refused: true });
  return paystack ? body.data : body;
}

async function sendCharge({ orderId, amount, currency, card }) {
  if (paystack) {
    const tx = await call('/transaction/charge_authorization', {
      email: 'buyer@example.test', amount, currency: currency.toUpperCase(),
      authorization_code: card, reference: randomUUID(), metadata: { orderId },
    });
    return tx.reference;
  }
  const intent = await call('/v1/payment_intents', {
    amount, currency, confirm: 'true', payment_method: card,
    'payment_method_types[]': 'card', 'metadata[orderId]': orderId,
  });
  return intent.id;
}

export async function charge(order) {
  try {
    return await sendCharge(order);
  } catch (err) {
    if (err.refused) throw err;
    return await sendCharge(order); // the network dropped, so try again
  }
}

export async function refund({ chargeId, amount }) {
  if (paystack) return (await call('/refund', { transaction: chargeId, amount })).id;
  return (await call('/v1/refunds', { payment_intent: chargeId, amount })).id;
}

// Turns a Stripe or Paystack webhook into one simple shape.
export function parseEvent(raw) {
  const event = JSON.parse(raw);
  if (paystack) {
    const d = event.data;
    if (event.event === 'charge.success') return { type: 'paid', orderId: d.metadata.orderId, chargeId: d.reference };
    if (event.event === 'refund.processed') return { type: 'refunded', chargeId: d.transaction_reference, amount: Number(d.amount) };
    return { type: 'other' };
  }
  const o = event.data.object;
  if (event.type === 'payment_intent.succeeded') return { type: 'paid', orderId: o.metadata.orderId, chargeId: o.id };
  if (event.type === 'charge.refunded') return { type: 'refunded', chargeId: o.payment_intent, amount: o.amount_refunded };
  return { type: 'other' };
}
