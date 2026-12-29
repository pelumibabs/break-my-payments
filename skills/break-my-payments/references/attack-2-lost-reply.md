# 2. The charge works but the reply is lost

**What it does.** The fake provider takes the money, then drops the connection. If the app shows an error, the customer presses Pay again, up to twice.

**Should happen.** One charge, and the order goes through.

**How the money is counted.** Everything charged, less one order. If the customer was charged once but the order was never delivered, the whole charge counts. Both are customers overcharged.

**Usual cause.** A retry with a new key or reference, or none. The provider sees a new charge. Libraries that retry for you reuse their own key, but only inside one call: the customer's second click is a new call.

**Fix.** Make the key from the order and keep it the same for every try.

- Stripe: the same `Idempotency-Key` returns the first answer.
- Paystack: call Verify Transaction with the same `reference` first, and charge only if there is no such transaction.

A lost reply means "unknown", not "failed". Do not mark the order failed.
