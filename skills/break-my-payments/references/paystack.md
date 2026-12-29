# Paystack

Checked against Paystack's documentation in December 2026:
[webhooks](https://paystack.com/docs/payments/webhooks/), [refunds](https://paystack.com/docs/payments/refunds/), [refund API](https://paystack.com/docs/api/refund/), [transaction API](https://paystack.com/docs/api/transaction/), [errors](https://paystack.com/docs/api/errors/), [currencies](https://paystack.com/docs/api/#supported-currency).

**Signatures.** There are two headers. The fake provider sends both.

- `Paystack-Signature: t=<seconds>,v1=<key id>:<hex>`. The signed text is `t`, a full stop, then the raw body. HMAC SHA-512 with the webhook signing secret, including its `whsec_` start. Check every `v1`, and refuse a time more than 300 seconds away.
- `x-paystack-signature: <hex>`. HMAC SHA-512 of the raw body with the secret key. It has no time in it. Paystack stops sending it once the secret key is deleted, so new code should check the first one.

Answer 401 if nothing matches.

**Safe retries.** A transaction `reference` works once, so use one made from the order. After a lost reply, call Verify Transaction with that reference before charging again. A refund takes a `reference` too, 8 to 64 characters. Using it again gives a 409 and no second refund. A 409 does not mean the refund failed: fetch it by its reference.

**Refund events** are `refund.pending`, `refund.processing`, `refund.needs-attention`, `refund.failed` and `refund.processed`. They name the payment in `transaction_reference`, and `amount` is text.

**Amounts** are always the base amount times 100, even for XOF.

**What the fake Paystack has:** initialize, verify, charge, charge authorization, and refunds. It has no transfers, subscriptions or splits by Paystack itself. The exact wording it uses for a repeated transaction reference is not in Paystack's documentation, so do not match on that text.
