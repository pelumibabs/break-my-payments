# 1. Two clicks on Pay at the same moment

**What it does.** Makes one order, then sends the pay request twice at once. The fake provider holds its first answer until the second request arrives or a short time passes, so both are in progress together, as they are when a provider is slow.

**Should happen.** One charge. The second click may get the same answer or an error.

**How the money is counted.** Everything charged, less one order. Counted as customers overcharged.

**Usual cause.** The code checks "is this paid?", then waits for the provider, then writes "paid". Both clicks pass the check. A disabled button in the browser does not fix this.

**Fix.** Do both:

1. Claim the order in one database step before calling the provider: `UPDATE orders SET status = 'paying' WHERE id = ? AND status = 'pending'`, and go on only if one row changed. Set it back if the charge is declined.
2. Send the provider something made from the order. Stripe: `Idempotency-Key: charge-<order id>`. Paystack: `reference: <order id>`.

If one request both makes the order and pays, have the page send a token made once when it loads, and put a unique index on it.

**Not tested when** the customer pays on the provider's own page.
