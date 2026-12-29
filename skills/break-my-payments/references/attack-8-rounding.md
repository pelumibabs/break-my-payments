# 8. A split or a price that does not round cleanly

**What it does.** Two halves, each on a fresh copy.

- **Split:** makes one ordinary purchase and adds up the parts the app recorded.
- **Price:** buys something at a price such as 19.99 and looks at what the provider was asked to charge.

If the app has only one of them, the other is reported as not tested.

**Should happen.** The parts add up to the total, and 19.99 is charged as 19.99.

**How the money is counted.** The difference, for each half. Counted as business lost when too little is charged or the parts do not match. Counted as customers overcharged when the price is rounded up, or when customers pay the parts and pay too much.

**Usual cause.** Each part is rounded by itself: three thirds of 50.00 become 3 x 16.67 = 50.01. Or a price is kept as a decimal number and cut to whole cents: `int(19.99 * 100)` is 1998, because 19.99 * 100 is 1998.9999999999998.

**Fix.** Keep money in whole smallest units, or in a decimal type. If a price must be converted, round to the nearest unit. For a split, round every part down, then give the units left over to the parts one at a time, in a fixed order. The same goes for percentages, discounts and tax over several lines.

**Choose the prices with care.** Only one total is tried for each half. Pick a purchase that does not divide evenly for the split, and a price such as 19.99 for the rounding.
