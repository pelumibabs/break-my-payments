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
- `refundSetup`, `refund`: the same for refunds. A refund of part of an order shows more than a full one, because providers refuse to refund more than was paid.

Each request takes `method`, `path`, `headers`, and `json` or `form`. Cookies are kept. Send what the real page sends: if it sends an amount, include it, so attack 7 can change it.

`save` keeps a value for later: `{ "json": "data.id" }`, `{ "regex": "name=csrf value=(\\w+)" }`, `{ "header": "location", "regex": "/orders/(\\d+)" }` or `{ "db": <query> }`. Always save `orderId`.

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

For each attack, the line a fix would change: a `file` and a piece of the line to `find`. The runner looks up the line number, so it can only point to code that exists. Add `"fix"` to replace the standard advice with something specific to this app.
