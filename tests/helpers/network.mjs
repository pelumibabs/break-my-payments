// Shared by the tests that try to get out.
import { spawnSync } from 'node:child_process';
import { childEnv } from '../../skills/break-my-payments/scripts/gate.mjs';

export const CALL_PROVIDERS = `
  const results = [];
  for (const url of ['https://api.stripe.com/', 'https://api.paystack.co/']) {
    try { await fetch(url, { signal: AbortSignal.timeout(4000) }); results.push('REACHED'); }
    catch (err) { results.push(err.name === 'TimeoutError' ? 'timeout' : 'blocked'); }
  }
  console.log(results.join());`;
export function runIn(isolation, command, args) {
  const [cmd, ...rest] = isolation.wrap([command, ...args]);
  return spawnSync(cmd, rest, { encoding: 'utf8', timeout: 15000, env: childEnv(process.env, isolation.env ?? {}) });
}
