#!/usr/bin/env node
// Puts one regression test per bug into the app's own tests. The attack scripts are
// copied in beside them, so the tests keep working without this skill installed.
// node leave-tests.mjs <map.json> --bugs 1,3 --to <app>/tests/payments
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { NAMES } from './attacks.mjs';

const { values, positionals: [file] } = parseArgs({ allowPositionals: true, options: { bugs: { type: 'string' }, to: { type: 'string' } } });
const bugs = (values.bugs ?? '').split(',').map(Number).filter((id) => NAMES[id]);
if (!file || !bugs.length || !values.to) {
  console.error('Usage: node leave-tests.mjs <map.json> --bugs 1,3 --to <app>/tests/payments');
  process.exit(2);
}
const here = path.dirname(fileURLToPath(import.meta.url));
const to = path.resolve(values.to), runner = path.join(to, 'runner');
if (fs.existsSync(path.join(to, 'payments.test.mjs'))) {
  console.error(`${to} already has payment tests. Move them or choose another folder.`);
  process.exit(2);
}
fs.mkdirSync(runner, { recursive: true });
for (const name of ['app', 'attacks', 'cleanup', 'database', 'fake-provider', 'gate', 'isolation', 'map', 'money', 'relay']) fs.copyFileSync(path.join(here, `${name}.mjs`), path.join(runner, `${name}.mjs`));
fs.copyFileSync(path.join(here, 'guard.cjs'), path.join(runner, 'guard.cjs'));

const map = JSON.parse(fs.readFileSync(file, 'utf8'));
map.dir = path.relative(to, path.resolve(path.dirname(file), map.dir ?? '.')) || '.';
fs.writeFileSync(path.join(to, 'payment-map.json'), `${JSON.stringify(map, null, 2)}\n`);
fs.writeFileSync(path.join(to, 'payments.test.mjs'), `// One test for each payment bug that was found and fixed. Fake money, this machine only.
// Run with: node --test ${path.basename(to)}/payments.test.mjs   (Node 20 or newer, nothing to install)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { runAttacks } from './runner/attacks.mjs';
import { enterEmptyNetwork } from './runner/isolation.mjs';
import { loadMap } from './runner/map.mjs';

const map = loadMap(fileURLToPath(new URL('./payment-map.json', import.meta.url)));
await enterEmptyNetwork(map);
async function holds(id) {
  const { attacks: [result] } = await runAttacks(map, { only: [id] });
  assert.equal(result.status, 'ok', result.happened ?? result.reason);
}
${bugs.map((id) => `\ntest('${NAMES[id].replaceAll("'", "\\'")}', () => holds(${id}));`).join('')}
`);
console.log(`Left ${bugs.length} regression test${bugs.length === 1 ? '' : 's'} in ${to}`);
