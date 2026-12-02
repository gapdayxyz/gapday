// Signals engine: on-chain events worth a look, detected every ~30 s and kept for 7 days.
//  spike       hour volume >= 3x the stock's average hour over the previous day (and >= $2k)
//  whale       single trade >= max($5k, 10x the stock's average trade size over the day)
//  momentum    chain price moved >= 1.5% in the last hour (medium/high confidence only)
//  dislocation chain price >= 1% off the official quote (markets open) or >= 2% off Friday close (weekend)
import { chainPriceAt } from "./pricing.mjs";
import { board } from "./cycles.mjs";
import { status } from "./calendar.mjs";

const sec = (ms) => Math.floor(ms / 1000);

export function ensureSignalTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS signals (
    key TEXT PRIMARY KEY, type TEXT, symbol TEXT, at INTEGER, severity INTEGER, title TEXT, detail TEXT);
    CREATE INDEX IF NOT EXISTS signals_at ON signals(at);`);
}

export function detectSignals(ctx, now = Date.now()) {
  const { db } = ctx;
  ensureSignalTable(db);
  const t = sec(now), hour = Math.floor(t / 3600);
  const found = [];
  const add = (type, symbol, severity, title, detail, keyExtra = hour) =>
    found.push({ key: `${type}:${symbol}:${keyExtra}`, type, symbol, at: now, severity, title, detail });
  const addKeyed = (key, type, symbol, severity, title, detail) => found.push({ key, type, symbol, at: now, severity, title, detail });

  const vol = db.prepare(`SELECT symbol,
      SUM(CASE WHEN ts > ? THEN usd ELSE 0 END) h1, SUM(CASE WHEN ts <= ? THEN usd ELSE 0 END) prev,
      COUNT(*) n, SUM(usd) total FROM swaps WHERE ts > ? AND usd >= 1 GROUP BY symbol`).all(t - 3600, t - 3600, t - 86400);
  const avgTrade = new Map(vol.map((v) => [v.symbol, v.total / Math.max(1, v.n)]));
  for (const v of vol) {
    const avgHour = v.prev / 23;
    if (v.h1 >= 2000 && avgHour > 0 && v.h1 >= 3 * avgHour) {
      const x = v.h1 / avgHour;
      add("spike", v.symbol, x >= 8 ? 3 : x >= 5 ? 2 : 1, `${v.symbol} volume ${x.toFixed(1)}× its usual hour`, { hourUsd: Math.round(v.h1), avgHourUsd: Math.round(avgHour), ratio: Math.round(x * 10) / 10 });
    }
  }

  for (const w of db.prepare("SELECT symbol, usd, side, ts, price, tx, block, log_index FROM swaps WHERE ts > ? AND usd >= 5000 ORDER BY usd DESC LIMIT 40").all(t - 7200)) {
    const avg = avgTrade.get(w.symbol) || 0;
    if (w.usd < Math.max(5000, 10 * avg)) continue;
    add("whale", w.symbol, w.usd >= 50000 ? 3 : w.usd >= 15000 ? 2 : 1, `${w.symbol} ${w.side === "buy" ? "bought" : "sold"} $${Math.round(w.usd).toLocaleString("en-US")} in one trade`,
      { usd: Math.round(w.usd), side: w.side, price: w.price, tx: w.tx, at: w.ts * 1000 }, `${w.block}-${w.log_index}`);
  }

  const b = board(ctx, now);
  const gapKey = b.phase === "trading" ? `day${Math.floor(t / 86400)}` : status(now).cycle.id;
  for (const s of b.stocks) {
    if (!s.chain || s.chain.confidence === "low") continue;
    const before = chainPriceAt(db, s.symbol, t - 3600, { anchor: s.chain.price, window: 900 });
    if (before) {
      const ch = (s.chain.price / before.price - 1) * 100;
      if (Math.abs(ch) >= 1.5) addKeyed(`momentum:${s.symbol}:${Math.floor(t / 10800)}`, "momentum", s.symbol, Math.abs(ch) >= 4 ? 3 : Math.abs(ch) >= 2.5 ? 2 : 1, `${s.symbol} ${ch > 0 ? "up" : "down"} ${Math.abs(ch).toFixed(2)}% on chain in an hour`, { changePct: Math.round(ch * 100) / 100 });
    }
    const m = b.phase === "trading" ? s.premiumPct : s.gapPct, lim = b.phase === "trading" ? 1 : 2;
    if (m != null && Math.abs(m) >= lim && Math.abs(m) < 25) {
      const sev = Math.abs(m) >= lim * 3 ? 3 : Math.abs(m) >= lim * 2 ? 2 : 1;
      addKeyed(`dislocation:${s.symbol}:${gapKey}:${sev}:${m > 0 ? "up" : "down"}`, "dislocation", s.symbol, sev,
        b.phase === "trading" ? `${s.symbol} chain price ${m > 0 ? "above" : "below"} Wall Street by ${Math.abs(m).toFixed(2)}%` : `${s.symbol} ${m > 0 ? "up" : "down"} ${Math.abs(m).toFixed(2)}% vs Friday close on chain`,
        { pct: m, phase: b.phase });
    }
  }

  const ins = db.prepare("INSERT OR IGNORE INTO signals (key, type, symbol, at, severity, title, detail) VALUES (?, ?, ?, ?, ?, ?, ?)");
  let fresh = 0;
  for (const f of found) fresh += Number(ins.run(f.key, f.type, f.symbol, f.at, f.severity, f.title, JSON.stringify(f.detail)).changes);
  db.prepare("DELETE FROM signals WHERE at < ?").run(now - 7 * 86400_000);
  return fresh;
}

export function recentSignals(ctx, { limit = 60, type = null, symbol = null } = {}) {
  ensureSignalTable(ctx.db);
  const where = [], args = [];
  if (type) { where.push("type = ?"); args.push(type); }
  if (symbol) { where.push("symbol = ?"); args.push(symbol); }
  const rows = ctx.db.prepare(`SELECT * FROM signals ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY at DESC LIMIT ?`).all(...args, limit);
  return rows.map((r) => ({ id: r.key, type: r.type, symbol: r.symbol, at: r.at, severity: r.severity, title: r.title, ...JSON.parse(r.detail || "{}") }));
}
