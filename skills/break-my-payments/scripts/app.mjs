// Starts the app under attack and talks to it like a browser would.
import net from 'node:net';
import path from 'node:path';
import { childEnv, checkResolvesLocally, hideAll } from './gate.mjs';
import { guardEnv } from './isolation.mjs';
import { SECRETS } from './fake-provider.mjs';
import { fill } from './map.mjs';

// The reason often repeats what the app said, and it ends up in the report.
export class NotTested extends Error { constructor(reason) { super(hideAll(reason)); } }

const freePort = () => new Promise((resolve) => {
  const server = net.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
});

function settings(map, { port, providerUrl, dbLocation, workdir }) {
  const secrets = SECRETS[map.provider];
  const db = map.database.type === 'postgres' ? new URL(dbLocation) : null;
  const vars = { port, provider: providerUrl, providerName: map.provider, db: dbLocation, secretKey: secrets.key, publicKey: secrets.publicKey, webhookSecret: secrets.webhook,
    ...(db && { dbHost: db.hostname, dbPort: db.port || '5432', dbUser: decodeURIComponent(db.username), dbPassword: decodeURIComponent(db.password), dbName: db.pathname.slice(1) }) };
  const env = childEnv(process.env, fill(map.app.env ?? {}, vars));
  const guard = guardEnv(workdir, providerUrl);
  if (env.NODE_OPTIONS) guard.NODE_OPTIONS += ` ${env.NODE_OPTIONS}`;
  return { vars, env: { ...env, ...guard } };
}

// Commands that prepare the database copy, such as migrations. They run under the same block.
export async function runSetup(map, isolation, dbLocation, workdir, cleanup) {
  for (const command of map.app.setup ?? []) {
    const { vars, env } = settings(map, { port: 9, providerUrl: 'http://127.0.0.1:9', dbLocation, workdir });
    const [file, ...args] = isolation.wrap(fill(command, vars));
    await cleanup.checkpoint();
    const { status, said } = await runToEnd(cleanup.startApp(file, args, { cwd: map.dir, env, stdio: ['ignore', 'pipe', 'pipe'] }), 300_000);
    await cleanup.stopApps();
    if (status !== 0) throw new NotTested(`the setup command "${command.join(' ')}" failed: ${lastLines(said)}`);
  }
}
function runToEnd(child, ms) {
  return new Promise((resolve) => {
    let out = '', err = '';
    const end = (status) => { clearTimeout(timer); resolve({ status, said: err || out }); };
    const timer = setTimeout(() => { err += '\nit took too long'; end(null); }, ms);
    child.stdout.on('data', (d) => { out = (out + d).slice(-4000); });
    child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    child.on('error', (error) => { err += error.message; end(null); });
    // Something it left running may keep the output open, so do not wait for that for long.
    child.on('exit', (status) => setTimeout(end, 200, status)).on('close', end);
  });
}
const lastLines = (text) => text.trim().split('\n').slice(-3).join(' | ').slice(-400);

export async function startApp({ map, isolation, provider, database, workdir, cleanup }) {
  const port = await freePort();
  const { vars, env } = settings(map, { port, providerUrl: provider.url, dbLocation: database.location, workdir });
  const url = fill(map.app.url ?? 'http://localhost:{{port}}', vars);
  await checkResolvesLocally(url);
  const [file, ...args] = isolation.wrap(fill(map.app.start, vars));
  await cleanup.checkpoint();
  const child = cleanup.startApp(file, args, { cwd: map.dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', gone = false;
  const keep = (chunk) => { output = (output + chunk).slice(-4000); };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  child.on('error', (err) => { gone = true; keep(err.message); });
  // Something it started may keep the output open, so do not wait for that for long.
  child.on('exit', () => setTimeout(() => { gone = true; }, 200)).on('close', () => { gone = true; });
  const stop = () => cleanup.stopApps();
  const deadline = Date.now() + (map.app.startSeconds ?? 30) * 1000;
  for (;;) {
    if (gone || Date.now() > deadline) { await stop(); throw new NotTested(`the app did not start: ${lastLines(output) || 'no output'}`); }
    const up = await fetch(new URL(map.app.ready ?? '/', url), { redirect: 'manual', signal: AbortSignal.timeout(5000) }).then((r) => r.arrayBuffer()).then(() => true, () => false);
    if (up && !gone) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  return { url, stop, output: () => output };
}

// One customer: remembers cookies and the values saved from earlier replies.
export class Customer {
  constructor(app, database) { this.app = app; this.database = database; this.cookies = new Map(); this.vars = {}; }

  // Sends one request. Never throws for a bad status, so attacks can look at the answer.
  async send(step) {
    const { method, path: where, headers = {}, json, form } = fill({ ...step, save: undefined }, this.vars);
    const body = json !== undefined ? JSON.stringify(json) : form !== undefined ? new URLSearchParams(form) : undefined;
    const origin = new URL(this.app.url).origin;
    let res, text;
    try {
      res = await fetch(new URL(where, this.app.url), {
        method, body, redirect: 'manual', signal: AbortSignal.timeout(30_000),
        headers: { origin, referer: `${origin}/`, ...(json !== undefined && { 'content-type': 'application/json' }),
          ...(this.cookies.size && { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') }), ...headers },
      });
      text = await res.text();
    } catch (err) {
      return { ok: false, status: 0, text: err.message, label: `${method} ${where}` };
    }
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';'), at = pair.indexOf('=');
      this.cookies.set(pair.slice(0, at).trim(), pair.slice(at + 1));
    }
    const reply = { ok: res.status < 400, status: res.status, text, headers: res.headers, label: `${method} ${where}` };
    if (reply.ok) this.save(step.save, reply);
    return reply;
  }

  save(wanted = {}, reply) {
    for (const [name, from] of Object.entries(wanted)) {
      let value;
      if (from.json) { try { value = from.json.split('.').reduce((at, key) => at?.[key], JSON.parse(reply.text)); } catch { /* not JSON */ } }
      else if (from.db) [value] = this.database.read(from.db, this.vars);
      else value = (from.header ? reply.headers.get(from.header) ?? '' : reply.text).match(new RegExp(from.regex))?.[1];
      if (value === undefined || value === null) throw new NotTested(`could not find ${name} in the reply to ${reply.label}`);
      this.vars[name] = value;
    }
  }

  // Like send, but a reply without the values it should carry counts as a failure too.
  // Some apps answer a failed payment with a redirect instead of an error.
  async attempt(step) {
    try { return await this.send(step); } catch (err) {
      if (!(err instanceof NotTested)) throw err;
      return { ok: false, status: 'a reply without an order', text: err.message };
    }
  }

  async must(step) {
    const reply = await this.send(step);
    if (!reply.ok) throw Object.assign(new NotTested(`${reply.label} answered ${reply.status || 'nothing'}: ${reply.text.trim().slice(0, 200)}`), { step });
    return reply;
  }
}
