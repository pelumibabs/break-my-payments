#!/usr/bin/env node
// Draws the README picture from a real run: node demo/picture.mjs
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { format } from '../skills/break-my-payments/scripts/money.mjs';
import { headline, receivedInstead, totals } from '../skills/break-my-payments/scripts/report.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'picture-'));
spawnSync(process.execPath, [path.join(here, 'run.mjs'), 'leaky-shop', '--save', 'run.json'], { cwd: dir });
const run = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8'));
fs.rmSync(dir, { recursive: true, force: true });

const esc = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
const line = (y, text, { x = 32, fill = '#c9d1d9', size = 15, weight = 400, anchor = 'start' } = {}) =>
  `<text x="${x}" y="${y}" fill="${fill}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}">${esc(text)}</text>`;
const SHORT = { 1: 'Two clicks on Pay', 2: 'Lost reply, then a retry', 3: 'Same webhook three times', 4: 'Webhooks in the wrong order',
  5: 'Forged webhook', 6: 'Two refunds at once', 7: 'Browser changes the price', 8: 'Bad rounding' };
const [total, found] = headline(run).split(/(?<=run\.) /);
const out = [line(44, '$ node demo/run.mjs leaky-shop', { fill: '#8b949e' }), line(92, total, { size: 21, weight: 700, fill: '#ff7b72' }), line(120, found, { size: 16 })];
let y = 164;
for (const a of run.attacks) {
  const row = totals({ attacks: [a] }).usd;
  out.push(line(y, String(a.id), { fill: '#8b949e' }), line(y, SHORT[a.id], { x: 60 }), line(y, a.places.map((p, i) => (i ? p.line : `${p.file}:${p.line}`)).join(', '), { x: 330, fill: '#79c0ff' }),
    line(y, format(row.wrong, 'usd'), { x: 604, anchor: 'end', weight: 700 }), line(y, row.overcharged ? 'overcharged' : 'lost', { x: 624, fill: '#8b949e' }));
  y += 28;
}
const { overcharged, lost } = totals(run).usd;
out.push(`<line x1="32" x2="768" y1="${y - 10}" y2="${y - 10}" stroke="#30363d"/>`);
out.push(line(y + 18, 'Customers overcharged'), line(y + 18, format(overcharged, 'usd'), { x: 604, anchor: 'end', weight: 700 }));
out.push(line(y + 46, 'Business lost'), line(y + 46, format(lost, 'usd'), { x: 604, anchor: 'end', weight: 700 }));
out.push(line(y + 74, 'Received in another currency, not subtracted'), line(y + 74, receivedInstead(run), { x: 604, anchor: 'end', weight: 700 }));
const height = y + 104;
fs.writeFileSync(path.join(here, '../docs/leaky-shop.svg'), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 ${height}" width="800" height="${height}" role="img" aria-label="${esc(headline(run))}" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace">
<rect width="800" height="${height}" rx="10" fill="#0d1117"/>
${out.join('\n')}
</svg>
`);
