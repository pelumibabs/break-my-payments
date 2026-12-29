// The smallest provider that lets the demo shops be tested on their own.
// It waits for a second charge or refund before answering, so that two clicks
// always overlap, and it can hang up on the first charge after taking the money.
import http from 'node:http';

export async function startStub({ dropFirstReply = false } = {}) {
  const charges = [], refunds = [], keys = new Map();
  let waiting = [];
  const hold = () => new Promise((resolve) => {
    waiting.push(resolve);
    const release = () => { waiting.forEach((r) => r()); waiting = []; };
    waiting.length > 1 ? release() : setTimeout(release, 150);
  });

  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const form = Object.fromEntries(new URLSearchParams(body));
    const key = req.headers['idempotency-key'];
    let reply = key && keys.get(key);
    if (!reply) {
      if (req.url === '/v1/payment_intents') {
        reply = { id: `pi_${charges.length + 1}`, status: 'succeeded', amount: +form.amount, currency: form.currency };
        charges.push(reply);
      } else {
        reply = { id: `re_${refunds.length + 1}`, status: 'succeeded', amount: +form.amount };
        refunds.push(reply);
      }
      if (key) keys.set(key, reply);
      if (dropFirstReply && charges.length === 1) return req.socket.destroy();
      await hold();
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(reply));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, charges, refunds, close: () => server.close() };
}
