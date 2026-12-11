// Equal-weight early buyer for the pump.fun paper replay.
//
// How the wire works, as I read it from the kit SDK: the harness opens with a
// hello message carrying the run's caps (how many position slots may be open
// at once, the largest share of a curve's real SOL reserve one reply may
// spend, how many orders one reply may hold), the starting capital and the
// fill latency in slots. After that each batch delivers one slot's worth of
// chain events (creates, trades, completions) plus the fills of orders sent
// earlier, and the bot answers every batch with a list of orders. Orders
// decided on slot s fill at slot s + latency_slots, so a buy is priced a
// couple of slots after the decision, not at the price just seen.
//
// Strategy, deliberately plain: watch every coin from its CreateEvent, and
// the first time the per-reply size cap for that coin reaches a meaningful
// floor, spend a fixed equal-weight stake on it (capped by that size cap)
// and hold. No selling: the replay itself closes a position when its curve
// completes and flattens whatever is left at the end, which also keeps the
// round-trip accounting simple. One decision per coin, ever: a coin is
// either bought on the first batch where it qualifies and a position slot,
// an orders slot and the cash are all available, or it is dropped for good.
// That one-shot rule is what keeps the bot deterministic and stops a single
// hot coin from eating the whole book through repeated top-ups.
//
// Slippage tolerance is left fully open. With a two-slot latency on a fresh
// bonding curve the price can move a lot before the fill, and a tight
// tolerance would turn most early buys into rejections; the point of this
// entry is broad early exposure at equal weight, not price precision.

import { LAMPORTS_PER_SOL, type Batch, type BotState, type BuyInput } from './vendor/makefun-bot.ts';

/** Fixed stake per coin: 0.05 SOL of the 10 SOL paper capital. */
const STAKE_LAMPORTS = LAMPORTS_PER_SOL / 20n;
/**
 * Smallest buy worth placing: 0.01 SOL. Two reasons. First, the guardrails
 * only count a round trip of at least 0.01 SOL toward the 20-coin minimum,
 * so a smaller buy spends cash and occupies one of the few position slots
 * without ever counting. Second, a fresh curve holds no real SOL, so its
 * size cap starts at zero and only grows as other traders buy in; waiting
 * for the cap to reach this floor means the coin has at least some real
 * demand behind it before we commit a slot. (First version used a 0.005 SOL
 * floor; local grading showed most fills landing under 0.01 SOL and not
 * counting, which is what prompted raising it to the guardrail minimum.)
 */
const MIN_BUY_LAMPORTS = LAMPORTS_PER_SOL / 100n;
/** Accept any price movement during the latency window (see header). */
const MAX_SLIPPAGE_BPS = 10_000;

export interface EqualWeightBot {
  onBatch(state: BotState, batch: Batch): BuyInput[];
}

export function createEqualWeightBot(): EqualWeightBot {
  // Coins seen at creation and not yet decided. Insertion order is the order
  // their CreateEvents arrived, which is also the order we prefer them in.
  const watchlist = new Set<string>();

  return {
    onBatch(state, batch) {
      const caps = state.hello.caps;
      const fee = state.txFeeLamports();
      // Cash and position slots still free once in-flight orders are counted.
      let cashLeft = state.freeCashLamports();
      let slotsLeft = caps.max_open_positions - state.committedPositionCount();
      const orders: BuyInput[] = [];
      const checkedThisBatch = new Set<string>();

      for (const event of batch.events) {
        if (event.event === 'CreateEvent') watchlist.add(event.mint);
        if (!watchlist.has(event.mint) || checkedThisBatch.has(event.mint)) continue;
        checkedThisBatch.add(event.mint);

        const curve = state.curves.get(event.mint);
        if (curve === undefined || curve.complete) {
          // Completed before it ever qualified: nothing left to buy.
          watchlist.delete(event.mint);
          continue;
        }
        const sizeCap = state.maxBuyLamports(event.mint);
        if (sizeCap < MIN_BUY_LAMPORTS) continue; // too early; check again next batch

        // First qualifying batch: decide now, one way or the other.
        watchlist.delete(event.mint);
        if (state.positions.has(event.mint)) continue;
        const amount = sizeCap < STAKE_LAMPORTS ? sizeCap : STAKE_LAMPORTS;
        if (orders.length >= caps.max_orders_per_batch) continue;
        if (slotsLeft <= 0) continue;
        if (cashLeft < amount + fee) continue;

        orders.push({
          side: 'buy',
          mint: event.mint,
          quote_lamports: amount,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
        cashLeft -= amount + fee;
        slotsLeft -= 1;
      }
      return orders;
    },
  };
}
