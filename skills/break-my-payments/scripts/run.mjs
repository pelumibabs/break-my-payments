#!/usr/bin/env node
// node run.mjs <map.json> [--confirm code] [--provider stripe|paystack] [--only 1,3] [--report file] [--save file] [--compare earlier-save]
// The first call only prints the plan and a code. Add --confirm <code> to carry that plan out.
// Exit codes: 0 nothing wrong, 1 bugs found, 2 nothing was tested, 3 refused by the safety gate, 4 waiting for --confirm,
// 5 the tool failed half-way, 129, 130 or 143 stopped half-way (closed terminal, Ctrl-C, SIGTERM). From 2 up there is no result.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { chosen, runAttacks, safetyGate } from './attacks.mjs';
import { CRASHED } from './cleanup.mjs';
import { Refusal, hideAll } from './gate.mjs';
import { enterEmptyNetwork } from './isolation.mjs';
import { loadMap } from './map.mjs';
import { makePlan } from './plan.mjs';
import { compareText, toMarkdown, toText } from './report.mjs';

// askFirst is only turned off by demo/run.mjs, which can start nothing but the two demo shops.
export async function main(args, { askFirst = true } = {}) {
  const { values, positionals: [file] } = parseArgs({ args, allowPositionals: true, options: {
    provider: { type: 'string' }, only: { type: 'string' }, report: { type: 'string', default: 'payment-report.md' }, save: { type: 'string' }, compare: { type: 'string' }, confirm: { type: 'string' },
  } });
  if (!file) { console.error('Usage: node run.mjs <map.json> [--confirm code] [--provider stripe|paystack] [--only 1,3] [--report file] [--save file] [--compare earlier-save]'); return 2; }
  let started = false;
  try {
    const map = loadMap(file, values);
    await enterEmptyNetwork(map); // Linux: this starts the command again, inside
    const before = values.compare && JSON.parse(fs.readFileSync(values.compare, 'utf8'));
    const only = values.only?.split(',').map(Number);
    const plan = makePlan(map, chosen(only), await safetyGate(map, os.tmpdir()));
    console.log(plan.text);
    if (askFirst && values.confirm !== plan.code) {
      if (values.confirm) console.log('\nThat code does not belong to this plan.');
      console.log(`\nNothing has run yet. Show this plan to the user. If they agree, run the same command again with --confirm ${plan.code}`);
      return 4;
    }
    console.log(`\nAttacking ${map.name} with fake money.`);
    started = true;
    const old = fs.existsSync(values.report) ? ` ${values.report} is from an earlier run.` : '';
    const run = await runAttacks(map, { only, say: (line) => console.log(line), note: `No report was written.${old}` });
    fs.writeFileSync(values.report, toMarkdown(run, before));
    if (values.save) fs.writeFileSync(values.save, JSON.stringify(run, null, 2));
    console.log(toText(run));
    if (before) console.log(compareText(before, run));
    console.log(`\nFull report: ${path.resolve(values.report)}`);
    if (run.attacks.every((a) => a.status === 'not tested')) return 2;
    return run.attacks.some((a) => a.status === 'bug') ? 1 : 0;
  } catch (err) {
    console.error(err instanceof Refusal ? err.message : `Stopped: ${hideAll(err.message)}`);
    return err instanceof Refusal ? 3 : started ? CRASHED : 2;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
