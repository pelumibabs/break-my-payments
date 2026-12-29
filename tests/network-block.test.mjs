// The block that keeps the app away from the real providers, tried from the inside.
// On Linux this whole file starts itself again in an empty network, as the runner does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { childEnv } from '../skills/break-my-payments/scripts/gate.mjs';
import { enterEmptyNetwork, guardEnv, systemIsolation, whyNoBlock } from '../skills/break-my-payments/scripts/isolation.mjs';
import { CALL_PROVIDERS, runIn } from './helpers/network.mjs';

await enterEmptyNetwork();
const root = fileURLToPath(new URL('..', import.meta.url));
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'block test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const system = await systemIsolation();
// macOS and Linux both have a block, so not finding one there is a failure, not a reason to skip.
const skip = !['darwin', 'linux'].includes(process.platform) && 'there is no network block for this system';
const macOnly = process.platform !== 'darwin' && 'macOS only';

test('system block: this machine has one', { skip }, () => assert.ok(system, whyNoBlock()));
test('system block: a Node app cannot reach Stripe or Paystack', { skip }, () => {
  const out = runIn(system, process.execPath, ['--input-type=module', '-e', CALL_PROVIDERS]);
  assert.equal(out.stdout.trim(), 'blocked,blocked', out.stderr);
});
test('system block: a program that is not Node cannot reach Stripe or Paystack', { skip: skip || (spawnSync('curl', ['--version']).status !== 0 && 'no curl') }, () => {
  for (const url of ['https://api.stripe.com/', 'https://api.paystack.co/', 'https://192.0.2.1/']) {
    const out = runIn(system, 'curl', ['-sS', '-m', '5', '-o', os.devNull, url]);
    assert.ok([6, 7].includes(out.status), `curl exit ${out.status}: ${out.stderr}`); // could not resolve, or could not connect
  }
});
test('system block: child processes are blocked too', { skip }, () => {
  const out = runIn(system, 'sh', ['-c', `"${process.execPath}" --input-type=module -e "${CALL_PROVIDERS.replaceAll('"', '\\"')}"`]);
  assert.equal(out.stdout.trim(), 'blocked,blocked', out.stderr);
});

// ---- code the user did not write
test('confine: the app sees its own folder, not the rest of your files', { skip: macOnly }, async (t) => {
  const dir = tmp(t), other = tmp(t), work = tmp(t);
  fs.writeFileSync(path.join(other, 'private.txt'), 'private');
  fs.writeFileSync(path.join(dir, 'own.txt'), 'own');
  const box = await systemIsolation({ confine: dir, workdir: work });
  const sh = (script) => { const [cmd, ...args] = box.wrap(['sh', '-c', script]); return spawnSync(cmd, args, { cwd: dir, encoding: 'utf8', env: childEnv(process.env) }); };
  assert.equal(sh('cat own.txt && echo x > new.txt').status, 0);
  assert.equal(sh(`echo x > "${work}/new.txt"`).status, 0);
  for (const bad of [`cat "${other}/private.txt"`, `ls "${other}"`, `echo x > "${other}/new.txt"`, `ls "${os.homedir()}"`, `ls "${root}"`, `echo x > "${path.dirname(os.homedir())}/Shared/bmp-test.txt"`]) {
    assert.notEqual(sh(bad).status, 0, bad);
  }
  const [cmd, ...args] = box.wrap([process.execPath, '-e', 'console.log("node works")']);
  assert.match(spawnSync(cmd, args, { cwd: dir, encoding: 'utf8', env: childEnv(process.env, guardEnv(work)) }).stdout, /node works/);
});
test('system block: the app cannot write to the original database', { skip: macOnly }, async (t) => {
  const dir = tmp(t), source = path.join(dir, 'shop.json');
  fs.writeFileSync(source, '{}');
  const guarded = await systemIsolation({ protect: [source] });
  const out = runIn(guarded, 'sh', ['-c', `echo changed > "${source}"`]);
  assert.notEqual(out.status, 0);
  assert.equal(fs.readFileSync(source, 'utf8'), '{}');
});
