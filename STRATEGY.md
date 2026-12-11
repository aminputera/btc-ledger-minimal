# Strategy: one minimal round trip, then BTC

The score is `F × (1 − D)`: the final BTC times one minus the worst drawdown. Holding BTC alone keeps exactly 1 BTC,
but an entry needs at least one filled trade. Every trade pays a 0.3% fee. Over 15 minutes the ETH, SOL and RAY
prices quoted in BTC move about as often up as down. A loss is counted twice: it lowers `F` and it deepens `D`.
A gain is counted only once. So the bot trades as little as the rules allow.

## How the bot decides

1. **Warm up (8 steps).** It holds and measures each asset's mean absolute candle move against BTC (`|close/open − 1|`).
2. **Choose the calmest asset.** The asset with the smallest mean move has the smallest expected price swing while
   the bot holds it.
3. **Enter on a quiet down candle.** On that asset's line it buys 20% of total holdings (the minimum size) when the
   candle closed down against BTC and its high−low range is at most 2× the asset's mean move. On the practice
   window the next candle after a down candle drifted back up slightly. If no such candle comes within 24 steps
   after the warm-up, it enters on the next line of the calmest asset anyway.
4. **Exit after one candle.** The buy fills at the next candle's open. On that candle's line the bot sells 100%,
   which fills at the following open. Exposure is one 15-minute candle on 20% of holdings.
5. **Hold BTC for the rest of the window.** After the round trip there are no positions, so the equity curve is flat
   and no further drawdown can occur.

## Edge cases

- **Rejected buy.** A buy whose asset has no candle at the next step does not fill. The bot sees the gap in `t` and
  chooses again.
- **Rejected sell.** If a sell cannot fill (a gap in candles), the bot sends the sell again on the asset's next line.
  Any position left at the end is sold by the replay at its latest close.
- **Determinism.** The bot uses no randomness and no clock. Prices are parsed as exact integers (`BigInt`), so both
  runs give the same answers on every line.

## Practice result

Graded on the practice window (2026-12-01 to 2026-12-04, 288 steps): 2 trades in ETH, final BTC 0.998228, worst
drawdown 0.1771%, score 0.996460 BTC. The candle-momentum baseline scored 0.620892 BTC on the same data.
