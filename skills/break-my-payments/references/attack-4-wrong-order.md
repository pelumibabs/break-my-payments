# 4. Webhooks in the wrong order

**What it does.** Pays, refunds the whole payment, then delivers the refund event before the payment event. It first does the same in the right order, to learn how the order should end.

**Should happen.** The same final state either way.

**How the money is counted.** If the order ends as paid although all the money went back, the price of the order counts as business lost. Any other wrong ending is a bug with no amount.

**Usual cause.** Each event overwrites the status, so the last to arrive wins.

**Fix.** Store what each event says (paid, amount refunded) and work out the status from all of it. A refunded order never goes back to paid and is not delivered. Do not sort by the event's time.

**Not tested when** the app ignores refund events even in the right order.
