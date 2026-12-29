import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { format } from '../skills/break-my-payments/scripts/money.mjs';
import { headline, toMarkdown, toText, totals } from '../skills/break-my-payments/scripts/report.mjs';
import { root } from './helpers/attack.mjs';

const bug = (id, ...money) => ({ id, name: `attack ${id}`, status: 'bug', happened: 'It happened.', money });
const run = (...attacks) => ({ name: 'shop', provider: 'stripe', isolation: { name: 'macOS sandbox', level: 'system' }, attacks });
const usd = (side, amount) => ({ side, amount, currency: 'usd' });

test('amounts are written in the right unit', () => {
  assert.equal(format(41901, 'usd'), '419.01 USD');
  assert.equal(format(123456789, 'ngn'), '1,234,567.89 NGN');
  assert.equal(format(500, 'jpy'), '500 JPY');
  assert.equal(format(500, 'ugx'), '5.00 UGX');
  assert.equal(format(10000, 'xof', 'paystack'), '100.00 XOF');
});
test('currencies are kept apart and never added together', () => {
  const r = run(bug(1, usd('overcharged', 100)), bug(3, { side: 'lost', amount: 700, currency: 'ngn' }), bug(4, usd('lost', 50)));
  assert.deepEqual(totals(r), { usd: { overcharged: 100, lost: 50, wrong: 150 }, ngn: { overcharged: 0, lost: 700, wrong: 700 } });
  assert.equal(headline(r), 'Your checkout got 1.50 USD and 7.00 NGN wrong in this run. 3 bugs found.');
});
test('money that came in as the wrong currency is mentioned but never counted', () => {
  const r = run({ ...bug(7, usd('lost', 5000)), received: [{ amount: 5000, currency: 'ngn' }] });
  assert.deepEqual(Object.keys(totals(r)), ['usd']);
  assert.match(toMarkdown(r), /received 50\.00 NGN instead.*not counted/i);
  assert.match(toMarkdown(r), /\| Received in another currency \| 50\.00 NGN \|/);
  assert.match(toText(r), /BUG  50\.00 USD lost, but 50\.00 NGN received/);
  assert.match(toText(r), /Received in another currency: 50\.00 NGN/);
});
test('an attack that did not run is never called a pass', () => {
  const r = run({ id: 1, name: 'a', status: 'ok', happened: 'Fine.', money: [] }, { id: 6, name: 'b', status: 'not tested', reason: 'no refund route was found.', money: [] });
  assert.equal(headline(r), 'No money went wrong in the 1 attack that ran. 0 bugs found. 1 attack was not tested.');
  const text = toMarkdown(r);
  assert.match(text, /## Not tested\n+- \*\*6\. b\*\*: no refund route was found\./);
  assert.doesNotMatch(text.split('## Not tested')[0], /6\. b/);
});
test('an attack that ran only in part says so, even when nothing was wrong', () => {
  const r = run({ id: 8, name: 'a', status: 'ok', happened: 'Fine.', money: [], partial: 'The split was not tested: there is none.' });
  assert.equal(headline(r), 'No money went wrong in this run. 0 bugs found. All 1 attacks ran, but part of 1 attack was not tested.');
  assert.match(toText(r), /ok, in part\. The split was not tested: there is none\./);
  assert.match(toMarkdown(r), /The split was not tested: there is none\./);
});
test('when nothing ran, the headline says so', () => {
  assert.equal(headline(run({ id: 1, name: 'a', status: 'not tested', reason: 'x', money: [] })), 'Nothing was tested.');
});
test('a bug with no money is still a bug', () => {
  assert.equal(headline(run(bug(4))), 'No money was measured going wrong in this run, but 1 bug was found.');
});

async function demo(t, args, env = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'report-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const child = spawn(process.execPath, [path.join(root, 'demo/run.mjs'), ...args], { cwd, env: { ...process.env, ...env } });
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  const status = await new Promise((resolve) => child.on('close', resolve));
  const file = path.join(cwd, 'payment-report.md');
  return { status, stdout, stderr, files: fs.readdirSync(cwd), report: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null };
}
describe('the one command', { concurrency: 3 }, () => {
  // By hand: overcharged 50.00 + 50.00 = 100.00.
  // Lost 100.00 + 50.00 + 50.00 + 20.00 + 49.00 + 50.00 + 0.01 + 0.01 = 319.02. Together 419.02.
  test('leaky-shop gives the hand-worked total and exact lines', async (t) => {
    const { status, stdout, report } = await demo(t, ['leaky-shop']);
    assert.equal(status, 1, stdout);
    assert.match(stdout, /Your checkout got 419\.02 USD wrong in this run\. 8 bugs found\./);
    assert.match(report, /Customers overcharged \| 100\.00 USD/);
    assert.match(report, /Business lost \| 319\.02 USD/);
    const places = [...report.matchAll(/\*\*Where:\*\* `(\S+):(\d+)`\n\n```\n(.*)\n```/g)];
    assert.equal(places.length, 9);
    for (const [, file, line, text] of places) {
      assert.equal(fs.readFileSync(path.join(root, 'demo/leaky-shop', file), 'utf8').split('\n')[line - 1].trim(), text);
    }
    assert.equal(report.match(/\*\*Fix:\*\*/g).length, 9);
    assert.match(stdout, /Plan for leaky-shop/);
    assert.match(stdout, /50\.00 USD lost, but 50\.00 NGN received/);
  });
  test('safe-shop reports nothing wrong', async (t) => {
    const { status, stdout } = await demo(t, ['safe-shop']);
    assert.equal(status, 0, stdout);
    assert.match(stdout, /No money went wrong in this run\. 0 bugs found\. All 8 attacks ran\./);
  });
  test('a refusal exits with its own code and writes no report', async (t) => {
    const out = await demo(t, ['safe-shop'], { STRIPE_SECRET_KEY: ['sk', 'live', 'abcdefgh1234'].join('_') });
    assert.equal(out.status, 3);
    assert.match(out.stderr, /Refused: live payment keys found/);
    assert.doesNotMatch(out.stderr + out.stdout, /abcdefgh1234/);
    assert.deepEqual(out.files, []);
  });
});
