// On-chain price math: pool sqrtPrice -> USD per stock token, robust VWAP, confidence.
import { STOCK_DECIMALS } from "./config.mjs";

// Price of the base asset (stock token, or ETH for ETH/USDG pools) in quote units.
// v4 sqrtPriceX96 encodes currency1 per currency0 in raw units.
export function swapPrice(sqrtPriceX96, baseIs0, quoteDecimals, baseDecimals = STOCK_DECIMALS) {
  const r = Number(sqrtPriceX96) / 2 ** 96;
  const p = r * r;
  if (!(p > 0) || !Number.isFinite(p)) return null;
  const scale = 10 ** (baseDecimals - quoteDecimals);
  const v = baseIs0 ? p * scale : scale / p;
  return Number.isFinite(v) && v > 0 ? v : null;
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export { median };

// Volume-weighted price after dropping outliers (beyond 3 scaled MADs, min 0.2% band) when there are enough trades.
export function robustVwap(rows) {
  if (!rows.length) return null;
  let keep = rows;
  if (rows.length >= 5) {
    const med = median(rows.map((r) => r.price));
    const mad = median(rows.map((r) => Math.abs(r.price - med)));
    const band = Math.max(3 * 1.4826 * mad, med * 0.002);
    keep = rows.filter((r) => Math.abs(r.price - med) <= band);
  }
  let pv = 0, v = 0;
  for (const r of keep) { const w = Math.max(r.usd, 1e-9); pv += r.price * w; v += w; }
  return { price: pv / v, n: keep.length, usd: keep.reduce((a, r) => a + r.usd, 0), dropped: rows.length - keep.length };
}

export function confidenceOf(n, usd, ageSec) {
  if (n >= 10 && usd >= 5000 && ageSec <= 1800) return "high";
  if (n >= 3 && usd >= 500 && ageSec <= 7200) return "medium";
  return "low";
}

const WINDOWS = [900, 3600, 6 * 3600];

// Chain price of a stock token at time `ts` (seconds): VWAP of swaps in the trailing window, widening when quiet.
// `anchor` (a trusted price) filters out junk pools quoting far away from it.
export function chainPriceAt(db, symbol, ts, { anchor = null, window = null, band = 0.2 } = {}) {
  const q = db.prepare("SELECT price, usd, ts FROM swaps WHERE symbol = ? AND ts > ? AND ts <= ? AND usd >= 1");
  for (const w of window ? [window] : WINDOWS) {
    const raw = q.all(symbol, ts - w, ts);
    if (!raw.length) continue;
    const rows = anchor ? raw.filter((r) => Math.abs(r.price / anchor - 1) <= band) : raw;
    if (rows.length) {
      const v = robustVwap(rows);
      const last = Math.max(...rows.map((r) => r.ts));
      return { ...v, lastTs: last, window: w, confidence: confidenceOf(v.n, v.usd, ts - last) };
    }
    // Every trade sits outside the band: either junk pools, or a real move bigger than the band.
    // A real move shows up as several trades agreeing with each other, so accept that, flagged low confidence.
    if (raw.length >= 3) {
      const med = median(raw.map((r) => r.price));
      const agree = raw.filter((r) => Math.abs(r.price / med - 1) <= 0.03);
      if (agree.length >= 3 && agree.length >= (raw.length * 2) / 3) {
        const v = robustVwap(agree);
        const last = Math.max(...agree.map((r) => r.ts));
        return { ...v, lastTs: last, window: w, confidence: "low", outOfBand: true };
      }
    }
  }
  return null;
}

// ETH/USD from ETH/USDG pools on chain (used to price ETH-quoted stock pools).
export function ethUsdAt(db, ts) {
  const rows = db.prepare("SELECT price, usd FROM eth_usd WHERE ts > ? AND ts <= ? AND price BETWEEN 100 AND 100000 AND usd >= 1")
    .all(ts - 1800, ts);
  if (rows.length) return robustVwap(rows).price;
  return db.prepare("SELECT price FROM eth_usd WHERE ts <= ? AND ts > ? AND price BETWEEN 100 AND 100000 ORDER BY ts DESC LIMIT 1")
    .get(ts, ts - 6 * 3600)?.price
    ?? db.prepare("SELECT price FROM eth_usd WHERE ts > ? AND ts <= ? AND price BETWEEN 100 AND 100000 ORDER BY ts ASC LIMIT 1").get(ts, ts + 3600)?.price
    ?? null;
}
