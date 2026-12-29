// A pretend Stripe and Paystack on localhost. It keeps its own record of every
// charge and refund, which is what the app's records are later compared with.
import http from 'node:http';
import { createHash, createHmac, randomBytes } from 'node:crypto';

// These are fake. They were made up for this tool and open nothing. Each is put together from
// two pieces so that secret scanners do not take them for real keys.
const FAKE = { key: 'sk_test_' + 'breakmypaymentsfakekey', publicKey: 'pk_test_' + 'breakmypaymentsfakekey', webhook: 'whsec_' + 'breakmypaymentsfakesecret' };
export const SECRETS = { stripe: FAKE, paystack: FAKE };
const newId = (prefix) => prefix + randomBytes(12).toString('hex');
const seconds = () => Math.floor(Date.now() / 1000);
const wholeAmount = (value) => (/^\d+$/.test(String(value)) && Number(value) > 0 ? Number(value) : null);

export async function startProvider({ holdMs = 750 } = {}) {
  const charges = [], refunds = [], refusedRefunds = [], unknown = [], calls = [];
  const intents = new Map(), sessions = new Map(), transactions = new Map(), objects = new Map(), keys = new Map();
  let dropNext = false, declineNext = false, gate = null;

  // ---- moving money
  function takeMoney({ provider, ref, amount, currency, metadata = {}, extra = {} }) {
    const charge = { id: newId('ch_'), number: 1000 + charges.length, provider, ref, amount, currency: currency.toLowerCase(), metadata, refunded: 0, ...extra };
    charges.push(charge);
    return charge;
  }
  function giveBack(charge, amount, reference) {
    charge.refunded += amount;
    const refund = { id: newId('re_'), number: 5000 + refunds.length, charge, amount, currency: charge.currency, reference: reference ?? newId('rf-') };
    refunds.push(refund);
    return refund;
  }
  // Holds replies until `count` money requests have arrived, or holdMs has passed,
  // so that two clicks always overlap the way they do when a provider is slow.
  function hold(count) {
    gate = { count, arrived: 0 };
    gate.open = new Promise((resolve) => { gate.release = resolve; });
  }
  async function waitForOthers() {
    if (!gate) return;
    const mine = gate;
    if (++mine.arrived === 1) setTimeout(mine.release, holdMs).unref();
    if (mine.arrived >= mine.count) mine.release();
    await mine.open;
  }

  // ---- Stripe
  const stripeError = (status, message, code, type = 'invalid_request_error') => ({ status, body: { error: { type, message, ...(code && { code }) } } });
  const showIntent = (i) => ({ id: i.id, object: 'payment_intent', amount: i.amount, amount_received: i.charge ? i.amount : 0, currency: i.currency,
    status: i.status, client_secret: `${i.id}_secret_fake`, latest_charge: i.charge?.id ?? null, metadata: i.metadata, created: i.created,
    livemode: false, payment_method: i.paymentMethod ?? null, next_action: null, last_payment_error: null, description: i.description ?? null });
  const showCharge = (c) => ({ id: c.id, object: 'charge', amount: c.amount, amount_captured: c.amount, amount_refunded: c.refunded, currency: c.currency,
    captured: true, paid: true, refunded: c.refunded >= c.amount, status: 'succeeded', payment_intent: c.ref, metadata: c.metadata, livemode: false, created: seconds() });
  const showSession = (s) => ({ id: s.id, object: 'checkout.session', mode: s.mode, status: s.paid ? 'complete' : s.expired ? 'expired' : 'open', payment_status: s.paid ? 'paid' : 'unpaid',
    amount_total: s.amount, amount_subtotal: s.amount, currency: s.currency, metadata: s.metadata, client_reference_id: s.clientReference ?? null,
    payment_intent: s.intent?.id ?? null, customer: null, customer_email: s.email ?? null, customer_details: { email: s.email ?? 'buyer@example.test' },
    success_url: s.successUrl, cancel_url: s.cancelUrl, url: s.paid || s.expired ? null : `${api.url}/pay/${s.id}`, livemode: false, created: s.created });
  const showRefund = (r) => ({ id: r.id, object: 'refund', amount: r.amount, currency: r.currency, charge: r.charge.id, payment_intent: r.charge.ref, status: 'succeeded', metadata: {}, created: seconds() });

  function confirm(intent) {
    if (declineNext) {
      declineNext = false;
      intent.status = 'requires_payment_method';
      return stripeError(402, 'Your card was declined.', 'card_declined', 'card_error');
    }
    intent.status = 'succeeded';
    intent.charge = takeMoney({ provider: 'stripe', ref: intent.id, amount: intent.amount, currency: intent.currency, metadata: intent.metadata });
    return { status: 200, body: showIntent(intent), money: true };
  }
  function newIntent(f, amount, currency) {
    const intent = { id: newId('pi_'), amount, currency, metadata: f.metadata ?? {}, status: f.payment_method ? 'requires_confirmation' : 'requires_payment_method',
      paymentMethod: f.payment_method, description: f.description, created: seconds() };
    intents.set(intent.id, intent);
    return intent;
  }
  function stripe(method, path, f, query) {
    const [, , kind, sub, third, fourth] = path.split('/'); // "", v1, kind, ...
    if (kind === 'payment_intents') {
      if (method === 'POST' && !sub) {
        const amount = wholeAmount(f.amount);
        if (!amount) return stripeError(400, 'Invalid positive integer', 'parameter_invalid_integer');
        if (!/^[a-z]{3}$/i.test(f.currency ?? '')) return stripeError(400, 'Invalid currency');
        const intent = newIntent(f, amount, f.currency.toLowerCase());
        return f.confirm === 'true' ? confirm(intent) : { status: 200, body: showIntent(intent) };
      }
      const intent = intents.get(sub);
      if (!intent) return stripeError(404, `No such payment_intent: '${sub}'`, 'resource_missing');
      if (method === 'POST' && third === 'confirm') return intent.charge ? stripeError(400, 'This PaymentIntent has already succeeded.', 'payment_intent_unexpected_state') : confirm(intent);
      if (method === 'POST' && !third) {
        if (intent.charge) return stripeError(400, 'This PaymentIntent has already succeeded.', 'payment_intent_unexpected_state');
        if (f.amount) intent.amount = Number(f.amount);
        Object.assign(intent.metadata, f.metadata);
      }
      return { status: 200, body: showIntent(intent) };
    }
    if (kind === 'charges') {
      if (method === 'POST' && !sub) {
        const amount = wholeAmount(f.amount);
        if (!amount) return stripeError(400, 'Invalid positive integer', 'parameter_invalid_integer');
        if (declineNext) { declineNext = false; return stripeError(402, 'Your card was declined.', 'card_declined', 'card_error'); }
        return { status: 200, body: showCharge(takeMoney({ provider: 'stripe', ref: null, amount, currency: f.currency, metadata: f.metadata })), money: true };
      }
      const charge = charges.find((c) => c.id === sub);
      return charge ? { status: 200, body: showCharge(charge) } : stripeError(404, `No such charge: '${sub}'`, 'resource_missing');
    }
    if (kind === 'checkout' && sub === 'sessions') {
      if (method === 'POST' && !third) {
        const lines = Object.values(f.line_items ?? {});
        const priced = lines.map((l) => ({ amount: Number(l.price_data?.unit_amount ?? objects.get(l.price)?.unit_amount), quantity: Number(l.quantity ?? 1), currency: l.price_data?.currency ?? objects.get(l.price)?.currency }));
        if (!priced.length || priced.some((l) => !Number.isInteger(l.amount) || !l.currency)) return stripeError(400, 'The fake provider needs line_items with price_data, or a price made in this run.');
        const session = { id: newId('cs_test_'), mode: f.mode ?? 'payment', amount: priced.reduce((n, l) => n + l.amount * l.quantity, 0), currency: priced[0].currency.toLowerCase(),
          metadata: f.metadata ?? {}, intentMetadata: f.payment_intent_data?.metadata ?? {}, clientReference: f.client_reference_id, email: f.customer_email,
          successUrl: f.success_url ?? null, cancelUrl: f.cancel_url ?? null, created: seconds() };
        sessions.set(session.id, session);
        return { status: 200, body: showSession(session) };
      }
      if (!third) {
        const list = [...sessions.values()].reverse().filter((s) => !query.get('payment_intent') || s.intent?.id === query.get('payment_intent'));
        return { status: 200, body: { object: 'list', url: '/v1/checkout/sessions', data: list.map(showSession), has_more: false } };
      }
      const session = sessions.get(third);
      if (!session) return stripeError(404, `No such checkout.session: '${third}'`, 'resource_missing');
      if (method === 'POST' && fourth === 'expire') {
        if (session.paid || session.expired) return stripeError(400, 'Only Checkout Sessions with a status in ["open"] can be expired.');
        session.expired = true;
      }
      if (fourth === 'line_items') return { status: 200, body: { object: 'list', data: [], has_more: false } };
      return { status: 200, body: showSession(session) };
    }
    if (kind === 'refunds') {
      if (method === 'POST') {
        const charge = charges.find((c) => (f.charge ? c.id === f.charge : c.ref && c.ref === f.payment_intent));
        if (!charge) return stripeError(404, 'No such charge or payment_intent', 'resource_missing');
        const left = charge.amount - charge.refunded;
        if (left === 0) refusedRefunds.push(charge.id);
        if (left === 0) return stripeError(400, `Charge ${charge.id} has already been refunded.`, 'charge_already_refunded');
        const amount = f.amount === undefined ? left : wholeAmount(f.amount);
        if (!amount) return stripeError(400, 'Invalid positive integer', 'parameter_invalid_integer');
        if (amount > left) return stripeError(400, 'Refund amount is greater than unrefunded amount on charge');
        return { status: 200, body: showRefund(giveBack(charge, amount)), money: true };
      }
      if (sub) {
        const refund = refunds.find((r) => r.id === sub);
        return refund ? { status: 200, body: showRefund(refund) } : stripeError(404, `No such refund: '${sub}'`, 'resource_missing');
      }
      const list = refunds.filter((r) => !query.get('payment_intent') || r.charge.ref === query.get('payment_intent'));
      return { status: 200, body: { object: 'list', data: list.map(showRefund), has_more: false } };
    }
    if (['customers', 'products', 'prices'].includes(kind)) {
      if (method === 'POST') {
        const id = sub ?? newId({ customers: 'cus_', products: 'prod_', prices: 'price_' }[kind]);
        objects.set(id, { id, object: kind.slice(0, -1), livemode: false, ...objects.get(id), ...f, ...(f.unit_amount && { unit_amount: Number(f.unit_amount) }) });
        return { status: 200, body: objects.get(id) };
      }
      return objects.has(sub) ? { status: 200, body: objects.get(sub) } : stripeError(404, `No such ${kind.slice(0, -1)}`, 'resource_missing');
    }
    return null;
  }

  // ---- Paystack
  const paystackOk = (message, data) => ({ status: 200, body: { status: true, message, data } });
  const paystackError = (status, message, code) => ({ status, body: { status: false, message, type: 'validation_error', ...(code && { code }) } });
  const readMetadata = (m) => { if (typeof m !== 'string') return m ?? {}; try { return JSON.parse(m); } catch { return m; } };
  const showTransaction = (x) => ({ id: x.number, domain: 'test', status: x.charge ? 'success' : 'abandoned', reference: x.reference, amount: x.amount,
    currency: x.currency.toUpperCase(), metadata: x.metadata, channel: 'card', gateway_response: x.charge ? 'Successful' : 'The transaction was not completed',
    paid_at: x.charge ? new Date().toISOString() : null, created_at: new Date().toISOString(), fees: 0, customer: { email: x.email }, authorization: x.charge ? { authorization_code: 'AUTH_fake', reusable: true } : {} });
  const showPaystackRefund = (r) => ({ id: r.number, domain: 'test', transaction: r.charge.number, reference: r.reference, amount: r.amount, currency: r.currency.toUpperCase(), status: 'processed' });
  function newTransaction(f) {
    const amount = wholeAmount(f.amount);
    if (!f.email) return { error: paystackError(400, 'Email Address is required', 'missing_params') };
    if (!amount) return { error: paystackError(400, 'Invalid Amount Sent', 'invalid_params') };
    const reference = f.reference ?? newId('');
    if (transactions.has(reference)) return { error: paystackError(400, 'Duplicate Transaction Reference', 'duplicate_reference') };
    const tx = { number: 9000 + transactions.size, reference, amount, currency: (f.currency ?? 'NGN').toLowerCase(), metadata: readMetadata(f.metadata), email: f.email };
    transactions.set(reference, tx);
    return { tx };
  }
  const payTransaction = (tx) => { tx.charge = takeMoney({ provider: 'paystack', ref: tx.reference, amount: tx.amount, currency: tx.currency, metadata: tx.metadata, extra: { number: tx.number, email: tx.email } }); };
  function paystack(method, path, f, query) {
    if (method === 'POST' && path === '/transaction/initialize') {
      const { tx, error } = newTransaction(f);
      return error ?? paystackOk('Authorization URL created', { authorization_url: `${api.url}/pay/${tx.reference}`, access_code: tx.reference, reference: tx.reference });
    }
    if (method === 'POST' && ['/transaction/charge_authorization', '/charge'].includes(path)) {
      const { tx, error } = newTransaction(f);
      if (error) return error;
      if (declineNext) { declineNext = false; return paystackOk('Charge attempted', { ...showTransaction(tx), status: 'failed', gateway_response: 'Declined' }); }
      payTransaction(tx);
      return { ...paystackOk('Charge attempted', showTransaction(tx)), money: true };
    }
    if (method === 'GET' && path.startsWith('/transaction/verify/')) {
      const tx = transactions.get(decodeURIComponent(path.split('/')[3]));
      return tx ? paystackOk('Verification successful', showTransaction(tx)) : paystackError(404, 'Transaction reference not found.', 'transaction_not_found');
    }
    if (method === 'POST' && path === '/refund') {
      const charge = charges.find((c) => c.ref === String(f.transaction) || String(c.number) === String(f.transaction));
      if (!charge) return paystackError(404, 'Transaction not found', 'transaction_not_found');
      if (f.reference && !/^[\w-]{8,64}$/.test(f.reference)) return paystackError(400, 'Invalid refund reference');
      if (f.reference && refunds.some((r) => r.reference.toLowerCase() === f.reference.toLowerCase())) return paystackError(409, `A refund with reference ${f.reference} already exists`);
      const left = charge.amount - charge.refunded;
      const amount = f.amount === undefined ? charge.amount : wholeAmount(f.amount);
      if (!left) refusedRefunds.push(charge.id);
      if (!amount || amount > left) return paystackError(400, left ? 'Refund amount cannot be more than the amount left on the transaction' : 'Transaction has been fully reversed');
      return { ...paystackOk('Refund has been queued for processing', showPaystackRefund(giveBack(charge, amount, f.reference))), money: true };
    }
    if (method === 'GET' && path === '/refund') {
      const list = refunds.filter((r) => !query.get('reference') || r.reference === query.get('reference'));
      return paystackOk('Refunds retrieved', list.map(showPaystackRefund));
    }
    return null;
  }

  // ---- the server
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    const isStripe = pathname.startsWith('/v1/');
    const send = ({ status, body }, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    calls.push(`${req.method} ${pathname}`);
    const movesMoney = req.method === 'POST' && /payment_intents|\/charges|refund|charge_authorization|^\/charge$/.test(pathname);

    const key = isStripe && req.method === 'POST' && req.headers['idempotency-key'];
    if (key) {
      const sent = createHash('sha256').update(pathname + raw).digest('hex');
      const earlier = keys.get(key);
      if (earlier && !earlier.reply) {
        if (movesMoney) await waitForOthers();
        return send(stripeError(409, 'This idempotency key is being used by another request.', 'idempotency_key_in_use', 'idempotency_error'));
      }
      if (earlier && earlier.sent !== sent) return send(stripeError(400, 'Keys for idempotent requests can only be used with the same parameters.', undefined, 'idempotency_error'));
      if (earlier) return send(earlier.reply, { 'idempotent-replayed': 'true' });
      keys.set(key, { sent });
    }

    let fields = {};
    try { fields = /json/.test(req.headers['content-type'] ?? '') ? JSON.parse(raw || '{}') : parseForm(raw); } catch { /* answered below as missing fields */ }
    const reply = (isStripe ? stripe : paystack)(req.method, pathname, fields, searchParams);
    if (!reply) {
      keys.delete(key);
      unknown.push(`${req.method} ${pathname}`);
      return send(isStripe ? stripeError(404, 'The fake provider does not have this call.') : paystackError(404, 'The fake provider does not have this call.'));
    }
    if (reply.money && dropNext) {
      dropNext = false;
      if (key) keys.get(key).reply = reply;
      return req.socket.destroy();
    }
    if (movesMoney) await waitForOthers();
    if (key) keys.get(key).reply = reply;
    send(reply);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  // ---- webhooks
  const api = {
    url: `http://127.0.0.1:${server.address().port}`,
    charges, refunds, refusedRefunds, unknown, calls,
    hold,
    dropNextReply: () => { dropNext = true; },
    declineNextCharge: () => { declineNext = true; },
    // The customer finishes the newest payment page, or pays the newest unconfirmed intent.
    customerPays() {
      const session = [...sessions.values()].at(-1), tx = [...transactions.values()].at(-1), intent = [...intents.values()].at(-1);
      if (session?.expired) return false;
      if (session && !session.paid) {
        session.intent = newIntent({ metadata: session.intentMetadata }, session.amount, session.currency);
        confirm(session.intent);
        session.paid = true;
        session.intent.charge.session = session;
      } else if (tx && !tx.charge) payTransaction(tx);
      else if (intent && !intent.charge) confirm(intent);
      else return false;
      return true;
    },
    // What a paid webhook for the newest payment page would contain, without anybody paying.
    unpaidCheckout() {
      const session = [...sessions.values()].at(-1), tx = [...transactions.values()].at(-1), intent = [...intents.values()].at(-1);
      if (session) return { ref: newId('pi_'), id: newId('ch_'), amount: session.amount, currency: session.currency, metadata: session.intentMetadata, refunded: 0, session: { ...session, paid: true } };
      const open = tx ?? intent;
      return open && { ref: open.reference ?? open.id, id: newId('ch_'), number: open.number, amount: open.amount, currency: open.currency, metadata: open.metadata, refunded: 0 };
    },
    refundFromDashboard: (charge) => giveBack(charge, charge.amount - charge.refunded),
    event(type, charge, refund) {
      const common = { amount: charge.amount, currency: charge.currency, metadata: charge.metadata };
      if (type === 'charge.success') {
        return { event: type, data: showTransaction({ number: charge.number, reference: charge.ref, email: charge.email ?? 'buyer@example.test', charge, ...common }) };
      }
      if (type.startsWith('refund.') && charge.provider === 'paystack') {
        return { event: type, data: { status: type.slice(7), transaction_reference: charge.ref, refund_reference: refund.reference, amount: String(refund.amount),
          currency: charge.currency.toUpperCase(), customer: { email: charge.email }, domain: 'test' } };
      }
      const object = type.startsWith('checkout.session.') ? showSession(charge.session ?? {})
        : type.startsWith('payment_intent.') ? showIntent({ id: charge.ref, status: 'succeeded', charge, created: seconds(), ...common })
        : type.startsWith('refund.') ? showRefund(refund)
        : showCharge(charge);
      return { id: newId('evt_'), object: 'event', api_version: '2026-12-16.endive', created: seconds(), type, livemode: false, pending_webhooks: 1,
        request: { id: null, idempotency_key: null }, data: { object } };
    },
    // signature: "right", "wrong" or "missing"
    sign(event, signature = 'right') {
      const raw = JSON.stringify(event), at = seconds();
      const headers = { 'content-type': 'application/json' };
      if (signature === 'missing') return { raw, headers };
      const secret = (value) => (signature === 'wrong' ? `${value}_wrong` : value);
      const hmac = (hash, key, text) => createHmac(hash, key).update(text).digest('hex');
      if (event.object === 'event') {
        headers['stripe-signature'] = `t=${at},v1=${hmac('sha256', secret(SECRETS.stripe.webhook), `${at}.${raw}`)}`;
      } else {
        headers['paystack-signature'] = `t=${at},v1=whk_fake:${hmac('sha512', secret(SECRETS.paystack.webhook), `${at}.${raw}`)}`;
        headers['x-paystack-signature'] = hmac('sha512', secret(SECRETS.paystack.key), raw);
      }
      return { raw, headers };
    },
    close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
  return api;
}

// a[b][0][c]=1 becomes { a: { b: { 0: { c: "1" } } } }
function parseForm(raw) {
  const out = {};
  for (const [name, value] of new URLSearchParams(raw)) {
    const path = name.replaceAll(']', '').split('[');
    if (path.some((part) => part === '__proto__')) continue;
    let at = out;
    for (const part of path.slice(0, -1)) at = at[part] ??= {};
    at[path.at(-1)] = value;
  }
  return out;
}
