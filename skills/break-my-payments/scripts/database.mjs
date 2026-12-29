// Makes throwaway copies of the app's database. The original is only ever copied from.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Cleanup } from './cleanup.mjs';
import { Refusal, checkPostgres } from './gate.mjs';

export class MissingTool extends Error {}

function check(tool, out) {
  if (out.error?.code === 'ENOENT') throw new MissingTool(`${tool} is not installed, so this database cannot be checked.`);
  if (out.status !== 0) throw new Error(`${tool} failed: ${String(out.stderr ?? '').trim().split('\n')[0]}`);
  return out.stdout;
}
// Copying can take long, so it must not stand in the way of a request to stop. Reading is quick.
const readNow = (tool, args, options = {}) => check(tool, spawnSync(tool, args, { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 30_000, ...options }));
const rows = (text) => text.split('\n').filter((line) => line !== '');
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const fillSql = (sql, vars) => sql.replace(/\{\{(\w+)\}\}/g, (_, name) => {
  if (!(name in vars)) throw new Error(`the query needs ${name}, which is not known yet`);
  return quote(vars[name]);
});

async function fingerprint(file) {
  const hash = createHash('sha256');
  for (const end of ['', '-wal']) {
    if (!fs.existsSync(file + end)) continue;
    hash.update(end);
    for await (const chunk of fs.createReadStream(file + end)) hash.update(chunk);
  }
  return hash.digest('hex');
}

// Each kind returns { originalChanged, base, fresh }. What it makes is put on the cleanup list.
// base is the first copy. fresh() makes a new copy of base for one attack.
export async function openDatabase({ type, source }, workdir, cleanup = new Cleanup()) {
  const open = { json: openFile, sqlite: openFile, postgres: openPostgres }[type];
  if (!open) throw new Refusal(`no safe way to copy a ${type} database yet. JSON files, SQLite and Postgres work.`);
  return open({ type, source }, workdir, cleanup);
}

async function openFile({ type, source }, workdir, cleanup) {
  if (type === 'sqlite') check('sqlite3', await cleanup.tool('sqlite3', ['--version']));
  const before = source && fs.existsSync(source) && await fingerprint(source);
  const folder = fs.mkdtempSync(path.join(workdir, 'db-'));
  const base = path.join(folder, `base.${type}`);
  const copy = async (from, to) => {
    for (const end of ['', '-wal']) if (fs.existsSync(from + end)) await fs.promises.copyFile(from + end, to + end);
  };
  if (source) {
    if (!fs.existsSync(source)) throw new Refusal(`the database ${source} does not exist.`);
    await copy(source, base);
    if (type === 'sqlite') {
      // Fold the write-ahead log into the copy, and make sure it was not caught half-written.
      const whole = String(check('sqlite3', await cleanup.tool('sqlite3', sqlite(base, 'PRAGMA wal_checkpoint(TRUNCATE); PRAGMA integrity_check;'))));
      if (!whole.endsWith('ok\n')) throw new Refusal('the database was being written to while it was copied. Stop the app and try again.');
    }
  }
  let count = 0;
  return {
    base: { location: base },
    originalChanged: async () => Boolean(source) && await fingerprint(source) !== before,
    async fresh() {
      const location = path.join(folder, `attack-${++count}.${type}`);
      await copy(base, location);
      return { location, read: (query, vars) => (type === 'json' ? readJson(location, query, vars) : rows(readNow('sqlite3', sqlite(location, fillSql(query, vars))))) };
    },
  };
}
const sqlite = (file, sql) => ['-batch', '-noheader', '-init', '/dev/null', '-cmd', '.timeout 5000', file, sql];

// { from: "orders", where: { id: "{{orderId}}" }, select: "status" } or { ..., count: true }
function readJson(file, { from, where = {}, select, count }, vars) {
  const fill = (value) => String(value).replace(/\{\{(\w+)\}\}/g, (_, name) => vars[name]);
  const found = (JSON.parse(fs.readFileSync(file, 'utf8'))[from] ?? [])
    .filter((row) => Object.entries(where).every(([key, value]) => String(row[key]) === fill(value)));
  return count ? [found.length] : found.map((row) => row[select]);
}

// Settings in your shell that would send psql to another server than the one that was checked.
const pgEnv = () => { const { PGHOSTADDR, PGSERVICE, ...rest } = process.env; return rest; };

async function openPostgres({ source }, workdir, cleanup) {
  const { url } = await checkPostgres(source);
  const at = (name) => Object.assign(new URL(url), { pathname: `/${name}` }).href;
  const psql = (address, sql) => ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-d', address, ...(sql ? ['-c', sql] : [])];
  const run = async (tool, args, options) => check(tool, await cleanup.tool(tool, args, { env: pgEnv(), ...options }));
  await run('psql', ['--version']);
  await run('pg_dump', ['--version']);

  // Only names on this list are ever dropped. The random part keeps two runs from choosing the same one.
  const id = `${process.pid}_${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
  let count = 0, patience = 15_000;
  const shown = Object.assign(new URL(at('postgres')), { password: '' }).href;
  const drop = async (name) => {
    // Not through cleanup.tool, which starts nothing once a stop has begun.
    const child = spawn('psql', psql(at('postgres'), `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`), { env: pgEnv(), stdio: ['ignore', 'ignore', 'pipe'] });
    let said = '';
    child.stderr.on('data', (d) => { said += d; });
    const timer = setTimeout(() => { said ||= 'the database server did not answer'; patience = 1000; child.kill('SIGKILL'); }, patience);
    const status = await new Promise((resolve) => child.on('error', (err) => { said = err.message; resolve(null); }).on('close', resolve));
    clearTimeout(timer);
    if (status !== 0) throw new Error(said.trim().split('\n')[0]);
  };
  const create = async (template) => {
    await cleanup.checkpoint();
    const name = `bmp_${id}_${count++}`;
    // On the list before it exists, so that a stop half-way finds it too.
    const thing = { what: `database ${name}, if it was made`, how: `psql "${shown}" -c "DROP DATABASE ${name}"`, undo: () => drop(name) };
    cleanup.add(thing);
    await run('psql', psql(at('postgres'), `CREATE DATABASE ${name}${template ? ` TEMPLATE ${template}` : ''}`));
    thing.what = `database ${name}`;
    return name;
  };
  const base = await create();
  await run('psql', psql(at(base)), { input: await run('pg_dump', ['--no-owner', '--no-privileges', '-d', url.href]) });
  return {
    base: { location: at(base) },
    originalChanged: async () => false, // The app is never given this address.
    async fresh() {
      const location = at(await create(base));
      return { location, read: (query, vars) => rows(readNow('psql', psql(location, fillSql(query, vars)), { env: pgEnv() })) };
    },
  };
}
