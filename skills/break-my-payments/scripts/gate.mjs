// The safety gate. Everything here either allows the run or throws a Refusal.
import dns from 'node:dns/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export class Refusal extends Error {
  constructor(message) { super(`Refused: ${message}`); this.name = 'Refusal'; }
}

// ---- Nothing this tool says may show a key or a password
// hide() knows what they look like. It leaves the rest as it was, so a command still works.
export const hide = (text) => String(text).replace(/\b(sk|pk|rk|whsec)_\w+/g, '[key hidden]')
  .replace(/(\w+:\/\/[^\s:/@]*):\S*@/g, '$1:[hidden]@')
  .replace(/\b(\w*(?:password|passwd|pwd))(["']?\s*[:=]\s*)[^\s,;]+/gi, '$1$2[hidden]');
// hideAll() is for text from elsewhere, such as an error of psql or the app. It also takes out the
// passwords this run knows, wherever they are. A very short one only counts as a whole word.
const known = new Set();
export function keepSecret(value) {
  if (!value) return;
  known.add(value);
  try { known.add(decodeURIComponent(value)); } catch { /* not encoded */ }
}
export function hideAll(text) {
  let out = String(text);
  for (const secret of [...known].sort((a, b) => b.length - a.length)) {
    const exact = secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(secret.length < 4 ? `(?<!\\w)${exact}(?!\\w)` : exact, 'g'), '[hidden]');
  }
  return hide(out);
}

// ---- 1. Only this machine
const LOCAL_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

export function checkTarget(address) {
  let url;
  try { url = new URL(address); } catch { throw new Refusal('the target is not a web address.'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Refusal('the target must be an http address.');
  if (!isLocalName(url.hostname)) {
    throw new Refusal(`${url.hostname} is not this machine. Only localhost, 127.0.0.1, ::1 and .test addresses are allowed.`);
  }
  return url;
}
export const isLocalName = (host) => LOCAL_NAMES.has(host.toLowerCase()) || /^[a-z0-9-]+(\.[a-z0-9-]+)*\.test$/i.test(host);

// A .test name can be pointed anywhere by a hosts file, so look where it goes.
export async function checkResolvesLocally(address, lookup = (host) => dns.lookup(host, { all: true })) {
  const { hostname } = checkTarget(address);
  if (LOCAL_NAMES.has(hostname)) return;
  const found = await lookup(hostname).catch(() => []);
  if (!found.length) throw new Refusal(`${hostname} does not resolve to this machine.`);
  for (const { address: ip } of found) {
    if (ip !== '127.0.0.1' && ip !== '::1') throw new Refusal(`${hostname} points to another machine.`);
  }
}

// ---- 2. No live keys. Reports where a key is, never what it is.
const LIVE_KEY = /\b(sk|rk|pk)_live_[A-Za-z0-9]+/;
const SKIP_FOLDERS = new Set(['node_modules', '.git', 'vendor', 'venv', '.venv', '__pycache__']);

function* envFiles(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (!SKIP_FOLDERS.has(entry.name)) yield* envFiles(full); }
    else if (/^\.env/.test(entry.name) || /\.env$/.test(entry.name)) yield full;
  }
}
const safeName = (text) => (/^\w+$/.test(text) && !LIVE_KEY.test(text) ? text : 'no name');

export function findLiveKeys({ env, dir }) {
  const found = [];
  for (const [name, value] of Object.entries(env)) {
    if (LIVE_KEY.test(value)) found.push(`${safeName(name)} in the environment`);
  }
  for (const file of envFiles(dir)) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (!LIVE_KEY.test(line)) return;
      const name = safeName(line.split('=')[0].replace(/^\s*(export\s+)?/, '').trim());
      found.push(`${path.relative(dir, file)} line ${i + 1} (${name})`);
    });
  }
  return found;
}
export function checkKeys(where) {
  const found = findLiveKeys(where);
  if (found.length) throw new Refusal(`live payment keys found.\n  ${found.join('\n  ')}\nMove them out of this project, then run again.`);
}

// ---- 3. The app gets a short list of harmless settings plus what the run gives it.
// Your own keys, proxies and database address are not on the list.
const KEEP = ['PATH', 'HOME', 'USER', 'SHELL', 'LANG', 'LC_ALL', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'APPDATA', 'LOCALAPPDATA', 'JAVA_HOME', 'GOPATH'];
export function childEnv(env, extra = {}) {
  const kept = Object.fromEntries(KEEP.filter((name) => env[name]).map((name) => [name, env[name]]));
  return { ...kept, ...extra };
}

// ---- 4. The app must be told to use the copy of the database.
export function checkDatabaseHandover(map) {
  if (!JSON.stringify([map.app.env ?? {}, map.app.start]).includes('{{db}}')) {
    throw new Refusal('the app is not told to use the database copy. Put {{db}} in app.env or app.start.');
  }
}

// ---- 5. A Postgres server must be on this machine too. Gives back the one address that may be used.
export const userName = () => { try { return os.userInfo().username; } catch { return process.env.USER ?? ''; } };
export async function checkPostgres(source, lookup = (host) => dns.lookup(host, { all: true })) {
  let url;
  keepSecret(String(source).match(/:\/\/[^:@/]*:(.*)@/)?.[1]);
  keepSecret(process.env.PGPASSWORD);
  try { url = new URL(source); } catch { throw new Refusal('the Postgres address is not a valid postgres:// address.'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Refusal('the Postgres address is not a valid postgres:// address.');
  if (!isLocalName(url.hostname)) throw new Refusal('the Postgres server is not on this machine.');
  keepSecret(url.password);
  keepSecret(url.searchParams.get('password'));
  // The query can carry another host, so it is dropped along with everything else in it.
  url.search = '';
  url.port ||= '5432';
  url.username ||= process.env.PGUSER || userName();
  let hosts = { localhost: ['127.0.0.1', '::1'], '127.0.0.1': ['127.0.0.1'], '[::1]': ['::1'] }[url.hostname.toLowerCase()];
  if (!hosts) {
    const found = await lookup(url.hostname).catch(() => []);
    await checkResolvesLocally(`http://${url.hostname}`, async () => found);
    hosts = [...new Set(found.map((f) => f.address))];
  }
  return { url, hosts, port: Number(url.port) };
}
