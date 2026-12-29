#!/usr/bin/env node
// node run.mjs <map.json> [--provider stripe|paystack] [--only 1,3] [--report file] [--save file] [--compare earlier-save]
// Exit codes: 0 nothing wrong, 1 bugs found, 2 nothing was tested, 3 refused by the safety gate.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { runAttacks } from './attacks.mjs';
import { Refusal } from './gate.mjs';
import { enterEmptyNetwork } from './isolation.mjs';
import { loadMap } from './map.mjs';
import { compareText, toMarkdown, toText } from './report.mjs';

export async function main(args) {
  const { values, positionals: [file] } = parseArgs({ args, allowPositionals: true, options: {
    provider: { type: 'string' }, only: { type: 'string' }, report: { type: 'string', default: 'payment-report.md' }, save: { type: 'string' }, compare: { type: 'string' },
  } });
  if (!file) { console.error('Usage: node run.mjs <map.json> [--provider stripe|paystack] [--only 1,3] [--report file] [--save file] [--compare earlier-save]'); return 2; }
  enterEmptyNetwork();
  try {
    const map = loadMap(file, values);
    const before = values.compare && JSON.parse(fs.readFileSync(values.compare, 'utf8'));
    console.log(`Attacking ${map.name} with fake money.`);
    const run = await runAttacks(map, { only: values.only?.split(',').map(Number), say: (line) => console.log(line) });
    fs.writeFileSync(values.report, toMarkdown(run, before));
    if (values.save) fs.writeFileSync(values.save, JSON.stringify(run, null, 2));
    console.log(toText(run));
    if (before) console.log(compareText(before, run));
    console.log(`\nFull report: ${path.resolve(values.report)}`);
    if (run.attacks.every((a) => a.status === 'not tested')) return 2;
    return run.attacks.some((a) => a.status === 'bug') ? 1 : 0;
  } catch (err) {
    console.error(err instanceof Refusal ? err.message : `Stopped: ${err.message}`);
    return err instanceof Refusal ? 3 : 2;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
