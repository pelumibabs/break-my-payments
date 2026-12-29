# 6. Two refunds at the same moment

**What it does.** Makes one refund to see what it should pay out. Then, on a fresh copy, sends the same refund twice at once.

**Should happen.** The same amount leaves as with one request.

**How the money is counted.** Anything paid out above one refund. Counted as business lost. If the app records more in refunds than the provider paid, that is a bug with no amount.

**Usual cause.** The code checks "already refunded?", waits for the provider, then writes the refund down.

**Fix.** Write the refund down first, as pending, with a unique index on the thing being refunded. Then call the provider with a key made from it: `Idempotency-Key` for Stripe, `reference` for Paystack. Refuse if the total would pass what was paid.

**Read the result with care.** Stripe and Paystack both refuse to return more than was paid. If the app only makes full refunds, the provider may be all that saves it. The report says so when that happens.

**Refunds nobody asks for.** Some apps refund by themselves when a payment arrives too late. The same payment webhook, delivered twice at once, is then the double request. Map it with `"refund": { "webhook": "paid" }`.
