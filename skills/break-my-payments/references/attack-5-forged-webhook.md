# 5. A webhook with a bad or missing signature

**What it does.** Makes an order, does not pay, then sends a "paid" event with no signature and one signed with the wrong secret.

**Should happen.** Both are refused and nothing changes.

**How the money is counted.** The price of that one order, however many forged events got in. Counted as business lost.

**Usual cause.** No check at all, a check skipped when the header or the secret is missing, or a failed check that is logged while the code goes on.

**Fix.** Check the signature on the raw bytes before parsing, and return 400 or 401 at once if it fails. If the secret is not set, refuse everything. Most frameworks parse JSON first, so this route needs the raw body. The exact rules are in [stripe.md](stripe.md) and [paystack.md](paystack.md).

**Not tested when** the app gives out no order number until it is paid, or refuses even a correct signature.
