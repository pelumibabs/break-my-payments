![Break My Payments finds 8 bugs in the leaky demo shop and shows that 419.01 USD went wrong](docs/leaky-shop.svg)

```bash
git clone https://github.com/pelumibabs/skills && cd skills && node demo/run.mjs leaky-shop
```

Needs Node 20 or newer. Nothing to install, no account, no real money.

# Break My Payments

A skill for Claude Code and other coding agents. It attacks your own payment code on your own machine with fake money, shows what that cost, then fixes the code and proves the fix. It works with Stripe and Paystack, and your app can be in any language.

The picture is a real run against `leaky-shop`, a tiny shop with eight payment bugs left in on purpose. Now try the same shop done right:

```bash
node demo/run.mjs safe-shop
```

Add `--provider paystack` to run either one as a Paystack shop.

## Use it on your own app

**1. Install it.** In Claude Code:

```
/plugin marketplace add pelumibabs/skills
/plugin install pelumibabs-skills@pelumibabs
```

Or for Claude Code, Codex, Cursor and others (this installer needs Node 22.20 or newer):

```bash
npx skills add pelumibabs/skills --skill break-my-payments
```

**2. Open your app's folder and ask:**

> test my checkout

"Is my webhook safe" and "am I double charging" work too. There is no setup file to write. The agent finds your checkout, webhook and refund code, tells you what it found, runs the attacks and writes `payment-report.md`. It asks before it changes any code.

## What it tries

| # | Attack | What should happen |
|--:|---|---|
| 1 | Two clicks on Pay at the same moment | One charge |
| 2 | The charge works but the reply is lost, so the app retries | One charge |
| 3 | The same webhook arrives three times, twice at once | One delivery |
| 4 | Webhooks arrive in the wrong order | The right final state |
| 5 | A webhook with a bad or missing signature | Refused, nothing changes |
| 6 | Two refunds at the same moment | One refund |
| 7 | The browser sends a lower price or another currency | The server's price wins |
| 8 | A split that does not divide evenly | The parts add up to the total |

The amount is what went wrong in that run and nothing else. It is the difference between what the fake provider recorded and what your app recorded. Currencies are never added together. An attack that could not run is listed as "not tested", never as a pass.

## Is it safe to run?

It refuses to run if any of these fail, and each refusal has a test:

- **Only your machine.** localhost, 127.0.0.1, ::1 or a `.test` address.
- **No live keys.** It looks in your environment and `.env` files, and says where a live key is without showing it.
- **No calls out.** Your app is started with fake keys under a block that stops every connection leaving your machine: `sandbox-exec` on macOS, an empty network on Linux. If neither works, Node apps get a guard loaded before their code, and other apps are not attacked. The block is tried before each run.
- **A copy of your database.** Each attack gets a fresh copy. Yours is only copied from.

Your app can still reach other things on your machine, such as Redis. [How it works in full](skills/break-my-payments/references/safety.md).

## What it cannot do yet

- Databases other than SQLite, Postgres and JSON files. SQLite needs the `sqlite3` command, Postgres needs `psql` and `pg_dump`.
- Subscriptions, invoices and Stripe Connect transfers.
- Attacks 1 and 2 when customers pay on Stripe's or Paystack's own page, because the app never sends that charge.
- It has been run on macOS only. The Linux block and the Postgres copy are written but have not been tried yet.
- It has not been tried on other people's shops yet.

## Work on it

```bash
npm test                  # every test, about 15 seconds
node demo/repeat.mjs 20   # both shops 20 times on each provider: the answer must never change
```

## Contact

Daniel Babs, [github.com/pelumibabs](https://github.com/pelumibabs). MIT licence.
