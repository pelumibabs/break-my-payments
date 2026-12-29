---
name: break-my-payments
description: Attacks the user's own checkout, webhook and refund code on their own machine with fake money, then reports how much money went wrong, with the exact file and line and the fix. Works with Stripe and Paystack in any language. Use when the user says things like "test my checkout", "is my webhook safe", "am I double charging", "can someone pay twice", "check my refunds", "can the price be changed from the browser", or has just written or changed payment, top-up, refund, webhook or split payment code and wants to know if it is right.
license: MIT
compatibility: Needs Node 20 or newer. SQLite apps need the sqlite3 command, Postgres apps need psql and pg_dump. Runs on macOS, and on Linux with unshare and iproute2 (tested on Ubuntu 24.04, where an administrator must first allow unshare in AppArmor). Refuses to run on Windows.
---

# Break My Payments

Run eight attacks on the user's payment code and tell them, in money, what went wrong in this run.
The scripts are in `${CLAUDE_SKILL_DIR}/scripts`. If that was not filled in, use the `scripts` folder beside this file.

## Rules

- Never show a key. Never ask for a live key. If the safety gate refuses, tell the user why and stop. Do not work around it, and never turn off a protection of the system to get past it.
- Only report amounts the runner measured. Never estimate, never scale to a day or a year, never add two currencies together.
- "Not tested" is not a pass. Always say which attacks did not run and why.
- Do not start the attacks before the user has seen the plan and said yes. Do not change their code before they say yes to that.
- Never change the map or the scripts to make a bug go away. Only correct the map when it describes the app wrongly.

## Steps

1. **Find the payment code.** Run `node "${CLAUDE_SKILL_DIR}/scripts/find.mjs" <app folder>`, then read the code it points to. Trace one purchase from the browser request to the database, and one webhook and one refund the same way.
2. **Tell the user what you found**: the checkout, webhook, refund and split code with file and line, and anything you could not find.
3. **Write the map** in a new temporary folder outside the project. Read [references/map.md](references/map.md) first. The user should never have to write it.
4. **Show the plan and stop.** From the project folder:
   `node "${CLAUDE_SKILL_DIR}/scripts/run.mjs" <map.json> --save <temporary folder>/before.json`
   This starts nothing. It prints what would run and a code, and exits with 4. Show the user the plan: the command that starts their app, the database it copies, the network block and the attacks. Ask if you can go ahead, then end your turn and wait. Asking to "test my checkout" is not yet a yes to the plan. See [references/safety.md](references/safety.md). If the app has no setting for the provider address, that page says what to do.
5. **Attack.** When they agree, run the same command with `--confirm <code>`. If the map or the options change, so does the code, and the new plan has to be shown again.
   Exit code 0 is nothing wrong, 1 is bugs found, 2 is nothing tested, 3 is refused, 4 is waiting for the code, 5 is a failure of the tool itself, and 129, 130 or 143 is a run that was stopped. After 5 or a stop there is no result: do not report anything from it, or from an older `payment-report.md`. If the message lists things that could not be removed, show the user that list. If an ordinary purchase fails, the map is usually wrong: read the message, correct the map, show the new plan.
6. **Check each bug before you report it.** Open the reference page for that attack, read the line, and make sure the code really does this.
7. **Report.** Start with the headline from the runner, word for word. Then for each bug: what happened, file and line, the fix. Then what was not tested. `payment-report.md` has all of it.
8. **Ask before fixing.** If they agree, make the smallest fix that follows the reference page, then run the same command again, with the same code, and with `--compare <temporary folder>/before.json`. Only call a bug fixed when that run says `fixed`.
9. **Leave a regression test for each fixed bug**:
   `node "${CLAUDE_SKILL_DIR}/scripts/leave-tests.mjs" <map.json> --bugs 1,3 --to <app>/tests/payments`
   Run the tests it leaves and show the result.

## The attacks

| # | Attack | Should happen | Page |
|--:|---|---|---|
| 1 | Two clicks on Pay at once | One charge | [1](references/attack-1-double-click.md) |
| 2 | Reply to a charge is lost, then a retry | One charge | [2](references/attack-2-lost-reply.md) |
| 3 | Same webhook three times, twice at once | One delivery | [3](references/attack-3-repeated-webhook.md) |
| 4 | Webhooks in the wrong order | Right final state | [4](references/attack-4-wrong-order.md) |
| 5 | Bad or missing webhook signature | Refused | [5](references/attack-5-forged-webhook.md) |
| 6 | Two refunds at once | One refund | [6](references/attack-6-double-refund.md) |
| 7 | Browser sends a lower price or other currency | Server's price wins | [7](references/attack-7-changed-price.md) |
| 8 | Split that does not divide evenly, and a price such as 19.99 | Parts add up, price is exact | [8](references/attack-8-rounding.md) |

Provider details: [Stripe](references/stripe.md), [Paystack](references/paystack.md).
