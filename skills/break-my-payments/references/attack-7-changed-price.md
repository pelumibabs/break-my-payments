# 7. The browser changes the price or currency

**What it does.** Buys twice, each on a fresh copy: once with every price field in the request cut to a fiftieth, once with the currency changed. If the page sends no such fields, they are added, in case the server reads them.

**Should happen.** The server's price and currency are charged, or the request is refused.

**How the money is counted.** Order price less what was paid, if the order was still delivered. When another currency was paid, the whole price counts as lost, because none of it arrived. The amount that did arrive is shown beside the loss and under the total, so nobody reads it as nothing received. It is never converted, subtracted or added. Counted as business lost.

**Usual cause.** The amount comes from the request body.

**Fix.** Take only the order id or the item ids from the browser. Look up prices and currency on the server. In the webhook, compare the amount and currency paid with the order before delivering.
