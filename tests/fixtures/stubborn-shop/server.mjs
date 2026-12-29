// A shop that is hard to stop, for tests/stopping.test.mjs. It keeps its orders in SQLite or Postgres.
//   PIDS     a file where it writes the number of every process it starts
//   HANG_AT  startup: never opens its port. attack: stops answering once the attacks have begun
//   REACHED  a file it makes when it gets to that point
//   IGNORE   it and its children ignore every request to stop
//   CHILDREN starts one ordinary child, and one that has cut itself loose
import http from 'node:http';
import fs from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';

const { PORT, DB, PROVIDER, PIDS, HANG_AT, REACHED, IGNORE, CHILDREN } = process.env;
const deaf = "for (const s of ['SIGINT','SIGTERM','SIGHUP']) process.on(s, () => {});";
if (IGNORE) for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => {});
const note = (what, pid) => fs.appendFileSync(PIDS, `${what} ${pid}\n`);
note('app', process.pid);
if (CHILDREN) {
  for (const detached of [false, true]) {
    const child = spawn(process.execPath, ['-e', `${IGNORE ? deaf : ''} setInterval(() => {}, 1000)`], { stdio: 'ignore', detached });
    note(detached ? 'loose' : 'child', child.pid);
    child.unref();
  }
}
const sql = (query) => (DB.startsWith('postgres')
  ? execFileSync('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', DB, '-c', query])
  : execFileSync('sqlite3', ['-batch', DB, query])).toString().trim();

const server = http.createServer(async (req, res) => {
  for await (const _ of req);
  const reply = (status, body = {}) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (req.method === 'GET') return reply(200);
  if (req.url === '/orders') return reply(200, { id: Number(sql("INSERT INTO orders(status) VALUES ('pending') RETURNING id")) });
  if (HANG_AT === 'attack' && fs.readFileSync(PIDS, 'utf8').match(/^app /gm).length > 1) return fs.writeFileSync(REACHED, '');
  const paid = await fetch(`${PROVIDER}/v1/payment_intents`, { method: 'POST', headers: { authorization: 'Bearer x' },
    body: new URLSearchParams({ amount: 1500, currency: 'eur', confirm: 'true', payment_method: 'pm_card_visa' }) });
  return reply(paid.ok ? 200 : 402);
});
if (HANG_AT === 'startup') { fs.writeFileSync(REACHED, ''); setInterval(() => {}, 1000); } else server.listen(PORT, '127.0.0.1');
