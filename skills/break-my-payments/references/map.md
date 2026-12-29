# Writing the map

The map tells the runner how to buy something in this app and where the app writes things down. It is a JSON file you write after reading the code. Keep it out of the project.

```json
{
  "name": "bookshop",
  "dir": "/full/path/to/app",
  "provider": "stripe",
  "app": {
    "start": ["node", "server.js"],
    "env": {
      "PORT": "{{port}}", "DATABASE_PATH": "{{db}}", "STRIPE_API_BASE": "{{provider}}",
      "STRIPE_SECRET_KEY": "{{secretKey}}", "STRIPE_WEBHOOK_SECRET": "{{webhookSecret}}"
    },
    "ready": "/"
  },
  "database": { "type": "sqlite", "source": "data/shop.db" },
  "price": { "amount": 1299, "currency": "usd" },
  "flow": {
    "order": [{ "method": "POST", "path": "/orders", "json": { "book": 1 }, "save": { "orderId": { "json": "id" } } }],
    "pay": { "method": "POST", "path": "/orders/{{orderId}}/pay", "json": { "card": "pm_card_visa" } },
    "refund": { "method": "POST", "path": "/orders/{{orderId}}/refund", "json": {} }
  },
  "rounding": {
    "amount": 1999,
    "order": [{ "method": "POST", "path": "/orders", "json": { "book": 7 }, "save": { "orderId": { "json": "id" } } }]
  },
  "webhook": { "path": "/webhooks/stripe" },
  "read": {
    "state": "SELECT status FROM orders WHERE id = {{orderId}}",
    "fulfilments": "SELECT COUNT(*) FROM downloads WHERE order_id = {{orderId}}",
    "refunds": "SELECT amount FROM refunds WHERE order_id = {{orderId}}"
  },
  "notFound": { "8": "This app does not split payments." },
  "code": { "1": { "file": "routes/pay.js", "find": "stripe.paymentIntents.create(" } }
}
```

## app

- `start`: the command as a list. Use the plain server, not a file watcher.
- `env`: only what the app needs. Your shell's own keys, proxies and database address are not passed on.
- `setup`: optional list of commands run once on the database copy, such as migrations: `[["python", "manage.py", "migrate"]]`.
- `url`: optional, if the app only answers to a `.test` name: `"http://shop.test:{{port}}"`.
- `ready`: a path that answers once the app is up. `startSeconds`: how long to wait, 30 by default.

You can use `{{port}}`, `{{provider}}`, `{{providerName}}`, `{{secretKey}}`, `{{publicKey}}`, `{{webhookSecret}}` and `{{db}}`. `{{db}}` is a file path, or a full address for Postgres. For Postgres there are also `{{dbHost}}`, `{{dbPort}}`, `{{dbUser}}`, `{{dbPassword}}` and `{{dbName}}`. The run is refused if `{{db}}` is not used.

## database

`type` is `json`, `sqlite` or `postgres`. `source` is a path from `dir`, a `postgres://` address, or `env:DATABASE_URL` to read it from the environment or a `.env` file, so that a password never goes in the map. Leave `source` out if the app builds an empty database for itself.

## price

What one purchase through `flow` costs, in the smallest unit. Work it out from the server's own prices. The runner checks it with an ordinary purchase before it attacks.

## flow

- `setup`: requests made first, such as signing in or filling a cart.
- `order`: requests that make the order. Leave it out if one request orders and pays.
- `pay`: the one request that takes the money.
- `hosted`: set to `true` if `pay` only opens Stripe Checkout or a Paystack page. The runner then plays the customer who pays there. Attacks 1 and 2 are not tested for such apps.
- `refundSetup`, `refund`: the same for refunds. A refund of part of an order shows more than a full one, because providers refuse to refund more than was paid. If the app refunds by itself when a payment arrives for an order it can no longer fill, use `"refund": { "webhook": "paid" }` and let `refundSetup` make the order unfillable, for example by taking the product off sale. Look for this before you say an app has no refunds.

Each request takes `method`, `path`, `headers`, and `json` or `form`. Cookies are kept. Send what the real page sends: if it sends an amount, include it, so attack 7 can change it.

`save` keeps a value for later: `{ "json": "data.id" }`, `{ "regex": "name=csrf value=(\\w+)" }`, `{ "header": "location", "regex": "/orders/(\\d+)" }` or `{ "db": <query> }`. Always save `orderId`.

## rounding

A second purchase for attack 8, of something priced so that a careless conversion loses a cent. `amount` is the right price in the smallest unit. 1999 is a good choice: 19.99 * 100 is 1998.99... on a computer. 5000 proves nothing, and the runner says so. `setup`, `order` and `pay` replace the ones in `flow`; leave out what stays the same. If the page sends back the total the server gave it, save that total and send it here too.

If the app has nothing at such a price, add a product to the database copy with `app.setup`, or say why in `notFound["8b"]`.

## confine

For code the user did not write. A folder: the app can then open only that folder, the run's temporary copies and the running copy of Node. The database `source` and everything the app needs, such as a Python virtual environment, must be inside it. Give the app a `HOME` inside it as well. macOS only.

## webhook

`path` is required. `paid` and `refunded` list the event types this app handles, if they are not `payment_intent.succeeded` and `charge.refunded` for Stripe, or `charge.success` and `refund.processed` for Paystack. List only events the code handles.

## read

How to read this app's own records for `{{orderId}}`. For SQL, a query that returns one column. For JSON, `{ "from": "orders", "where": { "id": "{{orderId}}" }, "select": "status" }`, or `"count": true`.

- `state`: the order's status.
- `fulfilments`: how many times it was delivered: rows shipped, credits added, licences made.
- `refunds`: amounts refunded, in the smallest unit.
- `splits`: the parts of a split payment, in the smallest unit. Set `"split": { "paidBy": "customers" }` if customers pay the parts.

Leave out what the app does not have and explain it in `notFound`. Background jobs may need `"settleMs": 1500`.

## code

For each attack, the line a fix would change: a `file` and a piece of the line to `find`. The runner looks up the line number, so it can only point to code that exists. Use `"8"` for the split and `"8b"` for the price rounding. Add `"fix"` to replace the standard advice with something specific to this app.
