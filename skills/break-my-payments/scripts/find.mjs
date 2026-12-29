#!/usr/bin/env node
// Lists the lines in an app that look like payment code: node find.mjs <app folder>
// It points at places to read. It does not decide what the code does.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KINDS = {
  charge: ['Charges and checkouts', /payment_?intents?\b|checkout\.?_?sessions?\b|charges?\.create|\/v1\/(charges|payment_intents|checkout)|charge_authorization|transaction\/initialize|initialize_?transaction|new Stripe\(|stripe\.api_key/i],
  webhook: ['Webhooks', /webhook|payment_intent\.succeeded|checkout\.session\.completed|charge\.success|charge\.refunded|refund\.processed/i],
  signature: ['Signature checks', /stripe-signature|paystack-signature|construct_?event|createHmac|hmac\.new|hash_hmac|OpenSSL::HMAC/i],
  refund: ['Refunds', /refunds?\.create|\/v1\/refunds|['"`/]refunds?\b|def \w*refund|function \w*refund|refund\w*\s*\(/i],
  split: ['Splits and percentages', /payouts?\b|\bsplit_?(amount|payment|code|total|bill)|commission|platform_?fee|application_fee|transfer_data|subaccount|total\s*\/\s*\w/i],
  setting: ['Settings to point at the fake provider and the database copy', /(STRIPE|PAYSTACK|PAYMENT)_\w+|DATABASE\w*|DB_(FILE|PATH|URL|HOST|NAME)|api\.stripe\.com|api\.paystack\.co|api_base|sqlite3?\.connect/],
};
const CODE = /\.(m?[jt]sx?|cjs|py|rb|php|go|java|kt|cs|rs|ex|exs|scala|vue|svelte)$/;
const SKIP = new Set(['node_modules', '.git', 'vendor', 'venv', '.venv', 'dist', 'build', '.next', '__pycache__', 'coverage', 'target', 'migrations']);
const hideKeys = (text) => text.replace(/\b((?:sk|rk|pk)_(?:test|live)|whsec)_\w+/g, '$1_(hidden)');

function* codeFiles(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (!SKIP.has(entry.name)) yield* codeFiles(full); }
    else if (CODE.test(entry.name) && fs.statSync(full).size < 1_000_000) yield full;
  }
}

export function findPaymentCode(dir) {
  const found = {};
  for (const file of codeFiles(dir)) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      const code = line.trim();
      if (/^(\/\/|#|\*|\/\*)/.test(code)) return;
      for (const [kind, [, pattern]] of Object.entries(KINDS)) {
        if (pattern.test(code)) (found[kind] ??= []).push({ file: path.relative(dir, file), line: i + 1, text: hideKeys(code).slice(0, 140) });
      }
    });
  }
  return found;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] ?? '.';
  const found = findPaymentCode(dir);
  for (const [kind, [title]] of Object.entries(KINDS)) {
    console.log(`\n${title}`);
    for (const hit of (found[kind] ?? []).slice(0, 25)) console.log(`  ${hit.file}:${hit.line}  ${hit.text}`);
    if (!found[kind]) console.log('  none found');
    else if (found[kind].length > 25) console.log(`  and ${found[kind].length - 25} more`);
  }
}
