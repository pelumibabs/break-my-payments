#!/usr/bin/env node
// Prints the plan and attacks a demo shop: node demo/run.mjs leaky-shop   (or safe-shop, or add --provider paystack)
import { fileURLToPath } from 'node:url';
import { main } from '../skills/break-my-payments/scripts/run.mjs';

const [shop, ...options] = process.argv.slice(2);
if (!['leaky-shop', 'safe-shop'].includes(shop)) {
  console.error('Usage: node demo/run.mjs leaky-shop|safe-shop [--provider paystack]');
  process.exit(2);
}
process.exitCode = await main([fileURLToPath(new URL(`./maps/${shop}.json`, import.meta.url)), ...options], { askFirst: false });
