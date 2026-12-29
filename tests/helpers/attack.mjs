// Shared by the attack tests. Every amount here was worked out by hand.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMap } from '../../skills/break-my-payments/scripts/map.mjs';
import { runAttacks } from '../../skills/break-my-payments/scripts/attacks.mjs';

export const root = fileURLToPath(new URL('../..', import.meta.url));
export const demo = (name) => path.join(root, `demo/maps/${name}.json`);
export const attack = (file, options = {}) => runAttacks(loadMap(file, options), { holdMs: 250 });
export const brief = (run) => Object.fromEntries(run.attacks.map((a) => [a.id,
  a.status === 'bug' ? a.money.map((m) => `${m.side} ${m.amount} ${m.currency}`).join(' + ') || 'bug, no money' : a.status]));

// One order costs 50.00 USD: a print at 30.00 and a frame at 20.00.
export const LEAKY = {
  1: 'overcharged 5000 usd', // charged 100.00 for one 50.00 order
  2: 'overcharged 5000 usd', // the same, through a retry
  3: 'lost 10000 usd',       // shipped 3 times, paid once: 2 x 50.00
  4: 'lost 5000 usd',        // 50.00 was refunded but the order still says paid
  5: 'lost 5000 usd',        // shipped a 50.00 order nobody paid for
  6: 'lost 2000 usd',        // the 20.00 frame was refunded twice
  7: 'lost 4900 usd + lost 5000 usd', // paid 1.00 for a 50.00 order, then paid in naira
  8: 'lost 1 usd + lost 1 usd', // three shares of 16.67 are 50.01, then a 19.99 mug is charged as 19.98
};
export const ALL_OK = Object.fromEntries(Object.keys(LEAKY).map((id) => [id, 'ok']));

// Runs a command that asks for --confirm: once for the plan, then again with the code it gives.
export async function confirmed(run, args) {
  const plan = await run(args);
  const code = plan.out.match(/--confirm (\w+)/)?.[1];
  return code ? run([...args, '--confirm', code]) : plan;
}
