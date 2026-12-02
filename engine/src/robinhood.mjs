// Official Robinhood stock-token registry and quotes (public, no key).
import { config, CHAIN_ID } from "./config.mjs";
import { tx } from "./db.mjs";

async function getJson(url, fetchImpl = fetch) {
  const r = await fetchImpl(url, { signal: AbortSignal.timeout(15000), headers: { accept: "application/json" } });
  if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
  return r.json();
}

const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : null; };

export function parseAssets(json) {
  const out = [];
  for (const a of json.assets || []) {
    const dep = (a.deployments || []).find((d) => Number(d.chainId) === CHAIN_ID);
    if (!dep?.contractAddress || !a.tokenSymbol) continue;
    out.push({
      symbol: a.tokenSymbol, name: (a.tokenName || "").replace(/\s*•\s*Robinhood Token$/, ""),
      address: dep.contractAddress.toLowerCase(), multiplier: num(a.currentMultiplier) ?? 1,
      status: a.status || "", logo: a.logoUrl || "", isin: a.isin || "",
    });
  }
  return out;
}

export function parseQuotes(json) {
  return (json.quotes || []).filter((q) => q.tokenSymbol).map((q) => ({
    symbol: q.tokenSymbol, bid: num(q.bid), ask: num(q.ask), tokenBid: num(q.tokenBid), tokenAsk: num(q.tokenAsk),
    halt: q.isTradingHalt ? 1 : 0, volume: num(q.dailyTradingVolume), dayHigh: num(q.dailyHigh), dayLow: num(q.dailyLow),
    generated: Date.parse(q.generatedAt) || null,
  }));
}

export async function syncAssets(ctx) {
  const assets = parseAssets(await getJson(`${config.rhApi}/assets`, ctx.fetch));
  if (!assets.length) throw new Error("asset registry returned no stock tokens");
  const now = Date.now();
  const up = ctx.db.prepare(`INSERT INTO assets (symbol, name, address, multiplier, status, logo, isin, updated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(symbol) DO UPDATE SET name = excluded.name, address = excluded.address,
    multiplier = excluded.multiplier, status = excluded.status, logo = excluded.logo, isin = excluded.isin, updated = excluded.updated`);
  tx(ctx.db, () => { for (const a of assets) up.run(a.symbol, a.name, a.address, a.multiplier, a.status, a.logo, a.isin, now); });
  return assets.length;
}

export async function syncQuotes(ctx) {
  const quotes = parseQuotes(await getJson(`${config.rhApi}/prices`, ctx.fetch));
  const now = Date.now();
  const up = ctx.db.prepare(`INSERT INTO quotes (symbol, bid, ask, token_bid, token_ask, halt, volume, day_high, day_low, generated, fetched)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(symbol) DO UPDATE SET bid = excluded.bid, ask = excluded.ask,
    token_bid = excluded.token_bid, token_ask = excluded.token_ask, halt = excluded.halt, volume = excluded.volume,
    day_high = excluded.day_high, day_low = excluded.day_low, generated = excluded.generated, fetched = excluded.fetched`);
  tx(ctx.db, () => {
    for (const q of quotes) up.run(q.symbol, q.bid, q.ask, q.tokenBid, q.tokenAsk, q.halt, q.volume, q.dayHigh, q.dayLow, q.generated, now);
  });
  ctx.quotesFetched = now;
  return quotes.length;
}

export const MAX_SPREAD = 0.02;

// Per-token mid price from the official quote (multiplier-adjusted, comparable to on-chain token prices).
export function tokenMid(q) {
  if (!q || q.halt) return null;
  if (!(q.token_bid > 0 && q.token_ask > 0)) return null;
  const mid = (q.token_bid + q.token_ask) / 2;
  // placeholder quotes (e.g. bid 23 / ask 46 with zero volume) are not a price
  if ((q.token_ask - q.token_bid) / mid > MAX_SPREAD) return null;
  return mid;
}
