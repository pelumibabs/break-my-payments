// The eight attacks. Each one starts from its own copy of the database, its own app
// process and an empty fake provider, so one bug's money is never counted under another.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkDatabaseHandover, checkKeys, checkTarget } from './gate.mjs';
import { Cleanup } from './cleanup.mjs';
import { requireBlock, systemIsolation } from './isolation.mjs';
import { openDatabase, MissingTool } from './database.mjs';
import { startProvider } from './fake-provider.mjs';
import { Customer, NotTested, runSetup, startApp } from './app.mjs';
import { format, sum } from './money.mjs';

export const NAMES = {
  1: 'Two clicks on Pay at the same moment',
  2: 'The reply to a charge is lost, so the app or the customer tries again',
  3: 'The same webhook arrives three times, twice at once',
  4: 'Webhooks arrive in the wrong order',
  5: 'A webhook with a bad or missing signature',
  6: 'Two refunds at the same moment',
  7: 'The browser sends a lower price or another currency',
  8: 'A split or a price that does not round cleanly',
};
const EVENTS = { stripe: { paid: ['payment_intent.succeeded'], refunded: ['charge.refunded'] }, paystack: { paid: ['charge.success'], refunded: ['refund.processed'] } };
const SETTLE_MS = 200;

const bug = (happened, money = [], more = {}) => ({ status: 'bug', happened, money, ...more });
const ok = (happened) => ({ status: 'ok', happened, money: [] });
const skip = (reason) => { throw new NotTested(reason); };

export const chosen = (only) => Object.keys(NAMES).map(Number).filter((id) => !only || only.includes(id));

// Every check that can refuse the whole run. Starts nothing belonging to the app.
export async function safetyGate(map, workdir) {
  checkTarget((map.app.url ?? 'http://localhost').replace('{{port}}', '80'));
  checkKeys({ env: process.env, dir: map.dir });
  checkDatabaseHandover(map);
  const protect = map.database.type !== 'postgres' && map.database.source ? [map.database.source] : [];
  return requireBlock(await systemIsolation({ protect, confine: map.confine, workdir }), map);
}

export async function runAttacks(map, { holdMs = 750, only, say = () => {}, note } = {}) {
  const cleanup = new Cleanup();
  let result, failure;
  cleanup.watch(note);
  try { result = await attackAll(map, { holdMs, only, say, cleanup }); } catch (err) { failure = err; }
  // If the run is being stopped, this never comes back: the cleanup ends the program itself.
  const left = await cleanup.finish();
  if (left.length) console.error(`This run is over, but some of what it made could not be removed:\n${left.join('\n')}`);
  if (failure) throw failure;
  return result;
}

async function attackAll(map, { holdMs, only, say, cleanup }) {
  const ids = chosen(only);
  // The lines a fix would change, one for each thing that went wrong.
  const places = ({ id, keys = [String(id)] }) => keys.map((key) => ({ key, ...map.code[key] }));
  const finish = (attacks, more = {}) => ({ name: map.name, provider: map.provider, price: map.price, dir: map.dir, attacks: attacks.map((a) => ({ name: NAMES[a.id], places: places(a), ...a })), ...more });
  const none = (reason, more) => finish(ids.map((id) => ({ id, status: 'not tested', reason, money: [] })), more);

  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'break-my-payments-'));
  cleanup.add({ what: `folder ${workdir}`, how: `rm -rf '${workdir.replaceAll("'", "'\\''")}'`, undo: () => fs.promises.rm(workdir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) });
  let databases;
  const isolation = await safetyGate(map, workdir);
  const about = { isolation: { name: isolation.name }, confined: Boolean(map.confine) };
  say(`Safety gate passed. Outgoing calls are blocked by: ${isolation.name}.`);
  try {
    databases = await openDatabase(map.database, workdir, cleanup);
    await runSetup(map, isolation, databases.base.location, workdir, cleanup);
  } catch (err) {
    if (err instanceof MissingTool || err instanceof NotTested) return none(err.message, about);
    throw err;
  }
  const lab = new Lab({ map, isolation, databases, workdir, holdMs, cleanup });
  try {
    await lab.ordinaryPurchase();
  } catch (err) {
    if (err instanceof NotTested) return none(err.message, about);
    throw err;
  }
  say('An ordinary purchase works. Starting the attacks.');

  const attacks = [];
  for (const id of ids) {
    let result;
    try {
      if (map.notFound?.[id] && id !== 8) skip(map.notFound[id]);
      result = await ATTACKS[id](lab);
    } catch (err) {
      if (!(err instanceof NotTested)) throw err;
      result = { status: 'not tested', reason: err.message, money: [] };
    }
    await cleanup.checkpoint();
    attacks.push({ id, ...result });
    say(`${id}. ${NAMES[id]}: ${result.status}`);
  }
  return finish(attacks, { ...about, originalChanged: await databases.originalChanged() });
}

// Sets up a clean app, provider and database for each attack.
class Lab {
  constructor(parts) {
    Object.assign(this, parts);
    this.price = this.map.price;
    this.show = (amount, currency = this.price.currency) => format(amount, currency, this.map.provider);
  }

  async clean(attack) {
    await this.cleanup.checkpoint();
    const provider = await startProvider({ holdMs: this.holdMs });
    const closed = this.cleanup.addFirst({ what: `the fake provider on ${provider.url}`, how: 'it ends with this program', undo: () => provider.close() });
    let app;
    try {
      const database = await this.databases.fresh();
      app = await startApp({ map: this.map, isolation: this.isolation, provider, database, workdir: this.workdir, cleanup: this.cleanup });
      return await attack(new Shop(this, app, provider, database));
    } finally {
      await app?.stop();
      await provider.close();
      closed();
    }
  }

  // Buys once, normally. If this does not come out right, nothing after it can be trusted.
  ordinaryPurchase() {
    return this.clean(async (shop) => {
      const { map, price } = this;
      const { provider } = shop;
      try {
        await shop.buy();
      } catch (err) {
        if (!(err instanceof NotTested)) throw err;
        if (provider.unknown.length) skip(`the app calls ${provider.unknown[0]}, which the fake provider does not have.`);
        if (err.step === map.flow.pay && !provider.calls.length) skip('the app never reached the local provider, so it cannot be pointed at it safely.');
        skip(`an ordinary purchase did not work, so attacks would prove nothing: ${err.message}`);
      }
      if (!provider.calls.length) skip('the app never reached the local provider, so it cannot be pointed at it safely.');
      const [charge, ...extra] = provider.charges;
      if (!charge) skip('an ordinary purchase charged nothing.');
      if (extra.length || charge.amount !== price.amount || charge.currency !== price.currency) {
        skip(`an ordinary purchase should charge ${this.show(price.amount)}, but charged ${provider.charges.map((c) => this.show(c.amount, c.currency)).join(' and ')}. The map may be wrong.`);
      }
      const before = shop.look();
      if (map.webhook) this.webhookStatus = (await shop.deliver(shop.paidEvents()))[0];
      const after = shop.look();
      this.normal = { orderId: shop.customer.vars.orderId, charge, state: after.state, unit: after.fulfilled, webhookActs: before.state !== after.state || before.fulfilled !== after.fulfilled };
    });
  }

  needsWebhook() {
    if (!this.map.webhook) skip('no webhook route was found.');
    if (this.webhookStatus >= 400) skip(`the app refused a correctly signed webhook (it answered ${this.webhookStatus}).`);
    if (!this.normal.webhookActs) skip('a genuine webhook changes nothing in this app that the map can see.');
  }
  needsFulfilments() {
    if (!this.map.read?.fulfilments) skip('the map does not say how this app records what it delivered.');
    if (!this.normal.unit) skip('an ordinary purchase was never recorded as delivered.');
  }
  needsServerCharge() {
    if (this.map.flow.hosted) skip('the customer pays on the provider\'s own page, so this app never sends the charge itself.');
  }
  // What the delivered goods are worth, given that one normal purchase delivers `unit`.
  worth(fulfilled) { return Math.round((fulfilled / this.normal.unit) * this.price.amount); }
}

class Shop {
  constructor(lab, app, provider, database) {
    Object.assign(this, { lab, app, provider, database });
    this.customer = new Customer(app, database);
    this.events = { ...EVENTS[lab.map.provider], ...lab.map.webhook };
  }
  async order(steps = this.lab.map.flow.order ?? [], setup = this.lab.map.flow.setup ?? []) {
    for (const step of setup) await this.customer.must(step);
    for (const step of steps) await this.customer.must(step);
  }
  async buy({ setup, order, pay = this.lab.map.flow.pay } = {}) {
    await this.order(order, setup);
    await this.customer.must(pay);
    if (this.lab.map.flow.hosted) this.provider.customerPays();
  }
  async buyAndConfirm() {
    await this.buy();
    if (this.lab.map.webhook) await this.deliver(this.paidEvents());
  }
  paidEvents(charge = this.provider.charges[0]) { return this.events.paid.map((type) => this.provider.event(type, charge)); }
  refundedEvents(charge, refund) { return this.events.refunded.map((type) => this.provider.event(type, charge, refund)); }

  async post(event, signature) {
    const { raw, headers } = this.provider.sign(event, signature);
    const res = await fetch(new URL(this.lab.map.webhook.path, this.app.url), { method: 'POST', body: raw, headers, redirect: 'manual', signal: AbortSignal.timeout(30_000) }).catch(() => null);
    await res?.arrayBuffer().catch(() => {});
    return res?.status ?? 0;
  }
  // Sends events in order. One that fails is sent once more at the end, as real providers do.
  async deliver(events) {
    const statuses = [];
    for (const event of events) statuses.push(await this.post(event));
    for (const [i, event] of events.entries()) if (!(statuses[i] >= 200 && statuses[i] < 300)) statuses[i] = await this.post(event);
    await this.settle();
    return statuses;
  }
  settle() { return new Promise((r) => setTimeout(r, this.lab.map.settleMs ?? SETTLE_MS)); }

  // What the app's own database says about this order.
  read(what) {
    const query = this.lab.map.read?.[what];
    if (!query || this.customer.vars.orderId === undefined) return null;
    return this.database.read(query, this.customer.vars);
  }
  look() {
    const fulfilled = this.read('fulfilments');
    return { state: this.read('state')?.[0], fulfilled: fulfilled && sum(fulfilled) };
  }
  charged(currency = this.lab.price.currency) { return sum(this.provider.charges.filter((c) => c.currency === currency).map((c) => c.amount)); }
}

const ATTACKS = {
  1: (lab) => {
    lab.needsServerCharge();
    return lab.clean(async (shop) => {
      await shop.order();
      shop.provider.hold(2);
      const pay = lab.map.flow.pay;
      const replies = await Promise.all([shop.customer.attempt(pay), shop.customer.attempt(pay)]);
      return chargedOnce(lab, shop, 'Two clicks on Pay', replies);
    });
  },

  2: (lab) => {
    lab.needsServerCharge();
    return lab.clean(async (shop) => {
      await shop.order();
      shop.provider.dropNextReply();
      const { pay } = lab.map.flow;
      const replies = [await shop.customer.attempt(pay)];
      // The app showed an error, or sent the customer away with nothing, so they press Pay again.
      const failed = () => !replies.at(-1).ok || (!lab.map.webhook && lab.normal.unit && shop.look().fulfilled === 0);
      while (failed() && replies.length < 3) replies.push(await shop.customer.attempt(pay));
      const result = chargedOnce(lab, shop, 'The first charge went through but its reply was lost. The retry', replies);
      if (result.status === 'bug' || !lab.normal.unit) return result;
      if (lab.map.webhook) await shop.deliver(shop.paidEvents());
      if (shop.look().fulfilled !== 0) return result;
      return bug(`The customer was charged ${lab.show(lab.price.amount)}, the reply was lost, and the order was never delivered.`, [{ side: 'overcharged', amount: lab.price.amount, currency: lab.price.currency }]);
    });
  },

  3: (lab) => {
    lab.needsWebhook();
    lab.needsFulfilments();
    return lab.clean(async (shop) => {
      await shop.buy();
      const events = shop.paidEvents();
      await Promise.all([shop.deliver(events), shop.deliver(events)]);
      await shop.deliver(events);
      const { fulfilled } = shop.look();
      const extra = lab.worth(fulfilled) - lab.price.amount;
      if (extra < 0) skip('the order was not delivered at all in this attack.');
      if (!extra) return ok('The webhook arrived three times and the order was delivered once.');
      return bug(`One payment of ${lab.show(lab.price.amount)} was delivered ${fulfilled / lab.normal.unit} times.`, [{ side: 'lost', amount: extra, currency: lab.price.currency }]);
    });
  },

  4: async (lab) => {
    lab.needsWebhook();
    if (!lab.map.read?.state) skip('the map does not say how this app records the state of an order.');
    const finish = (refundFirst) => lab.clean(async (shop) => {
      await shop.buy();
      const [charge] = shop.provider.charges;
      const paid = shop.paidEvents(charge);
      const refunded = shop.refundedEvents(charge, shop.provider.refundFromDashboard(charge));
      await shop.deliver(refundFirst ? [...refunded, ...paid] : [...paid, ...refunded]);
      return shop.look().state;
    });
    const right = await finish(false);
    if (right === lab.normal.state) skip('this app does not act on refund webhooks, even in the right order.');
    const wrong = await finish(true);
    if (wrong === right) return ok(`The refund webhook came first and the order still ended as "${right}".`);
    const happened = `The whole ${lab.show(lab.price.amount)} was refunded, but because the refund webhook came first the order ended as "${wrong}" instead of "${right}".`;
    return bug(happened, wrong === lab.normal.state ? [{ side: 'lost', amount: lab.price.amount, currency: lab.price.currency }] : []);
  },

  5: (lab) => {
    lab.needsWebhook();
    return lab.clean(async (shop) => {
      const { customer, provider } = shop;
      const { hosted, pay } = lab.map.flow;
      await shop.order();
      if (hosted) await customer.must(pay);
      else if (customer.vars.orderId === undefined) { provider.declineNextCharge(); await customer.send(pay); }
      if (customer.vars.orderId === undefined) skip('this app gives no order number until it is paid, so there was no unpaid order to forge a webhook for.');
      if (provider.charges.length) skip('the order was already paid before the forged webhook could be sent.');
      const swap = (value) => swapId(value, String(lab.normal.orderId), String(customer.vars.orderId));
      const real = lab.normal.charge;
      const forged = provider.unpaidCheckout() ?? { ...real, refunded: 0, ref: swap(real.ref) === real.ref ? `forged${Date.now()}` : swap(real.ref), metadata: swap(real.metadata) };
      if (!JSON.stringify([forged.ref, forged.metadata, forged.session?.metadata, forged.session?.clientReference, forged.session?.id]).includes(String(customer.vars.orderId)) && !hosted) {
        skip('nothing the app sends to the provider names the order, so a forged webhook could not name it either.');
      }
      const before = shop.look();
      const accepted = [];
      for (const signature of ['missing', 'wrong']) {
        for (const event of shop.paidEvents(forged)) await shop.post(event, signature);
        await shop.settle();
        const now = shop.look();
        if (now.fulfilled > (before.fulfilled ?? 0) || (now.state !== before.state && now.state === lab.normal.state)) accepted.push(signature);
        if (accepted.length) break;
      }
      if (!accepted.length) return ok('Webhooks with a missing and a wrong signature changed nothing.');
      // One unpaid order went out, however many forged webhooks it would have accepted.
      return bug(`A forged webhook with a ${accepted[0]} signature marked a ${lab.show(lab.price.amount)} order as paid. Nobody paid.`, [{ side: 'lost', amount: lab.price.amount, currency: lab.price.currency }]);
    });
  },

  6: async (lab) => {
    const { refund, refundSetup = [] } = lab.map.flow;
    if (!refund) skip('no refund route was found.');
    // Some apps refund by themselves, when a payment arrives for an order they can no longer fill.
    const byWebhook = refund.webhook === 'paid';
    if (byWebhook && !lab.map.webhook) skip('no webhook route was found.');
    const refundTimes = (times) => lab.clean(async (shop) => {
      if (byWebhook) await shop.buy(); else await shop.buyAndConfirm();
      for (const step of refundSetup) await shop.customer.must(step);
      const events = byWebhook && shop.paidEvents(); // the same events each time, as a provider would repeat them
      if (times > 1) shop.provider.hold(times);
      const ask = () => (byWebhook ? shop.deliver(events) : times === 1 ? shop.customer.must(refund) : shop.customer.send(refund));
      await Promise.all(Array.from({ length: times }, ask));
      await shop.settle();
      const books = shop.read('refunds');
      return { paidOut: sum(shop.provider.refunds.map((r) => r.amount)), books: books && sum(books), refused: shop.provider.refusedRefunds.length };
    });
    const what = byWebhook ? 'The payment webhook that sets off a refund arrived twice. The refunds' : 'Two refund requests';
    const once = await refundTimes(1);
    if (!once.paidOut) skip('a single ordinary refund moved no money.');
    const twice = await refundTimes(2);
    const extra = twice.paidOut - once.paidOut;
    if (extra > 0) return bug(`${what} for ${lab.show(once.paidOut)} paid out ${lab.show(twice.paidOut)}.`, [{ side: 'lost', amount: extra, currency: lab.price.currency }]);
    if (!twice.paidOut) skip('neither of two refunds at the same moment went through.');
    if (once.books === once.paidOut && twice.books > twice.paidOut) return bug(`The provider paid out ${lab.show(twice.paidOut)} but the app recorded ${lab.show(twice.books)} in refunds.`);
    const saved = twice.refused && once.paidOut === lab.price.amount
      ? ' The app sent both and the provider refused the second, because the first had already returned everything. A part refund would not have that protection.' : '';
    return ok(`${what} paid out ${lab.show(twice.paidOut)} once.${saved}`);
  },

  7: async (lab) => {
    const { order = [], pay } = lab.map.flow;
    const { price } = lab;
    const other = price.currency === 'ngn' ? 'kes' : 'ngn';
    const tryWith = (change) => lab.clean(async (shop) => {
      try { await shop.buy({ order: order.map(change), pay: change(pay) }); } catch (err) { if (err instanceof NotTested) return null; throw err; }
      if (!shop.provider.charges.length) return null;
      if (lab.map.webhook) await shop.deliver(shop.paidEvents());
      const { fulfilled } = shop.look();
      return { charges: shop.provider.charges, inPrice: shop.charged(), delivered: !lab.normal.unit || fulfilled > 0 };
    });
    const found = [], money = [], received = [], fine = [];

    const cheap = await tryWith((step) => tamper(step, /^(amount|price|total|sub_?total|value|unit_?price|unit_?amount)$/i, shrink, { amount: shrink(price.amount), price: shrink(price.amount), total: shrink(price.amount) }));
    if (cheap && cheap.inPrice < price.amount && cheap.charges.every((c) => c.currency === price.currency)) {
      const said = `The browser sent a lower price and paid ${lab.show(cheap.inPrice)} for a ${lab.show(price.amount)} order`;
      if (cheap.delivered) { found.push(`${said}.`); money.push({ side: 'lost', amount: price.amount - cheap.inPrice, currency: price.currency }); }
      else fine.push(`${said}, but the app did not deliver it.`);
    } else fine.push(cheap ? 'A lower price from the browser was ignored.' : 'A lower price from the browser was refused.');

    const swapCase = (value) => (value === String(value).toUpperCase() ? other.toUpperCase() : other);
    const foreign = await tryWith((step) => tamper(step, /^currency(_?code)?$/i, swapCase, { currency: other }));
    const wrong = foreign?.charges.find((c) => c.currency !== price.currency);
    if (wrong) {
      const said = `The browser changed the currency and paid ${lab.show(wrong.amount, wrong.currency)} for a ${lab.show(price.amount)} order`;
      if (foreign.delivered) { found.push(`${said}.`); money.push({ side: 'lost', amount: price.amount, currency: price.currency }); received.push({ amount: wrong.amount, currency: wrong.currency }); }
      else fine.push(`${said}, but the app did not deliver it.`);
    } else fine.push(foreign ? 'Another currency from the browser was ignored.' : 'Another currency from the browser was refused.');

    return found.length ? bug(found.join(' '), money, { received }) : ok(fine.join(' '));
  },

  // Two halves, each on its own database copy. One can run without the other.
  8: async (lab) => {
    const ran = [], missed = [];
    for (const [key, half] of [['8', splitAddsUp], ['8b', priceIsExact]]) {
      try { ran.push({ key, ...(await half(lab)) }); } catch (err) {
        if (!(err instanceof NotTested)) throw err;
        missed.push(err.message);
      }
    }
    if (!ran.length) skip(missed.join(' '));
    const bugs = ran.filter((half) => half.status === 'bug'), partial = missed.join(' ') || undefined;
    if (bugs.length) return bug(bugs.map((b) => b.happened).join(' '), bugs.flatMap((b) => b.money), { keys: bugs.map((b) => b.key), partial });
    return { ...ok(ran.map((half) => half.happened).join(' ')), partial };
  },
};

function splitAddsUp(lab) {
  const no = (why) => skip(`The split was not tested: ${why}`);
  if (!lab.map.read?.splits) no(lab.map.notFound?.[8] ?? 'no split or percentage payment was found.');
  return lab.clean(async (shop) => {
    await shop.buyAndConfirm();
    const parts = shop.read('splits');
    if (!parts?.length) no('an ordinary purchase recorded no split.');
    const total = sum(parts), { amount, currency } = lab.price;
    const said = `A ${lab.show(amount)} order was split into ${parts.length} parts that add up to ${lab.show(total)}.`;
    if (total === amount) return ok(said);
    const customersPay = lab.map.split?.paidBy === 'customers';
    return bug(said, [{ side: customersPay && total > amount ? 'overcharged' : 'lost', amount: Math.abs(total - amount), currency }]);
  });
}

// 19.99 * 100 is 1998.9999999999998 on a computer. Cutting off the decimals charges 19.98.
async function priceIsExact(lab) {
  const no = (why) => skip(`Price rounding was not tested: ${why}`);
  const { rounding } = lab.map, { currency } = lab.price;
  if (!rounding) no(lab.map.notFound?.['8b'] ?? 'the map has no purchase at a price such as 19.99.');
  if (Math.trunc((rounding.amount / 100) * 100) === rounding.amount) no(`${lab.show(rounding.amount)} comes out right even when the code rounds badly. Use a price such as 19.99.`);
  const charges = await lab.clean(async (shop) => {
    try { await shop.buy(rounding); } catch (err) { if (err instanceof NotTested) no(err.message); throw err; }
    return shop.provider.charges;
  });
  if (charges.length !== 1 || charges[0].currency !== currency) no(`the purchase should make one charge in ${currency.toUpperCase()}, but made ${charges.length}.`);
  const [{ amount }] = charges, gap = amount - rounding.amount;
  const said = `A price of ${lab.show(rounding.amount)} was charged as ${lab.show(amount)}.`;
  if (!gap) return ok(said);
  if (Math.abs(gap) > 1) no(`${said} That is more than rounding can explain, so the map may be wrong.`);
  return bug(said, [{ side: gap > 0 ? 'overcharged' : 'lost', amount: Math.abs(gap), currency }]);
}

function chargedOnce(lab, shop, what, replies) {
  const { amount, currency } = lab.price;
  const { charges } = shop.provider;
  if (!charges.length) skip(`no charge was made. The app answered ${replies.map((r) => r.status || 'nothing').join(' and ')}.`);
  const extra = shop.charged() - amount;
  if (extra > 0) return bug(`${what} charged the customer ${charges.length} times: ${lab.show(shop.charged())} for one ${lab.show(amount)} order.`, [{ side: 'overcharged', amount: extra, currency }]);
  return ok(`${what} led to one charge of ${lab.show(shop.charged())}.`);
}

// Replaces one order's number with another's, wherever it appears.
function swapId(value, from, to) {
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, swapId(v, from, to)]));
  if (String(value) === from) return to;
  return typeof value === 'string' && from.length > 6 ? value.replaceAll(from, to) : value;
}
// A fiftieth of the price, written the same way the app wrote it.
function shrink(value) {
  const small = Number(value) / 50;
  if (!Number.isFinite(small)) return value;
  const cut = String(value).includes('.') ? Math.max(0.01, small).toFixed(2) : Math.max(1, Math.round(small));
  return typeof value === 'string' ? String(cut) : Number(cut);
}
// Changes every matching field in a request, or adds the fields if there are none.
function tamper(step, field, change, extra) {
  const kind = step.json ? 'json' : step.form ? 'form' : null;
  if (!kind) return step;
  let changed = false;
  const walk = (value) => {
    if (Array.isArray(value)) return value.map(walk);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, v]) => {
      if (field.test(key) && typeof v !== 'object') { changed = true; return [key, change(v)]; }
      return [key, walk(v)];
    }));
  };
  const body = walk(step[kind]);
  return { ...step, [kind]: changed || Array.isArray(body) ? body : { ...body, ...extra } };
}
