// Says exactly what a run will do, and gives that plan a short code.
// run.mjs starts nothing until it is given the code of the plan it is about to carry out.
import { createHash } from 'node:crypto';
import { NAMES } from './attacks.mjs';

const hide = (text) => text.replace(/\b(sk|pk|rk|whsec)_\w+/g, '[key hidden]').replace(/(\w+:\/\/[^\s:/@]*):[^\s@]*@/g, '$1:[hidden]@');
const command = (list) => hide(list.join(' '));

export function makePlan(map, ids, isolation) {
  const { setup = [], order = [], pay, refundSetup = [], refund } = map.flow;
  const extra = map.rounding ?? {};
  const requests = [...setup, ...order, pay, ...refundSetup, refund?.path && refund, ...(extra.setup ?? []), ...(extra.order ?? []), extra.pay].filter(Boolean).map((r) => `${r.method} ${r.path}`);
  if (map.webhook) requests.push(`POST ${map.webhook.path} (webhooks)`);
  const lines = [
    `Plan for ${map.name}`,
    `  App folder:  ${map.dir}`,
    `  Database:    ${map.database.source ? `copies of ${hide(map.database.source)}. The original is only read` : 'a new empty one, made by the app'}`,
    ...(map.app.setup ?? []).map((c) => `  Runs once:   ${command(c)}`),
    `  Starts:      ${command(map.app.start)}   (a fresh one for each attack)`,
    `  Settings:    ${Object.keys(map.app.env ?? {}).join(', ') || 'none'}   (fake keys and local addresses, none of your own)`,
    `  Network:     only this machine. Everything else is blocked by: ${isolation.name}`,
    `  Files:       ${map.confine ? `only ${map.confine}, temporary copies and the programs it needs` : 'the app can read what you can read. It cannot write to the original database file'}`,
    `  Requests:    ${hide([...new Set(requests)].join('\n               '))}`,
    '  Attacks:',
    ...ids.map((id) => `    ${id}. ${NAMES[id]}`),
  ];
  // The code covers the map too, so it changes when any detail does. Line numbers are left
  // out: a fix moves them, and the rerun after a fix is still the same plan.
  const { code, ...rest } = map;
  return { text: lines.join('\n'), code: createHash('sha256').update(JSON.stringify([lines, rest])).digest('hex').slice(0, 8) };
}
