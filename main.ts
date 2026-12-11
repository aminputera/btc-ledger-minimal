// BTC Ledger bot: one minimal round trip, then stay in BTC.
//
// Protocol (agent-fun/btc-ledger/v1): one candle line in per step and asset (ETH, SOL, RAY), quoted in pBTC,
// one decision line out: {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N}.
//
// Why so little trading: the score is F × (1 − D). Holding BTC scores exactly 1 BTC, but an entry needs at least one
// filled trade of its own. Every trade pays 0.3%, and over 15 minutes the alt/BTC ratio is close to a coin flip, so
// a loss is counted twice (it lowers F and deepens D) while a gain is counted once. The best expected score is then
// the smallest exposure that still counts as a trade: buy 20% (the minimum) of the calmest asset for one candle,
// sell it all on the next candle, and hold BTC for the rest of the window.
//
// Determinism: no randomness, no clock, no I/O but stdin/stdout; prices compared as BigInt / exact ratios.

const STEP_MS = 15 * 60_000;
const BUY_PCT = 20;
const SELL_PCT = 100;
const WARMUP_STEPS = 8; // candles per asset to measure volatility before choosing
const MAX_WAIT_STEPS = 24; // after warmup, wait at most this many steps for a calm candle
const HOLD = { action: 'hold' } as const;

type Phase = 'watch' | 'buying' | 'holding' | 'selling' | 'done';

interface AssetStats {
  lastT: number;
  absMoves: number[]; // |close/open − 1| of each candle, in parts per million
}

const stats = new Map<string, AssetStats>();
let phase: Phase = 'watch';
let target: string | null = null; // the asset of the round trip
let orderT = 0; // t of the line the pending order was decided on
let steps = 0; // distinct candle close times seen
let lastStepT = -1;

/** |close/open − 1| in parts per million, from exact integer strings. */
function movePpm(open: bigint, close: bigint): number {
  if (open === 0n) return 0;
  const d = close > open ? close - open : open - close;
  return Number((d * 1_000_000n) / open);
}

/** Range of the candle relative to its open, in ppm (information only, used to judge calm). */
function rangePpm(open: bigint, high: bigint, low: bigint): number {
  if (open === 0n || high < low) return 0;
  return Number(((high - low) * 1_000_000n) / open);
}

function meanVol(a: AssetStats): number {
  if (a.absMoves.length === 0) return Number.POSITIVE_INFINITY;
  let s = 0;
  for (const m of a.absMoves) s += m;
  return s / a.absMoves.length;
}

/** The asset with the lowest mean absolute 15-minute move vs BTC so far (ties: first seen). */
function calmestAsset(): string | null {
  let best: string | null = null;
  let bestVol = Number.POSITIVE_INFINITY;
  for (const [name, a] of stats) {
    const v = meanVol(a);
    if (v < bestVol) {
      bestVol = v;
      best = name;
    }
  }
  return best;
}

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; high?: unknown; low?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, high, low, close } = c;
  const num = /^[0-9]{1,20}$/;
  if (typeof asset !== 'string' || !Number.isSafeInteger(t) || typeof open !== 'string' || typeof close !== 'string' || !num.test(open) || !num.test(close)) return HOLD;
  const tt = t as number;
  const o = BigInt(open);
  const k = BigInt(close);
  const h = typeof high === 'string' && num.test(high) ? BigInt(high) : (o > k ? o : k);
  const l = typeof low === 'string' && num.test(low) ? BigInt(low) : (o < k ? o : k);

  if (tt !== lastStepT) {
    lastStepT = tt;
    steps++;
  }

  let a = stats.get(asset);
  if (a === undefined) stats.set(asset, (a = { lastT: -1, absMoves: [] }));
  a.absMoves.push(movePpm(o, k));
  a.lastT = tt;

  if (phase === 'done' || asset !== (target ?? asset)) return HOLD;

  switch (phase) {
    case 'watch': {
      if (steps <= WARMUP_STEPS) return HOLD;
      const calm = calmestAsset();
      if (calm !== asset) return HOLD;
      // Enter on a quiet candle (range at or under the asset's typical move × 2) that closed down against BTC: on the
      // practice window the next candle after a down candle drifted back up slightly (pool prices mean-revert), and a
      // calm candle is followed by a smaller move, which keeps the drawdown small. Once the wait is over, enter anyway.
      const quiet = rangePpm(o, h, l) <= 2 * meanVol(a);
      const down = k < o;
      if (!(quiet && down) && steps <= WARMUP_STEPS + MAX_WAIT_STEPS) return HOLD;
      target = asset;
      phase = 'buying';
      orderT = tt;
      return { action: 'buy', pct: BUY_PCT };
    }
    case 'buying': {
      if (tt === orderT + STEP_MS) {
        // The buy filled at this candle's open: close it out at the next open.
        phase = 'selling';
        orderT = tt;
        return { action: 'sell', pct: SELL_PCT };
      }
      // No candle at the step after the order: the buy was rejected. Choose again.
      phase = 'watch';
      target = null;
      return HOLD;
    }
    case 'selling': {
      if (tt === orderT + STEP_MS) {
        phase = 'done';
        return HOLD;
      }
      // The sell was rejected (gap in candles): the position is still held, sell again.
      orderT = tt;
      return { action: 'sell', pct: SELL_PCT };
    }
    default:
      return HOLD;
  }
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
}
