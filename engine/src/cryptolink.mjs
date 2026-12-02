// Crypto link engine: ETH on chain, and how tightly each stock token moves with it.
// Beta and correlation come from 30-minute on-chain VWAP returns over the last 7 days (one SQL aggregation each).
import { ethUsdAt, median } from "./pricing.mjs";
import { status } from "./calendar.mjs";

const sec = (ms) => Math.floor(ms / 1000);
const STEP = 1800, DAYS = 7;

export function betaOf(xs, ys) {
  const pairs = xs.map((x, i) => [x, ys[i]]).filter(([x, y]) => x != null && y != null && Number.isFinite(x) && Number.isFinite(y));
  if (pairs.length < 24) return null;
  const n = pairs.length, mx = pairs.reduce((a, p) => a + p[0], 0) / n, my = pairs.reduce((a, p) => a + p[1], 0) / n;
  let cov = 0, vx = 0, vy = 0;
  for (const [x, y] of pairs) { cov += (x - mx) * (y - my); vx += (x - mx) ** 2; vy += (y - my) ** 2; }
  if (!vx || !vy) return null;
  return { beta: cov / vx, corr: cov / Math.sqrt(vx * vy), samples: n };
}

// bucket -> price map, dropping buckets far from the series median (junk pools)
function bucketsOf(rows) {
  const med = median(rows.map((r) => r.p));
  const m = new Map();
  for (const r of rows) if (med && Math.abs(r.p / med - 1) < 0.35) m.set(r.b, r.p);
  return m;
}
const returns = (m, b0, n) => {
  const out = [];
  for (let i = 1; i <= n; i++) { const a = m.get(b0 + i - 1), b = m.get(b0 + i); out.push(a && b ? b / a - 1 : null); }
  return out;
};

let cache = { at: 0, val: null };
export function cryptoLink(ctx, now = Date.now(), { maxAgeMs = 10 * 60_000 } = {}) {
  if (cache.val && now - cache.at < maxAgeMs) return cache.val;
  const { db } = ctx;
  const t = sec(now), from = t - DAYS * 86400;
  const b0 = Math.floor(from / STEP), n = Math.floor(t / STEP) - b0;
  const st = status(now);
  const ref = st.phase === "trading" ? st.previous : st.cycle;
  const ethNow = ethUsdAt(db, t), eth24 = ethUsdAt(db, t - 86400);
  const ethAtClose = ref ? ethUsdAt(db, sec(ref.close)) : null;
  const ethAtOpen = ref && st.phase === "trading" ? ethUsdAt(db, sec(ref.open)) : null;

  const eth = bucketsOf(db.prepare(`SELECT CAST(ts / ${STEP} AS INTEGER) b, SUM(price * usd) / SUM(usd) p FROM eth_usd
    WHERE ts > ? AND usd >= 1 AND price BETWEEN 100 AND 100000 GROUP BY b`).all(from));
  const ethRet = returns(eth, b0, n);

  const top = db.prepare("SELECT symbol, SUM(usd) v FROM swaps WHERE ts > ? GROUP BY symbol ORDER BY v DESC LIMIT 30").all(from);
  const q = db.prepare(`SELECT CAST(ts / ${STEP} AS INTEGER) b, SUM(price * usd) / SUM(usd) p FROM swaps WHERE symbol = ? AND ts > ? AND usd >= 1 GROUP BY b`);
  const stocks = [];
  for (const { symbol, v } of top) {
    const r = betaOf(ethRet, returns(bucketsOf(q.all(symbol, from)), b0, n));
    if (r) stocks.push({ symbol, volume7dUsd: Math.round(v), beta: Math.round(r.beta * 100) / 100, corr: Math.round(r.corr * 100) / 100, samples: r.samples });
  }
  stocks.sort((a, b) => b.corr - a.corr);
  const pct = (a, b) => (a && b ? Math.round((a / b - 1) * 1e4) / 100 : null);
  cache = {
    at: now,
    val: {
      eth: { price: ethNow, change24hPct: pct(ethNow, eth24), sinceClosePct: pct(st.phase === "trading" ? ethAtOpen : ethNow, ethAtClose),
        refCycle: ref?.id ?? null, refLabel: st.phase === "trading" ? "last weekend, close to open" : "since Friday close" },
      window: "7 days of 30-minute returns", stocks,
    },
  };
  return cache.val;
}
