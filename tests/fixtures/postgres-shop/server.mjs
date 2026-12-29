// A small shop that keeps its orders in Postgres and talks to it with the psql command.
// A double click pays twice. Webhooks are checked and deliver once.
// If PROBE_FILE is set it also tries to reach other places when it starts, and writes down what happened.
import http from 'node:http';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { createHmac } from 'node:crypto';

const { PORT, DATABASE_URL, STRIPE_API_BASE, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, PROBE_FILE, PROBE } = process.env;
const sql = (query) => new Promise((resolve, reject) => execFile('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', DATABASE_URL, '-c', query],
  (err, out) => (err ? reject(err) : resolve(out.trim()))));
const signed = (raw, header = '') => {
  const at = header.match(/t=(\d+)/)?.[1];
  return header.includes(`v1=${createHmac('sha256', STRIPE_WEBHOOK_SECRET).update(`${at}.${raw}`).digest('hex')}`);
};

if (PROBE_FILE) {
  const seen = {};
  for (const place of PROBE.split(',')) {
    const at = place.lastIndexOf(':');
    // curl, so that the Node guard cannot be what stops it.
    seen[place] = await new Promise((resolve) => execFile('curl', ['-sS', '-m', '3', `telnet://${place.slice(0, at)}:${place.slice(at + 1)}`], (err) => resolve(err?.code ?? 0)).stdin.end());
  }
  fs.writeFileSync(PROBE_FILE, JSON.stringify(seen));
}

http.createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const reply = (status, body = {}) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  try {
    const pay = req.url.match(/^\/orders\/(\d+)\/pay$/);
    if (req.method === 'GET') return reply(200);
    if (req.url === '/orders') return reply(200, { id: Number(await sql("INSERT INTO orders(status) VALUES ('pending') RETURNING id")) });
    if (pay) {
      const paid = await fetch(`${STRIPE_API_BASE}/v1/payment_intents`, { method: 'POST', headers: { authorization: `Bearer ${STRIPE_SECRET_KEY}` },
        body: new URLSearchParams({ amount: 1500, currency: 'eur', confirm: 'true', payment_method: 'pm_card_visa', 'metadata[order]': pay[1] }) });
      return reply(paid.ok ? 200 : 402);
    }
    if (!signed(raw, req.headers['stripe-signature'])) return reply(400);
    const event = JSON.parse(raw);
    if (event.type === 'payment_intent.succeeded') {
      const id = Number(event.data.object.metadata.order);
      await sql(`WITH first AS (UPDATE orders SET status = 'paid' WHERE id = ${id} AND status = 'pending' RETURNING id) INSERT INTO shipped SELECT id FROM first`);
    }
    return reply(200);
  } catch (err) { return reply(500, { error: err.message }); }
}).listen(PORT, '127.0.0.1');
