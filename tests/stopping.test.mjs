// What is left behind when a run is stopped before the end. It should be nothing of this run, and
// everything of anybody else. Each test has its own temporary folder, and next to the run there is
// always another run's folder, process and database that must survive.
// With BMP_TEST_POSTGRES set, the same tests also run on Postgres.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { root } from './helpers/attack.mjs';

const scripts = path.join(root, 'skills/break-my-payments/scripts');
const shopDir = path.join(root, 'tests/fixtures/stubborn-shop');
const server = process.env.BMP_TEST_POSTGRES;
const has = (tool) => !spawnSync(tool, ['--version']).error;
const KINDS = { sqlite: has('sqlite3') ? false : 'needs sqlite3', postgres: !server && 'set BMP_TEST_POSTGRES to a Postgres server on this machine' };
const LEFT = /^bmp_[0-9]+_[a-z0-9]+_[0-9]+$/;

const sql = (address, query) => {
  const out = spawnSync('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', address, '-c', query], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  return out.stdout.trim().split('\n').filter(Boolean);
};
const databases = () => sql(server, 'SELECT datname FROM pg_database');
const alive = (pid) => {
  try { process.kill(pid, 0); } catch { return false; }
  if (process.platform !== 'linux') return true;
  try { return !/\) [ZX] /.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; }
};
const until = async (what, seconds, ready) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) if (ready()) return;
  assert.fail(`waited ${seconds} s for ${what}`);
};
const pids = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => l.split(' ')).map(([what, pid]) => ({ what, pid: Number(pid) })) : []);

let number = 0;
function setUp(t, kind, { env = {}, app = {}, shims = {} } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stopping-')));
  const tmp = path.join(dir, 'tmp'), bin = path.join(dir, 'bin'), reached = path.join(dir, 'reached'), pidFile = path.join(dir, 'pids');
  fs.mkdirSync(path.join(tmp, 'break-my-payments-another'), { recursive: true });
  fs.mkdirSync(bin);
  for (const [tool, body] of Object.entries(shims)) {
    const real = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
    fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\nREAL='${real}'; REACHED='${reached}'\n${body}\nexec "$REAL" "$@"\n`, { mode: 0o755 });
  }
  const tables = 'CREATE TABLE orders(id INTEGER PRIMARY KEY, status TEXT)';
  let source = path.join(dir, 'shop.db');
  const others = [];
  if (kind === 'postgres') {
    const name = `shop_${process.pid}_${++number}`;
    others.push(name, `bmp_mine_${process.pid}_${number}`, `bmp_${process.pid}_another_${number}`);
    for (const other of others) sql(server, `CREATE DATABASE ${other}`);
    source = Object.assign(new URL(server), { pathname: `/${name}` }).href;
    sql(source, tables.replace('INTEGER', 'SERIAL'));
  } else assert.equal(spawnSync('sqlite3', [source, `${tables}; INSERT INTO orders(status) VALUES ('mine')`]).status, 0);
  const before = kind === 'postgres' ? null : fs.readFileSync(source);
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'server.mjs'], { cwd: shopDir, stdio: 'ignore', detached: true });
  t.after(() => {
    for (const pid of [other.pid, ...pids(pidFile).map((p) => p.pid)]) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
    for (const name of others) sql(server, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  fs.writeFileSync(path.join(dir, 'map.json'), JSON.stringify({
    name: 'stubborn-shop', dir: shopDir, provider: 'stripe', price: { amount: 1500, currency: 'eur' }, database: { type: kind, source },
    app: { start: ['node', 'server.mjs'], ...app, env: { PORT: '{{port}}', DB: '{{db}}', PROVIDER: '{{provider}}', PIDS: pidFile, REACHED: reached, ...env } },
    flow: { order: [{ method: 'POST', path: '/orders', json: {}, save: { orderId: { json: 'id' } } }], pay: { method: 'POST', path: '/pay', json: {} } },
  }));
  const options = { cwd: dir, env: { ...process.env, TMPDIR: tmp, PATH: `${bin}:${process.env.PATH}` } };
  const runner = path.join(scripts, 'run.mjs');
  const plan = spawnSync(process.execPath, [runner, 'map.json', '--save', 'run.json'], { ...options, encoding: 'utf8' });
  const args = [runner, 'map.json', '--save', 'run.json', '--confirm', plan.stdout.match(/--confirm (\w+)/)?.[1]];
  const databasesBefore = kind === 'postgres' && databases();
  return {
    dir, tmp, args, options, reached, pidFile,
    start(command = process.execPath, commandArgs = args) {
      const child = spawn(command, commandArgs, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { out += d; });
      const done = new Promise((resolve) => child.on('close', (status, signal) => resolve({ status, signal, out })));
      return { child, done, out: () => out };
    },
    atPoint: (run) => until('the run to get there', 40, () => { assert.equal(run?.child.exitCode ?? null, null, run?.out()); return fs.existsSync(reached); }),
    nothingLeft(out) {
      for (const { what, pid } of pids(pidFile)) assert.equal(alive(pid), false, `${what} ${pid} is still running\n${out}`);
      assert.deepEqual(fs.readdirSync(tmp), ['break-my-payments-another'], out);
      if (kind === 'postgres') {
        assert.deepEqual(databases().filter((d) => LEFT.test(d) && !databasesBefore.includes(d) && !d.includes('_another_')), [], out);
        for (const name of others) assert.ok(databases().includes(name), `${name} was not made by this run`);
      } else assert.deepEqual(fs.readFileSync(source), before, 'the original is untouched');
      assert.ok(alive(other.pid), 'a process this run did not start is left alone');
    },
    noReport() { for (const file of ['payment-report.md', 'run.json']) assert.equal(fs.existsSync(path.join(dir, file)), false, `${file} was written`); },
  };
}

const CODES = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };
const HELD = {
  sqlite: { sqlite3: 'case "$*" in *integrity_check*) : > "$REACHED"; exec sleep 60;; esac' },
  postgres: { pg_dump: 'case "$*" in *--version*) ;; *) : > "$REACHED"; exec sleep 60;; esac' },
};
const STAGES = {
  'while the database is being copied': (kind) => ({ shims: HELD[kind] }),
  'while a setup command runs': () => ({ app: { setup: [['node', '-e', "require('fs').appendFileSync(process.env.PIDS, 'setup ' + process.pid + '\\n'); require('fs').writeFileSync(process.env.REACHED, ''); setInterval(() => {}, 1000)"]] } }),
  'while the app starts': () => ({ env: { HANG_AT: 'startup', CHILDREN: '1' } }),
  'during an attack': () => ({ env: { HANG_AT: 'attack', CHILDREN: '1' } }),
  'during an attack on an app that ignores it': () => ({ env: { HANG_AT: 'attack', CHILDREN: '1', IGNORE: '1' } }),
};

for (const [kind, skip] of Object.entries(KINDS)) {
  for (const [i, [stage, options]] of Object.entries(STAGES).entries()) {
    // Every stage gets one signal, and an attack gets all three.
    for (const signal of stage === 'during an attack' ? Object.keys(CODES) : [Object.keys(CODES)[i % 2]]) {
      test(`${kind}: ${signal} ${stage} leaves nothing behind`, { skip }, async (t) => {
        const it = setUp(t, kind, options(kind));
        const run = it.start();
        await it.atPoint(run);
        run.child.kill(signal);
        const { status, out } = await run.done;
        assert.equal(status, CODES[signal], out);
        it.nothingLeft(out);
        it.noReport();
        assert.match(out, /Stopped before the end/);
        assert.match(out, /nothing of this run is left/i);
        assert.doesNotMatch(out, /bugs? found|No money went wrong/);
      });
    }
  }
}
test('postgres: stopped in the middle of making a copy, the half-made copy goes too', { skip: KINDS.postgres }, async (t) => {
  // The database is there, but the command that makes it has not come back yet.
  const it = setUp(t, 'postgres', { shims: { psql: 'case "$*" in *TEMPLATE*) "$REAL" "$@"; : > "$REACHED"; exec sleep 60;; esac' } });
  const run = it.start();
  await it.atPoint(run);
  run.child.kill('SIGTERM');
  const { status, out } = await run.done;
  assert.equal(status, 143, out);
  it.nothingLeft(out);
});
test('postgres: a copy that cannot be removed is named, with the command that removes it', { skip: KINDS.postgres }, async (t) => {
  const it = setUp(t, 'postgres', { env: { HANG_AT: 'attack' }, shims: { psql: 'case "$*" in *DROP*) echo "ERROR: not today" >&2; exit 1;; esac' } });
  const run = it.start();
  await it.atPoint(run);
  run.child.kill('SIGINT');
  const { status, out } = await run.done;
  assert.equal(status, 130, out);
  const left = databases().filter((d) => out.includes(d) && LEFT.test(d));
  t.after(() => { for (const name of left) sql(server, `DROP DATABASE IF EXISTS ${name}`); });
  assert.ok(left.length >= 2, out);
  for (const name of left) assert.match(out, new RegExp(`psql "postgres.*" -c "DROP DATABASE ${name}"`));
  const { password } = new URL(server);
  if (password) assert.ok(!out.includes(`:${password}@`), 'the password is not printed');
  assert.doesNotMatch(out, /nothing of this run is left/i);
});

const sqlite = { skip: KINDS.sqlite };
test('a run that ends normally also stops what the app started and left running', sqlite, async (t) => {
  const it = setUp(t, 'sqlite', { env: { CHILDREN: '1' } });
  const { status, out } = await it.start().done;
  assert.equal(status, 1, out); // it charges twice for two clicks
  assert.ok(pids(it.pidFile).some((p) => p.what === 'loose'));
  it.nothingLeft(out);
});
test('a second Ctrl-C does not wait for the app, and still cleans up', sqlite, async (t) => {
  const it = setUp(t, 'sqlite', { env: { HANG_AT: 'attack', IGNORE: '1' } });
  const run = it.start();
  await it.atPoint(run);
  run.child.kill('SIGINT');
  await until('the first answer', 10, () => /Stopping/.test(run.out()));
  const asked = Date.now();
  await new Promise((r) => setTimeout(r, 700));
  run.child.kill('SIGINT');
  const { status, out } = await run.done;
  assert.ok(Date.now() - asked < 2900, `took ${Date.now() - asked} ms`);
  assert.equal(status, 130, out);
  assert.match(out, /without waiting/);
  it.nothingLeft(out);
});
test('something that crashes inside the tool: the run cleans up and does not look like a result', sqlite, async (t) => {
  for (const crash of ['throw new Error("broken tool")', 'setTimeout(() => { throw new Error("broken tool"); })', 'Promise.reject(new Error("broken tool"))']) {
    const it = setUp(t, 'sqlite', { env: { CHILDREN: '1' } });
    const file = path.join(it.dir, 'crash.mjs');
    // Breaks at the moment the first attack has ended, with the plan already agreed to.
    fs.writeFileSync(file, `const log = console.log; console.log = (line) => { log(line); if (/^1\\. .*: /.test(line)) { ${crash} } };
      const { main } = await import(${JSON.stringify(path.join(scripts, 'run.mjs'))});
      process.exitCode = await main(process.argv.slice(2));`);
    const { status, out } = await it.start(process.execPath, [file, ...it.args.slice(1)]).done;
    assert.equal(status, 5, out);
    assert.match(out, /broken tool/);
    it.nothingLeft(out);
    it.noReport();
  }
});

// ---- a real terminal, where Ctrl-C goes to every process in it and closing it takes the output away
const PTY = `
import os, pty, sys, time, select, signal
reached, how = sys.argv[1], sys.argv[2]
pid, fd = pty.fork()
if pid == 0: os.execvp(sys.argv[3], sys.argv[3:])
out, sent, end = b'', False, time.time() + 60
while time.time() < end:
    if not sent and os.path.exists(reached):
        sent = True
        if how == 'close': os.close(fd); break
        os.write(fd, b'\\x03')
    if select.select([fd], [], [], 0.05)[0]:
        try: data = os.read(fd, 65536)
        except OSError: break
        if not data: break
        out += data
sys.stdout.buffer.write(out); sys.stdout.flush()
_, status = os.waitpid(pid, 0)
print('exit', os.WEXITSTATUS(status) if os.WIFEXITED(status) else -os.WTERMSIG(status))
`;
for (const [how, code] of [['ctrl-c', 130], ['close', 129]]) {
  for (const kind of Object.keys(KINDS)) {
    test(`${kind}: ${how === 'close' ? 'closing the terminal' : 'one Ctrl-C in a terminal'} cleans up`, { skip: KINDS[kind] || (!has('python3') && 'needs python3') }, async (t) => {
      const it = setUp(t, kind, { env: { HANG_AT: 'attack', CHILDREN: '1', IGNORE: '1' } });
      const { out } = await it.start('python3', ['-c', PTY, it.reached, how, process.execPath, ...it.args]).done;
      assert.match(out, new RegExp(`exit ${code}\\b`), out);
      assert.doesNotMatch(out, /without waiting/, 'one key press is not taken for two');
      it.nothingLeft(out);
      it.noReport();
    });
  }
}

// ---- the parts that need something to go wrong
const unit = (t, code) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'unit.mjs');
  fs.writeFileSync(file, `import { Cleanup } from ${JSON.stringify(path.join(scripts, 'cleanup.mjs'))};\n${code}`);
  const child = spawn(process.execPath, [file], { cwd: dir });
  let out = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { out += d; });
  return { dir, child, out: () => out, done: new Promise((resolve) => child.on('close', (status) => resolve({ status, out }))) };
};
const STUCK = `const c = new Cleanup(); c.watch();
  c.add({ what: 'database bmp_1_x_0', how: 'psql -c "DROP DATABASE bmp_1_x_0"', undo: () => new Promise(() => {}) });
  setInterval(() => {}, 1000); console.log('ready');`;
test('a third Ctrl-C gives up, and says exactly what is left', async (t) => {
  const it = unit(t, STUCK);
  await until('ready', 10, () => /ready/.test(it.out()));
  for (const answer of [/Stopping/, /without waiting/]) {
    it.child.kill('SIGINT');
    await until(String(answer), 10, () => answer.test(it.out()));
    await new Promise((r) => setTimeout(r, 700));
  }
  it.child.kill('SIGINT');
  const { status, out } = await it.done;
  assert.equal(status, 130, out);
  assert.match(out, /not finished/i);
  assert.match(out, /database bmp_1_x_0\n.*DROP DATABASE bmp_1_x_0/);
});
test('with the terminal gone, what is left is written to a file', async (t) => {
  const it = unit(t, STUCK.replace('new Promise(() => {})', "Promise.reject(new Error('not today'))"));
  await until('ready', 10, () => /ready/.test(it.out()));
  it.child.kill('SIGHUP');
  const { status } = await it.done;
  assert.equal(status, 129);
  assert.match(fs.readFileSync(path.join(it.dir, 'payment-cleanup.txt'), 'utf8'), /DROP DATABASE bmp_1_x_0/);
});

// ---- no password and no key in anything it says. Made up, and in two pieces so that scanners leave them alone.
const PASSWORD = 'hunter' + '2@pa%40ss', KEY = 'sk_live_' + 'notarealkey123';
const LEAKY = `could not reach postgres://me:${PASSWORD}@127.0.0.1:5432/shop with ${KEY}, "hunter2@pa@ss" is wrong, password=${PASSWORD}`;
const clean = (text) => {
  assert.doesNotMatch(text, /hunter2|pa%40ss|pa@ss|notarealkey/);
  assert.match(text, /hidden/);
};
const NOT_REMOVED = `const c = new Cleanup(); c.watch(); (await import(${JSON.stringify(path.join(scripts, 'gate.mjs'))})).keepSecret(${JSON.stringify(PASSWORD)});
  c.add({ what: 'database bmp_1_x_0', how: 'psql "postgres://me@127.0.0.1:5432/postgres" -c "DROP DATABASE bmp_1_x_0"', undo: () => Promise.reject(new Error(${JSON.stringify(LEAKY)})) });
  setInterval(() => {}, 1000); console.log('ready');`;
test('no password or key in the cleanup messages, or in payment-cleanup.txt', async (t) => {
  for (const signal of ['SIGINT', 'SIGHUP']) {
    const it = unit(t, NOT_REMOVED);
    await until('ready', 10, () => /ready/.test(it.out()));
    it.child.kill(signal);
    const { out } = await it.done;
    for (const text of signal === 'SIGHUP' ? [out, fs.readFileSync(path.join(it.dir, 'payment-cleanup.txt'), 'utf8')] : [out]) {
      clean(text);
      assert.ok(text.includes('psql "postgres://me@127.0.0.1:5432/postgres" -c "DROP DATABASE bmp_1_x_0"'), 'the command still works');
    }
  }
});
test('no password or key in a crash message', async (t) => {
  const { status, out } = await unit(t, `${NOT_REMOVED} setTimeout(() => { throw new Error(${JSON.stringify(LEAKY)}); });`).done;
  assert.equal(status, 5, out);
  clean(out);
});
test('no password or key when the app or a setup command prints its settings and fails', sqlite, async (t) => {
  const print = ['node', '-e', `console.error(${JSON.stringify(LEAKY.replace(', "hunter2@pa@ss" is wrong', ''))}); process.exit(1)`];
  for (const app of [{ setup: [['node', '-e', print[2]]] }, { start: print }]) {
    const it = setUp(t, 'sqlite', { app });
    const { status, out } = await it.start().done;
    assert.equal(status, 2, out);
    clean(out);
    clean(fs.readFileSync(path.join(it.dir, 'payment-report.md'), 'utf8'));
    clean(fs.readFileSync(path.join(it.dir, 'run.json'), 'utf8'));
  }
});
test('postgres: no password when the server refuses a removal and repeats the address', { skip: KINDS.postgres || (!new URL(server).password && 'needs an address with a password') }, async (t) => {
  for (const signal of ['SIGINT', 'SIGHUP']) {
    const it = setUp(t, 'postgres', { env: { HANG_AT: 'attack' }, shims: { psql: 'case "$*" in *DROP*) echo "ERROR: $*" >&2; exit 1;; esac' } });
    const run = it.start();
    await it.atPoint(run);
    run.child.kill(signal);
    const { out } = await run.done;
    const left = databases().filter((d) => out.includes(d) && LEFT.test(d));
    t.after(() => { for (const name of left) sql(server, `DROP DATABASE IF EXISTS ${name}`); });
    assert.ok(left.length >= 2, out);
    const { password } = new URL(server);
    for (const text of signal === 'SIGHUP' ? [out, fs.readFileSync(path.join(it.dir, 'payment-cleanup.txt'), 'utf8')] : [out]) {
      assert.ok(!text.includes(password) && !text.includes(decodeURIComponent(password)), 'the password is not shown');
      assert.match(text, /hidden/);
      assert.match(text, /DROP DATABASE bmp_/);
    }
  }
});
