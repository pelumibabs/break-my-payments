// Keeps a list of everything one run makes, and takes it all away again: when the run ends,
// when it is asked to stop (Ctrl-C, SIGTERM, a closed terminal) and when it crashes.
// It only touches what is on the list. What it cannot remove, it names.
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hide, hideAll } from './gate.mjs';

export const SIGNALS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };
export const CRASHED = 5;
const GRACE_MS = 3000, FORCED_MS = 3000, UNDO_MS = 20_000;
const AGAIN_MS = 500; // a terminal and a program around this one can both pass on the same key press
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const never = () => new Promise(() => {});
const inTime = (promise, ms) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('it did not answer in time')), ms); })]).finally(() => clearTimeout(timer));
};

// Every process on the machine. `text` is its environment, which is how a process that has cut
// itself loose from the app is still recognised. It is searched for this run's mark and never shown.
function processes() {
  if (process.platform === 'linux') {
    return fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name)).flatMap((name) => {
      try {
        const stat = fs.readFileSync(`/proc/${name}/stat`, 'utf8');
        const field = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        let text = '';
        try { text = fs.readFileSync(`/proc/${name}/environ`, 'latin1'); } catch { /* someone else's */ }
        return /[ZX]/.test(field[0]) ? [] : [{ pid: Number(name), ppid: Number(field[1]), group: Number(field[2]), started: field[19], text }];
      } catch { return []; }
    });
  }
  const { stdout } = spawnSync('/bin/ps', ['-axEww', '-o', 'pid=,ppid=,pgid=,stat=,lstart=,command='], { encoding: 'latin1', maxBuffer: 1 << 28, env: { LC_ALL: 'C' } });
  return (stdout ?? '').split('\n').flatMap((line) => {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s(.*)$/);
    return m && !m[4].startsWith('Z') ? [{ pid: Number(m[1]), ppid: Number(m[2]), group: Number(m[3]), started: m[5], text: m[6] }] : [];
  });
}

const active = new Set();
export class Cleanup {
  constructor() {
    this.mark = `BMP_RUN=${randomUUID()}`;
    this.env = { BMP_RUN: this.mark.slice(8) };
    this.apps = new Set();   // processes started for the app. Each leads its own group
    this.tools = new Set();  // psql, pg_dump and sqlite3 at work for this tool
    this.seen = new Map();   // pid -> when it started, so that a number used again is not mistaken
    this.things = [];        // everything else, in the order it is taken away
    this.stopping = false;
    this.hurry = false;
  }

  // ---- making things
  // Once a stop has begun nothing new may start, so whoever asks here waits until the end.
  async checkpoint() { if (this.stopping) await never(); }

  startApp(command, args, options) {
    const child = spawn(command, args, { ...options, env: { ...options.env, ...this.env }, detached: true });
    if (child.pid) this.apps.add(child);
    return child;
  }
  // Runs one of this tool's own commands to the end.
  async tool(command, args, { input, env } = {}) {
    await this.checkpoint();
    const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.tools.add(child);
    const out = [], err = [];
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    const result = await new Promise((resolve) => child.on('error', (error) => resolve({ error })).on('close', (status) => resolve({ status })));
    this.tools.delete(child);
    return { ...result, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString() };
  }
  // { what, how, undo }: what and how are for the person, if undo fails. Taken away in this order.
  add(thing, first = false) {
    this.things[first ? 'unshift' : 'push'](thing);
    return () => { this.things = this.things.filter((t) => t !== thing); };
  }
  addFirst(thing) { return this.add(thing, true); }

  // ---- taking them away
  // The app and everything it started: its group, their children, and whatever carries this run's mark.
  running() {
    const all = processes(), roots = new Set([...this.apps].filter((c) => c.exitCode === null && c.signalCode === null).map((c) => c.pid));
    // A group outlives its leader. But if there is a leader with that number that is not our child, the number was used again.
    const groups = new Set([...this.apps].map((c) => c.pid).filter((pid) => roots.has(pid) || !all.some((p) => p.pid === pid)));
    const ours = new Set(all.filter((p) => roots.has(p.pid) || groups.has(p.group) || p.text.includes(this.mark) || this.seen.get(p.pid) === p.started).map((p) => p.pid));
    for (let size = -1; size !== ours.size;) { size = ours.size; for (const p of all) if (ours.has(p.ppid)) ours.add(p.pid); }
    ours.delete(process.pid);
    const found = all.filter((p) => ours.has(p.pid));
    for (const p of found) this.seen.set(p.pid, p.started);
    return found.map((p) => p.pid);
  }
  signal(pids, name) { for (const pid of pids) try { process.kill(pid, name); } catch { /* gone, or not allowed: then it is still there next time */ } }

  // Asks first, and forces whatever is still there after a few seconds.
  async stopApps() {
    if (!this.apps.size) return;
    const asked = new Set(), start = Date.now();
    let forcedAt = 0;
    for (;;) {
      const pids = this.running();
      if (!pids.length) { this.apps.clear(); this.seen.clear(); return; }
      if (forcedAt || this.hurry || Date.now() - start > GRACE_MS) {
        forcedAt ||= Date.now();
        this.signal(pids, 'SIGKILL');
        if (Date.now() - forcedAt > FORCED_MS) return; // still on the list, so it will be named
      } else {
        this.signal(pids.filter((pid) => !asked.has(pid)), 'SIGTERM');
        for (const pid of pids) asked.add(pid);
      }
      await pause(Math.min(20 + (Date.now() - start) / 10, 150));
    }
  }
  // SIGINT makes psql cancel what the server is doing for it, so a copy is not finished behind our back.
  async stopTools() {
    const start = Date.now();
    for (const child of this.tools) child.kill('SIGINT');
    while (this.tools.size && Date.now() - start < GRACE_MS + FORCED_MS) {
      if (this.hurry || Date.now() - start > GRACE_MS) for (const child of this.tools) child.kill('SIGKILL');
      await pause(20);
    }
  }
  clean() {
    return this.cleaning ??= (async () => {
      await Promise.all([this.stopApps(), this.stopTools()]);
      for (const thing of [...this.things]) {
        try {
          await inTime(thing.undo(), UNDO_MS);
          this.things = this.things.filter((t) => t !== thing);
        } catch (err) { thing.why = err.message; }
      }
    })();
  }
  left() {
    const pids = this.apps.size ? this.running() : [];
    return [...(pids.length ? [{ what: `processes the app started: ${pids.join(', ')}`, how: `kill -9 ${pids.join(' ')}` }] : []), ...this.things]
      .map(({ what, how, why }) => `  ${hide(what)}${why ? ` (${hideAll(why)})` : ''}\n    To remove it: ${hide(how)}`);
  }

  // The normal end. Returns what could not be removed.
  async finish() {
    await pause(1); // a signal that came during a blocking command is only seen now
    await this.clean();
    await this.checkpoint();
    this.unwatch();
    return this.left();
  }

  // ---- being asked to stop
  watch(note = '') {
    this.note = note;
    if (!active.size) { for (const name of Object.keys(SIGNALS)) process.on(name, onSignal); process.on('uncaughtException', onCrash); }
    active.add(this);
  }
  unwatch() {
    active.delete(this);
    if (!active.size) { for (const name of Object.keys(SIGNALS)) process.off(name, onSignal); process.off('uncaughtException', onCrash); }
  }
}

const say = (text) => { try { console.error(text); } catch { /* the terminal is gone */ } };
let stop = null;
const onSignal = (name) => end(name, SIGNALS[name], `\nStopping (${name}). Cleaning up what this run started.`);
const onCrash = (err) => { if (!stop) end('crash', CRASHED, `\nThe tool itself failed: ${hideAll(err?.stack ?? err)}\nCleaning up what this run started.`); };

async function end(name, code, message) {
  const runs = [...active];
  if (stop) {
    // A terminal that closes can say so more than once. Only a person asking again counts.
    if (name === 'SIGHUP' || Date.now() - stop.at < AGAIN_MS) return;
    stop.at = Date.now();
    if (++stop.times === 2) {
      for (const run of runs) run.hurry = true;
      return say('Still cleaning up, now without waiting for the app. Once more gives up and leaves the rest.');
    }
    for (const run of runs) { run.signal(run.apps.size ? run.running() : [], 'SIGKILL'); for (const child of run.tools) child.kill('SIGKILL'); }
    return leave(runs, stop.code, 'The cleanup was not finished.');
  }
  stop = { at: Date.now(), times: 1, code, name };
  for (const run of runs) run.stopping = true;
  for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {}); // a closed terminal
  say(message);
  await Promise.all(runs.map((run) => run.clean()));
  leave(runs, code, 'Some of it could not be removed.');
}
function leave(runs, code, trouble) {
  const left = runs.flatMap((run) => run.left());
  const text = ['Stopped before the end, so this is not a result.', ...runs.map((run) => run.note).filter(Boolean),
    left.length ? `${trouble} Still there:\n${left.join('\n')}` : 'Cleaned up: nothing of this run is left.'].join('\n');
  say(text);
  // Nobody can read a closed terminal.
  if (left.length && stop.name === 'SIGHUP') try { fs.writeFileSync(path.resolve('payment-cleanup.txt'), `${text}\n`); } catch { /* nowhere to say it */ }
  process.exit(code);
}
