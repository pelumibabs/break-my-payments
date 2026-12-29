// Makes throwaway copies of the app's database. The original is only ever copied from.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Refusal, isLocalName } from './gate.mjs';

export class MissingTool extends Error {}

function run(tool, args, options = {}) {
  const out = spawnSync(tool, args, { encoding: 'utf8', maxBuffer: 1 << 28, ...options });
  if (out.error?.code === 'ENOENT') throw new MissingTool(`${tool} is not installed, so this database cannot be checked.`);
  if (out.status !== 0) throw new Error(`${tool} failed: ${(out.stderr ?? '').trim().split('\n')[0]}`);
  return out.stdout;
}
const rows = (text) => text.split('\n').filter((line) => line !== '');
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const fillSql = (sql, vars) => sql.replace(/\{\{(\w+)\}\}/g, (_, name) => {
  if (!(name in vars)) throw new Error(`the query needs ${name}, which is not known yet`);
  return quote(vars[name]);
});

function fingerprint(file) {
  const hash = createHash('sha256');
  for (const end of ['', '-wal']) if (fs.existsSync(file + end)) hash.update(end).update(fs.readFileSync(file + end));
  return hash.digest('hex');
}

// Each kind returns { originalChanged, base, fresh, close }.
// base is the first copy. fresh() makes a new copy of base for one attack.
export async function openDatabase({ type, source }, workdir) {
  const open = { json: openFile, sqlite: openFile, postgres: openPostgres }[type];
  if (!open) throw new Refusal(`no safe way to copy a ${type} database yet. JSON files, SQLite and Postgres work.`);
  return open({ type, source }, workdir);
}

function openFile({ type, source }, workdir) {
  if (type === 'sqlite') run('sqlite3', ['--version']);
  const before = source && fingerprint(source);
  const folder = fs.mkdtempSync(path.join(workdir, 'db-'));
  const base = path.join(folder, `base.${type}`);
  const copy = (from, to) => {
    for (const end of ['', '-wal']) if (fs.existsSync(from + end)) fs.copyFileSync(from + end, to + end);
  };
  if (source) {
    if (!fs.existsSync(source)) throw new Refusal(`the database ${source} does not exist.`);
    copy(source, base);
    if (type === 'sqlite') {
      // Fold the write-ahead log into the copy, and make sure it was not caught half-written.
      const check = sqlite(base, 'PRAGMA wal_checkpoint(TRUNCATE); PRAGMA integrity_check;');
      if (!check.endsWith('ok\n')) throw new Refusal('the database was being written to while it was copied. Stop the app and try again.');
    }
  }
  let count = 0;
  return {
    base: { location: base },
    originalChanged: () => Boolean(source) && fingerprint(source) !== before,
    async fresh() {
      const location = path.join(folder, `attack-${++count}.${type}`);
      copy(base, location);
      return { location, read: (query, vars) => (type === 'json' ? readJson(location, query, vars) : rows(sqlite(location, fillSql(query, vars)))), close() {} };
    },
    close: () => fs.rmSync(folder, { recursive: true, force: true }),
  };
}
const sqlite = (file, sql) => run('sqlite3', ['-batch', '-noheader', '-init', '/dev/null', '-cmd', '.timeout 5000', file, sql]);

// { from: "orders", where: { id: "{{orderId}}" }, select: "status" } or { ..., count: true }
function readJson(file, { from, where = {}, select, count }, vars) {
  const fill = (value) => String(value).replace(/\{\{(\w+)\}\}/g, (_, name) => vars[name]);
  const found = (JSON.parse(fs.readFileSync(file, 'utf8'))[from] ?? [])
    .filter((row) => Object.entries(where).every(([key, value]) => String(row[key]) === fill(value)));
  return count ? [found.length] : found.map((row) => row[select]);
}

function openPostgres({ source }) {
  let url;
  try { url = new URL(source); } catch { throw new Refusal('the Postgres address is not a valid postgres:// address.'); }
  // The query can carry another host, so it is dropped along with everything else in it.
  url.search = '';
  if (!isLocalName(url.hostname)) throw new Refusal('the Postgres server is not on this machine.');
  const at = (name) => Object.assign(new URL(url), { pathname: `/${name}` }).href;
  const psql = (address, sql, options) => run('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-d', address, ...(sql ? ['-c', sql] : [])], options);
  run('psql', ['--version']);
  run('pg_dump', ['--version']);
  const mine = [];
  const create = (template) => {
    const name = `bmp_${process.pid}_${Date.now().toString(36)}_${mine.length}`;
    psql(at('postgres'), `CREATE DATABASE ${name}${template ? ` TEMPLATE ${template}` : ''}`);
    mine.push(name);
    return name;
  };
  const base = create();
  psql(at(base), null, { input: run('pg_dump', ['--no-owner', '--no-privileges', '-d', url.href]) });
  return {
    base: { location: at(base) },
    originalChanged: () => false, // The app is never given this address.
    async fresh() {
      const location = at(create(base));
      return { location, read: (query, vars) => rows(psql(location, fillSql(query, vars))), close() {} };
    },
    close() { for (const name of mine) psql(at('postgres'), `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); },
  };
}
