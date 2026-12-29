#!/usr/bin/env node
// Runs both demo shops many times and checks that every run gives the same answer.
// node demo/repeat.mjs [times] [at once]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const times = Number(process.argv[2] ?? 20), atOnce = Number(process.argv[3] ?? 4);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repeat-'));
const jobs = ['leaky-shop', 'safe-shop'].flatMap((shop) => ['stripe', 'paystack'].flatMap((provider) =>
  Array.from({ length: times }, (_, i) => ({ shop, provider, name: `${shop}-${provider}-${i}` }))));
const seen = {};

async function worker() {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const { shop, provider, name } = job;
    const save = path.join(dir, `${name}.json`);
    await new Promise((done) => spawn(process.execPath, [fileURLToPath(new URL('./run.mjs', import.meta.url)), shop,
      '--provider', provider, '--save', save, '--report', path.join(dir, `${name}.md`)], { stdio: 'ignore' }).on('exit', done));
    const run = fs.existsSync(save) ? JSON.parse(fs.readFileSync(save, 'utf8')) : null;
    const answer = run ? run.attacks.map((a) => `${a.id}:${a.status}${a.money.map((m) => ` ${m.side} ${m.amount} ${m.currency}`).join('')}`).join(', ') : 'no result';
    const all = seen[`${shop} on ${provider}`] ??= {};
    all[answer] = (all[answer] ?? 0) + 1;
  }
}
await Promise.all(Array.from({ length: atOnce }, worker));
fs.rmSync(dir, { recursive: true, force: true });
for (const [shop, answers] of Object.entries(seen)) {
  console.log(`\n${shop}: ${Object.keys(answers).length} different answer(s) in ${times} runs`);
  for (const [answer, n] of Object.entries(answers)) console.log(`  ${n} x  ${answer}`);
}
process.exitCode = Object.values(seen).every((answers) => Object.keys(answers).length === 1 && !('no result' in answers)) ? 0 : 1;
