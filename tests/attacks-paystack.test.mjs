import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enterEmptyNetwork } from '../skills/break-my-payments/scripts/isolation.mjs';
import { ALL_OK, LEAKY, attack, brief, demo } from './helpers/attack.mjs';

await enterEmptyNetwork(); // the attacks only run behind the block

test('leaky-shop on paystack: all eight bugs, each with the right amount', async () => {
  const run = await attack(demo('leaky-shop'), { provider: 'paystack' });
  assert.deepEqual(brief(run), LEAKY);
  assert.deepEqual(run.attacks.find((a) => a.id === 7).received, [{ amount: 5000, currency: 'ngn' }]);
});
test('safe-shop on paystack: nothing found and nothing skipped', async () => {
  const run = await attack(demo('safe-shop'), { provider: 'paystack' });
  assert.deepEqual(brief(run), ALL_OK, JSON.stringify(run.attacks, null, 1));
});
