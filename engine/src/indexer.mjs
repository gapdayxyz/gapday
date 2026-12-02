// Discovers Uniswap v4 pools that trade stock tokens against USDG or ETH, and indexes their swaps.
import { POOL_MANAGER, USDG, ETH, QUOTES } from "./config.mjs";
import { EV, getLogsSplit, blockTs, interpTs, blockAtTs } from "./chain.mjs";
import { meta, tx } from "./db.mjs";
import { swapPrice, ethUsdAt } from "./pricing.mjs";

const SCAN_CHUNK = 10_000_000n;
const STEP = 8000n; // ~15 min of blocks, ~5k chain-wide v4 swaps
const PAR = 4;

export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

export function loadPools(ctx) {
  ctx.pools = new Map();
  for (const p of ctx.db.prepare("SELECT * FROM pools").all()) {
    ctx.pools.set(p.id, { symbol: p.symbol, quote: p.quote, stockIs0: !!p.stock_is0 });
  }
  return ctx.pools.size;
}

export async function discoverPools(ctx, log = () => {}) {
  const { pub, db } = ctx;
  const assets = db.prepare("SELECT symbol, address FROM assets").all();
  if (!assets.length) return 0;
  const bySym = new Map(assets.map((a) => [a.address.toLowerCase(), a.symbol]));
  const addrs = [...bySym.keys()];
  const sig = addrs.slice().sort().join(",");
  if (meta.get(db, "pools_assets") !== sig) { meta.set(db, "pools_scanned", "0"); meta.set(db, "pools_assets", sig); }

  const head = await pub.getBlockNumber();
  let from = BigInt(meta.get(db, "pools_scanned") || "0");
  // The RPC allows a 10M-block range only with one value per topic (OR-lists drop it to 100k blocks),
  // so: every pool with USDG on either side, plus one ETH query per stock. Non-stock pools are filtered below.
  const filters = [
    { currency0: USDG },
    { currency1: USDG },
    ...addrs.map((a) => ({ currency0: ETH, currency1: a })),
  ];
  const ins = db.prepare(`INSERT OR IGNORE INTO pools (id, symbol, quote, stock_is0, fee, tick_spacing, hooks, block)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  let added = 0, firstNew = Infinity;
  while (from <= head) {
    const to = from + SCAN_CHUNK - 1n > head ? head : from + SCAN_CHUNK - 1n;
    const found = (await mapLimit(filters, 8, (args) =>
      getLogsSplit(pub, { address: POOL_MANAGER, event: EV.Initialize, args }, from, to))).flat();
    tx(db, () => {
      for (const l of found) {
        const c0 = l.args.currency0.toLowerCase(), c1 = l.args.currency1.toLowerCase();
        let symbol, quote, stockIs0;
        if (c0 === ETH && c1 === USDG) { symbol = "ETH"; quote = USDG; stockIs0 = 1; }
        else if (bySym.has(c0) && QUOTES[c1]) { symbol = bySym.get(c0); quote = c1; stockIs0 = 1; }
        else if (bySym.has(c1) && QUOTES[c0]) { symbol = bySym.get(c1); quote = c0; stockIs0 = 0; }
        else continue;
        const ch = Number(ins.run(l.args.id, symbol, quote, stockIs0, Number(l.args.fee), Number(l.args.tickSpacing),
          l.args.hooks.toLowerCase(), Number(l.blockNumber)).changes);
        if (ch) { added += ch; firstNew = Math.min(firstNew, Number(l.blockNumber)); }
      }
      meta.set(db, "pools_scanned", String(to + 1n));
    });
    from = to + 1n;
  }
  loadPools(ctx);
  if (added) {
    log(`pools: +${added} (tracking ${ctx.pools.size})`);
    // swaps in these pools between their creation and now were skipped (pool unknown then): rewind to pick them up.
    // Swap rows are INSERT OR IGNORE, so re-reading a range is harmless.
    const next = meta.get(db, "swaps_next");
    if (next && Number.isFinite(firstNew) && firstNew < Number(next)) {
      // at most ~30 h back: a pool found by a full rescan may be months old, and that history isn't worth re-reading.
      // Applied by syncSwaps between runs, so a sync in progress can't overwrite it.
      const to = Math.max(firstNew, Number(next) - 1_000_000);
      const pend = Number(meta.get(db, "pending_rewind") || Infinity);
      meta.set(db, "pending_rewind", String(Math.min(pend, to)));
      log(`index will rewind to block ${to} for the new pools`);
    }
  }
  return added;
}

async function fetchRange(ctx, a, b) {
  const [logs, ta, tb] = await Promise.all([
    getLogsSplit(ctx.pub, { address: POOL_MANAGER, event: EV.Swap }, a, b),
    blockTs(ctx.pub, a), blockTs(ctx.pub, b),
  ]);
  return { a, b, ta, tb, logs: logs.filter((l) => ctx.pools.has(l.args.id)) };
}

// Converts raw swap logs into rows. ETH/USDG swaps are stored first so ETH-quoted stock swaps can be priced in USD.
export function storeSwaps(db, pools, ranges) {
  const insEth = db.prepare("INSERT OR IGNORE INTO eth_usd (block, log_index, ts, price, usd) VALUES (?, ?, ?, ?, ?)");
  const insSwap = db.prepare(`INSERT OR IGNORE INTO swaps (block, log_index, pool, symbol, ts, price, usd, side, tx)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const items = [];
  for (const r of ranges) for (const l of r.logs) {
    items.push({ l, p: pools.get(l.args.id), ts: interpTs(r.a, r.ta, r.b, r.tb, l.blockNumber) });
  }
  let stored = 0;
  for (const pass of ["ETH", "STOCK"]) {
    for (const { l, p, ts } of items) {
      if ((p.symbol === "ETH") !== (pass === "ETH")) continue;
      const q = QUOTES[p.quote];
      const quoteRaw = p.stockIs0 ? l.args.amount1 : l.args.amount0;
      const baseRaw = p.stockIs0 ? l.args.amount0 : l.args.amount1;
      const quoteAmt = Math.abs(Number(quoteRaw)) / 10 ** q.decimals;
      const px = swapPrice(l.args.sqrtPriceX96, p.stockIs0, q.decimals);
      if (px == null) continue;
      if (pass === "ETH") { insEth.run(Number(l.blockNumber), l.logIndex, ts, px, quoteAmt); continue; }
      let price = px, usd = quoteAmt;
      if (p.quote === ETH) {
        const e = ethUsdAt(db, ts);
        if (!e) continue;
        price = px * e; usd = quoteAmt * e;
      }
      if (usd < 0.5) continue;
      // v4 deltas are from the swapper's side: receiving the stock token (positive) is a buy.
      const side = baseRaw > 0n ? "buy" : "sell";
      stored += Number(insSwap.run(Number(l.blockNumber), l.logIndex, l.args.id, p.symbol, ts, price, usd, side, l.transactionHash).changes);
    }
  }
  return stored;
}

export async function initIndexStart(ctx, days) {
  if (meta.get(ctx.db, "swaps_next")) return;
  const start = await blockAtTs(ctx.pub, Math.floor(Date.now() / 1000) - days * 86400);
  meta.set(ctx.db, "swaps_next", String(start));
}

// Indexes forward from the saved block to the chain head (minus 2 for safety). Safe to call repeatedly.
export async function syncSwaps(ctx, log = () => {}) {
  if (ctx.syncing) return 0;
  ctx.syncing = true;
  let total = 0;
  try {
    const pend = meta.get(ctx.db, "pending_rewind");
    if (pend) {
      if (Number(pend) < Number(meta.get(ctx.db, "swaps_next"))) { meta.set(ctx.db, "swaps_next", pend); ctx.rewinding = true; }
      ctx.db.prepare("DELETE FROM meta WHERE k = 'pending_rewind'").run();
    }
    const head = (await ctx.pub.getBlockNumber()) - 2n;
    let from = BigInt(meta.get(ctx.db, "swaps_next"));
    const startedLag = head - from;
    while (from <= head) {
      const ranges = [];
      for (let i = 0; i < PAR && from <= head; i++) {
        const to = from + STEP - 1n > head ? head : from + STEP - 1n;
        ranges.push([from, to]);
        from = to + 1n;
      }
      const results = await Promise.all(ranges.map(([a, b]) => fetchRange(ctx, a, b)));
      total += tx(ctx.db, () => {
        const n = storeSwaps(ctx.db, ctx.pools, results);
        meta.set(ctx.db, "swaps_next", String(from));
        return n;
      });
      const last = results.at(-1);
      ctx.indexed = { block: Number(last.b), ts: last.tb };
      if (from > head) { ctx.liveAt = Date.now(); ctx.rewinding = false; }
      if (startedLag > STEP * 20n) log(`backfill ${(100 - (Number(head - from) / Number(startedLag)) * 100).toFixed(1)}% · +${total} swaps`);
    }
  } finally {
    ctx.syncing = false;
  }
  return total;
}

// Fills older history backwards (below the first indexed block) without touching the live pointer.
export async function backfillOlder(ctx, days, log = () => {}) {
  if (ctx.backfilling) return 0;
  ctx.backfilling = true;
  let total = 0;
  try {
    const target = await blockAtTs(ctx.pub, Math.floor(Date.now() / 1000) - days * 86400);
    let first = BigInt(meta.get(ctx.db, "swaps_first") || ctx.db.prepare("SELECT MIN(block) b FROM swaps").get().b || meta.get(ctx.db, "swaps_next"));
    if (target >= first) return 0;
    const span = Number(first - target);
    let failures = 0;
    while (first > target) {
      // one range at a time with a pause: the public RPC rate-limits, and the live indexer must keep priority
      const lo = first - STEP < target ? target : first - STEP;
      const ranges = [[lo, first - 1n]];
      let results;
      try {
        results = await Promise.all(ranges.map(([a, b]) => fetchRange(ctx, a, b)));
        failures = 0;
      } catch (e) {
        if (++failures > 20) throw e;
        const wait = Math.min(120_000, 5000 * failures);
        log(`history backfill paused ${wait / 1000}s (${e.details || e.shortMessage || e.message})`);
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      await new Promise((r) => setTimeout(r, 400));
      const lowest = ranges.at(-1)[0];
      total += tx(ctx.db, () => {
        // ETH/USD rows must exist before ETH-quoted stock swaps are priced, so store oldest-first
        const n = storeSwaps(ctx.db, ctx.pools, results.slice().reverse());
        meta.set(ctx.db, "swaps_first", String(lowest));
        return n;
      });
      first = lowest;
      log(`history backfill ${(100 - (Number(first - target) / span) * 100).toFixed(1)}% · +${total} swaps`);
    }
  } finally {
    ctx.backfilling = false;
  }
  return total;
}

export function pruneOld(db, days = 45) {
  const cut = Math.floor(Date.now() / 1000) - days * 86400;
  db.prepare("DELETE FROM swaps WHERE ts < ?").run(cut);
  db.prepare("DELETE FROM eth_usd WHERE ts < ?").run(cut);
}
