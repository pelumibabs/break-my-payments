![Break My Payments finds 8 bugs in the leaky demo shop and shows that 419.02 USD went wrong](docs/leaky-shop.svg)

```bash
git clone https://github.com/pelumibabs/break-my-payments && cd break-my-payments && node demo/run.mjs leaky-shop
```

Needs Node 20 or newer, on macOS or Linux. Linux also needs `iproute2`, and Ubuntu needs [one more step](skills/break-my-payments/references/safety.md#on-linux). Nothing else to install, no account, no real money.

# Break My Payments

Break My Payments attacks your own Stripe or Paystack checkout, on your own machine, with fake money. It clicks Pay twice, forges webhooks and changes the price in the browser. Then it tells you how much money went wrong, with the file and line, and can fix the code and run the same attacks again to prove it.

It is a skill for Claude Code and other coding agents. Your app can be in any language.

The picture is a real run against `leaky-shop`, a tiny shop with eight payment bugs left in on purpose. Now try the same shop done right:

```bash
node demo/run.mjs safe-shop
```

Add `--provider paystack` to run either one as a Paystack shop.

## What it does on your machine

| | |
|---|---|
| **Runs** | Its own Node scripts, a fake payment provider on localhost, and your app, with the start command shown in the plan. Also `sandbox-exec` on macOS or `unshare` and `ip` on Linux, and `sqlite3` or `psql` and `pg_dump` if your app uses them. |
| **Reads** | Your app's code. Your environment and `.env` files, to look for live keys and the database address. It never prints a key. Your database, to copy it. |
| **Copies** | Your database, once for the run and again for each attack. Copies of SQLite and JSON files go in a temporary folder. Copies of a Postgres database go on the same local server, with names that start with `bmp_`. All are deleted when the run ends, also if you stop it part-way. |
| **Changes** | It writes `payment-report.md` in the folder you run it from, and a few working files in a temporary folder. It changes your code, or adds tests, only after you say yes. It never writes to your real database, and your app is pointed at a copy. |
| **Sends** | Nothing outside your machine. No tracking, no real payment calls, and your app cannot make any either while it is attacked. |

Three things to know:

- Your coding agent reads your code to find the payment parts, and sends what it reads to its own AI provider, as it does with any task. The scripts here do not.
- Your app really runs, so it can still do its other local work, such as writing logs or uploads.
- If you use a `.test` address, your system looks that name up. Unless it is in your hosts file, the lookup can go to your DNS server.

## Use it on your own app

**1. Install it.** In Claude Code 2.1.275 or newer:

```
/plugin install break-my-payments --marketplace pelumibabs/break-my-payments
```

Or for Claude Code, Codex, Cursor and others (this installer needs Node 22.20 or newer):

```bash
npx skills add pelumibabs/break-my-payments
```

**2. Open your app's folder and ask:**

> test my checkout

"Is my webhook safe" and "am I double charging" work too. There is no setup file to write. The agent finds your checkout, webhook and refund code, tells you what it found and shows you the plan: what will be started, with which settings, and which attacks. Nothing starts until you agree and the plan's own code is passed back to the script. Then it runs the attacks and writes `payment-report.md`. It asks again before it changes any code.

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
| 8 | A split that does not divide evenly, and a price such as 19.99 | The parts add up to the total, and 19.99 is charged as 19.99 |

The amount is what went wrong in that run and nothing else. It is the difference between what the fake provider recorded and what your app recorded. Currencies are never added together. If a customer paid in the wrong currency, the report shows what you lost and what you received, side by side. An attack that could not run is listed as "not tested", never as a pass.

## Is it safe to run?

It refuses to run if any of these fail, and each refusal has a test:

- **Only your machine.** localhost, 127.0.0.1, ::1 or a `.test` address.
- **No live keys.** It looks in your environment and `.env` files, and says where a live key is without showing it.
- **No calls out.** Your app is started with fake keys under a block that stops every connection leaving your machine: `sandbox-exec` on macOS, an empty network on Linux. The block is tried before each run. If there is none, as on Windows, it refuses to run and says what is missing.
- **A copy of your database.** Each attack gets a fresh copy. Yours is only copied from.

On macOS your app can still reach other things on your machine, such as Redis. On Linux the only thing it can reach over the network is your local Postgres server, if it uses one. [How it works in full](skills/break-my-payments/references/safety.md).

## If something goes wrong

A refusal means nothing was attacked. These are the usual ones:

| It says | What to do |
|---|---|
| "nothing on this machine can block the app's network access" | Read the reason below the message. On Linux it is usually a missing `ip` (`sudo apt install iproute2`) or [Ubuntu's AppArmor limit](skills/break-my-payments/references/safety.md#on-linux). Leave that protection on. Windows is not supported. |
| "live payment keys found" | It names the setting, or the file and line, but never shows the key. Move the key out of the project folder or unset it in your terminal, then run again. Use test keys for local work. |
| "the app is not told to use the database copy" | Your app needs a setting for its database, such as `DATABASE_URL`. If it has one, ask the agent to put `{{db}}` there in the map. If the address is written in the code, move it to a setting first. |
| "an ordinary purchase did not work" | Attacks would prove nothing, so all eight are "not tested". The rest of the message says which request failed. Usually the map has a wrong route or field, or the app needs a product or a login first. Ask the agent to correct the map and show you the new plan. |
| "the app never reached the local provider" | The app is not using the fake provider's address. [How to point it there](skills/break-my-payments/references/safety.md#if-the-app-has-no-setting-for-the-providers-address). |

**If you stop a run part-way**, with Ctrl-C or by closing the terminal, it cleans up after itself. It stops your app and everything your app started, and deletes the copies. An app that does not stop within 3 seconds is forced to. Press Ctrl-C a second time to skip that wait, and a third time to give up on the cleanup. If anything is left, it says what, and how to remove it. If the terminal is gone, it writes that to `payment-cleanup.txt`. A stopped run writes no report, and its exit code is 129, 130 or 143. If the tool itself crashes, it cleans up the same way and exits with 5.

**After `kill -9`, a power cut or a computer crash**, no program can clean up after itself, so look yourself. The copy of your app may still be running: stop it first. If you use Postgres, list the leftover databases, with your own server's address:

```bash
psql "postgres://user:password@127.0.0.1:5432/postgres" -Atc "SELECT datname FROM pg_database WHERE datname ~ '^bmp_[0-9]+_[a-z0-9]+_[0-9]+$'"
```

Check that no other run is going, then remove each one by the name it printed:

```bash
psql "postgres://user:password@127.0.0.1:5432/postgres" -c "DROP DATABASE bmp_2973_my918ug7_0"
```

Copies of SQLite and JSON files are in your system's temporary folder, in folders whose names start with `break-my-payments-`. You can delete those.

## What it cannot do yet

- Databases other than SQLite, Postgres and JSON files. SQLite needs the `sqlite3` command, Postgres needs `psql` and `pg_dump`.
- Subscriptions, invoices and Stripe Connect transfers.
- Attacks 1 and 2 when customers pay on Stripe's or Paystack's own page, because the app never sends that charge.
- **Tested on macOS and on Ubuntu 24.04 with Node 22.** No other Linux system has been tried. Windows is refused.
- **Postgres has only been tested on Linux**, with Postgres 16. On macOS it is written but has not been run.
- **Linux needs `unshare` and `ip`** (`sudo apt install iproute2`). Ubuntu 23.10 and newer also stops ordinary programs from making the network block. The tool then refuses and explains. [What to do about it](skills/break-my-payments/references/safety.md#on-linux).
- On Linux an app that needs another local service, such as Redis, cannot reach it.
- Coupons, stock, tax and paying with a saved card. None of the eight attacks looks at them.

## Tried on two real apps

Both ran on macOS in a temporary folder, with fake keys, no network and no access to other files.

| Attack | [django-ecommerce](https://github.com/justdjango/django-ecommerce) (Python) | An active open source app (JavaScript) |
|---|---|---|
| 1. Two clicks on Pay | **50.00 USD overcharged** | not tested: customers pay on Stripe's page |
| 2. Lost reply, then a retry | **50.00 USD overcharged** | not tested: customers pay on Stripe's page |
| 3. Same webhook three times | not tested: no webhook | ran |
| 4. Webhooks in the wrong order | not tested: no webhook | ran |
| 5. Forged webhook | not tested: no webhook | ran |
| 6. Two refunds at once | not tested: it only records a refund request | ran |
| 7. Browser changes the price | ok | ran |
| 8. Rounding | **0.01 USD lost** on a 19.99 item. No split to test | price ran. No split to test |

What this did not show:

- **django-ecommerce** (commit `260952e`): its coupons have no limit on how often they are used, and can be worth more than the order. We saw that by reading the code. No attack looks for it. Paying with a saved card was not tried either.
- To run it, we used a newer Pillow, a new database with two products, and a settings file that points Stripe at the fake provider. Its payment code was not changed.
- Two apps are not proof that it works on yours.

The trials also found mistakes in this tool, now fixed: attack 8 did not check price rounding, attack 6 missed refunds an app makes by itself, and a report gave the provider credit for stopping a double refund that the app had stopped.

## Work on it

```bash
npm test                  # every test, about a minute
BMP_TEST_POSTGRES=postgres://user:password@127.0.0.1:5432/postgres npm test   # and a run against your local Postgres
node demo/repeat.mjs 20   # both shops 20 times on each provider: the answer must never change
```

## Contact

Questions and bugs: [GitHub Issues](https://github.com/pelumibabs/break-my-payments/issues). Never paste a real key there.

Security problems: please report them privately, not in an issue. Use the "Report a vulnerability" button on the [Security page](https://github.com/pelumibabs/break-my-payments/security).

Made by Daniel Babs, [github.com/pelumibabs](https://github.com/pelumibabs). MIT licence.
