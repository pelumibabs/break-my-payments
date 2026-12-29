# 3. The same webhook three times, twice at once

**What it does.** One real payment, then the same signed event twice at once and once more after.

**Should happen.** The order is delivered once.

**How the money is counted.** Each extra delivery at the price of the order. Counted as business lost.

**Usual cause.** The handler delivers every time, or checks "already done?" in one step and marks it done in another, so two at once both get through.

**Fix.** Save the event id in a table with a unique index, in the same transaction as the delivery. If the insert fails, answer 200 and stop. Also make the delivery itself possible only once per order, because two different events can describe one payment. Paystack events have no id of their own: use the event name with the transaction or refund reference.
