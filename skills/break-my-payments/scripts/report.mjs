// Turns a run into one number, a short summary and payment-report.md.
import { format } from './money.mjs';

const FIXES = {
  1: 'Allow one payment per order at a time, and send the provider a key made from the order, not from the click: an `Idempotency-Key` for Stripe, a fixed `reference` for Paystack.',
  2: 'Retry with the same key as the first attempt. With Paystack, check the reference with Verify Transaction before charging again.',
  3: 'Save the id of each webhook you handle, in the same transaction as the delivery, and do nothing when it comes again.',
  4: 'Record what each webhook says and work out the order\'s state from all of it. A refunded order must stay refunded.',
  5: 'Check the signature on the raw request body before reading it, and answer 401 or 400 if it is missing or wrong.',
  6: 'Reserve the refund in the database before calling the provider, and send a key made from the thing being refunded.',
  7: 'Read the price and currency from your own database. Ignore any the browser sends.',
  8: 'Split in whole smallest units: round every part down, then hand out what is left one unit at a time.',
  '8b': 'Keep prices in whole smallest units, or use a decimal type. If you must convert, round to the nearest unit. Never cut the decimals off.',
};
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const by = (run, status) => run.attacks.filter((a) => a.status === status);

// One entry per currency. Nothing here ever adds two currencies together.
export function totals(run) {
  const out = {};
  for (const { side, amount, currency } of run.attacks.flatMap((a) => a.money)) {
    const row = out[currency] ??= { overcharged: 0, lost: 0, wrong: 0 };
    row[side] += amount;
    row.wrong += amount;
  }
  return out;
}
// Money that did come in, but in a currency the shop did not ask for. Shown, never subtracted.
export function receivedInstead(run) {
  const out = {};
  for (const { amount, currency } of run.attacks.flatMap((a) => a.received ?? [])) out[currency] = (out[currency] ?? 0) + amount;
  return Object.entries(out).map(([currency, amount]) => format(amount, currency, run.provider)).join(' and ');
}
const list = (run, key) => Object.entries(totals(run)).filter(([, row]) => row[key]).map(([currency, row]) => format(row[key], currency, run.provider)).join(' and ');

export function headline(run) {
  const bugs = by(run, 'bug').length, skipped = by(run, 'not tested').length, ran = run.attacks.length - skipped;
  if (!ran) return 'Nothing was tested.';
  const wrong = list(run, 'wrong'), parts = run.attacks.filter((a) => a.partial).length;
  const tail = skipped ? ` ${count(skipped, 'attack')} ${skipped === 1 ? 'was' : 'were'} not tested.` : parts ? ` Part of ${count(parts, 'attack')} was not tested.` : '';
  if (wrong) return `Your checkout got ${wrong} wrong in this run. ${count(bugs, 'bug')} found.${tail}`;
  if (bugs) return `No money was measured going wrong in this run, but ${count(bugs, 'bug')} ${bugs === 1 ? 'was' : 'were'} found.${tail}`;
  return skipped ? `No money went wrong in the ${count(ran, 'attack')} that ran. 0 bugs found.${tail}`
    : `No money went wrong in this run. 0 bugs found. All ${ran} attacks ran${parts ? `, but part of ${count(parts, 'attack')} was not tested` : ''}.`;
}

const cost = (attack, run) => attack.money.map((m) => `${format(m.amount, m.currency, run.provider)} ${m.side === 'overcharged' ? 'overcharged' : 'lost'}`).join(', ').concat(attack.received?.length ? `, but ${receivedInstead({ attacks: [attack], provider: run.provider })} received` : '') || 'no money measured';

export function toText(run) {
  const lines = [''];
  for (const a of run.attacks) {
    const result = a.status === 'bug' ? `BUG  ${cost(a, run)}` : a.status === 'ok' ? (a.partial ? `ok, in part. ${a.partial}` : 'ok') : `not tested: ${a.reason}`;
    const spots = a.status === 'bug' ? (a.places ?? []).filter((p) => p.line).map((p) => `${p.file}:${p.line}`).join(', ') : '';
    const place = spots && `   ${spots}`;
    lines.push(`  ${a.id}  ${a.name}\n     ${result}${place}`);
  }
  lines.push('', headline(run));
  if (Object.keys(totals(run)).length) lines.push(`  Customers overcharged: ${list(run, 'overcharged') || 'nothing'}`, `  Business lost:         ${list(run, 'lost') || 'nothing'}`);
  if (receivedInstead(run)) lines.push(`  Received in another currency: ${receivedInstead(run)} (not converted or subtracted)`);
  return lines.join('\n');
}

// ---- before and after a fix
const wrongLine = (run, base) => {
  const rows = totals(run), bugs = by(run, 'bug').length;
  const currencies = Object.keys(rows).length ? Object.keys(rows) : [base.price.currency];
  return `${currencies.map((c) => format(rows[c]?.wrong ?? 0, c, run.provider)).join(' and ')} wrong, ${count(bugs, 'bug')}.`;
};
const amounts = (attack, run) => Object.entries(totals({ attacks: [attack] })).map(([c, row]) => format(row.wrong, c, run.provider)).join(' and ') || 'no money measured';

function changes(before, after) {
  return [...new Set([...before.attacks, ...after.attacks].map((a) => a.id))].sort().map((id) => {
    const was = before.attacks.find((a) => a.id === id), now = after.attacks.find((a) => a.id === id);
    const hadBug = was?.status === 'bug';
    const from = hadBug ? amounts(was, before) : was?.status === 'ok' ? 'nothing wrong' : 'not tested';
    let to;
    if (!now) to = hadBug ? 'not proven: it was not run again' : 'not run again';
    else if (now.status === 'not tested') to = hadBug ? `not proven: ${now.reason}` : `not tested: ${now.reason}`;
    else if (now.status === 'bug') to = `${hadBug ? 'still' : 'NEW'} ${amounts(now, after)}`;
    else to = hadBug ? 'fixed' : 'nothing wrong';
    return { id, name: (now ?? was).name, from, to };
  });
}
export function compareText(before, after) {
  return ['', `Before the fix: ${wrongLine(before, before)}`, `After the fix:  ${wrongLine(after, before)}`,
    ...changes(before, after).map((c) => `  ${c.id}  ${c.from}  ->  ${c.to}`)].join('\n');
}
const compareMarkdown = (before, after) => ['## Before and after', `Before the fix: ${wrongLine(before, before)} After the fix: ${wrongLine(after, before)}`,
  ['| # | Attack | Before | After |', '|--:|---|---|---|', ...changes(before, after).map((c) => `| ${c.id} | ${c.name} | ${c.from} | ${c.to} |`)].join('\n')];

export function toMarkdown(run, before) {
  const out = [`# Payment report: ${run.name}`, `**${headline(run)}**`];
  if (Object.keys(totals(run)).length) {
    out.push(['| | Amount |', '|---|---|', `| Customers overcharged | ${list(run, 'overcharged') || 'nothing'} |`, `| Business lost | ${list(run, 'lost') || 'nothing'} |`,
      ...(receivedInstead(run) ? [`| Received in another currency | ${receivedInstead(run)} |`] : [])].join('\n'));
  }
  if (before) out.push(...compareMarkdown(before, run));
  out.push('This was measured with fake money in one run on this machine. It is not an estimate of what happens in production.');
  if (run.originalChanged) out.push('**Warning: your own database file changed while this ran.** The app was given a copy, so check whether something else was using it.');

  const bugs = by(run, 'bug');
  if (bugs.length) out.push('## Bugs');
  for (const a of bugs) {
    out.push(`### ${a.id}. ${a.name}: ${cost(a, run)}`, `**What happened:** ${a.happened}`);
    for (const m of a.received ?? []) out.push(`The business received ${format(m.amount, m.currency, run.provider)} instead. That is another currency, so it is not counted in the totals above.`);
    if (a.partial) out.push(a.partial);
    for (const p of a.places ?? [{ key: a.id }]) {
      out.push(p.line ? `**Where:** \`${p.file}:${p.line}\`\n\n\`\`\`\n${p.text}\n\`\`\`` : '**Where:** not pinned to a line yet.');
      out.push(`**Fix:** ${p.fix ?? FIXES[p.key]}`);
    }
  }
  const fine = by(run, 'ok'), skipped = by(run, 'not tested');
  if (fine.length) out.push('## Held up', fine.map((a) => `- **${a.id}. ${a.name}**: ${a.happened}${a.partial ? ` ${a.partial}` : ''}`).join('\n'));
  if (skipped.length) out.push('## Not tested', skipped.map((a) => `- **${a.id}. ${a.name}**: ${a.reason}`).join('\n'));
  out.push('## How this was run', [
    `- Provider: a fake ${run.provider === 'stripe' ? 'Stripe' : 'Paystack'} on this machine, with fake keys.`,
    `- Outgoing calls blocked by: ${run.isolation?.name ?? 'nothing, so nothing was run'}.${run.confined ? ' It could not open your files outside its own folder.' : ''}`,
    '- Every attack started from its own fresh copy of the database, so no loss is counted twice.',
    '- For attacks 1 and 6 the fake provider answers slowly, so that both requests are always in progress together.',
  ].join('\n'));
  return `${out.join('\n\n')}\n`;
}
