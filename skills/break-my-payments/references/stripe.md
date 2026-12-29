# Stripe

Checked against Stripe's documentation in December 2026:
[webhooks](https://docs.stripe.com/webhooks), [idempotent requests](https://docs.stripe.com/api/idempotent_requests), [low-level errors](https://docs.stripe.com/error-low-level), [refunds](https://docs.stripe.com/api/refunds/create), [currencies](https://docs.stripe.com/currencies).

**Signature.** `Stripe-Signature: t=<seconds>,v1=<hex>`. The signed text is `t`, a full stop, then the raw body. The signature is HMAC SHA-256 with the endpoint's `whsec_` secret. There can be several `v1` entries: accept the event if any one matches, compared in constant time, and ignore every other scheme. Then refuse a timestamp outside a tolerance. Stripe's libraries use 5 minutes. A body that was parsed and written out again will not match.

**Order and repeats.** Stripe does not promise to deliver events in order and may send one more than once. Keep the ids of handled events. Do not use `created` to decide the order.

**Safe retries.** Send an `Idempotency-Key` with each `POST`. The same key returns the first answer again. The same key while the first is still running gives a 409. The same key with different fields is an error. Keys last at least 24 hours. After a 500 or a lost connection, retry with the same key, never a new one.

**Refunds.** Stripe refuses to refund more than is left on a charge. Two part refunds that fit inside the charge both go through.

**Amounts** are in the smallest unit. Some currencies, such as JPY, have none.

**What the fake Stripe has:** payment intents, charges, Checkout sessions with `price_data`, refunds, customers, products and prices. It has no subscriptions, invoices, setup intents or Connect transfers.
