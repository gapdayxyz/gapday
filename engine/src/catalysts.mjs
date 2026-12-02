// Catalyst engine: earnings for the stocks we track and US macro releases, from Nasdaq's public calendar JSON.
// Earnings right before the next open (Friday after-hours, Monday pre-market) are flagged as gap risk.
import { addDays, etDate, status } from "./calendar.mjs";
import { tx } from "./db.mjs";

const NQ = "https://api.nasdaq.com/api/calendar";
const MAJOR = /\b(CPI|PCE|Nonfarm|Non-Farm|Payroll|Unemployment Rate|FOMC|Fed |Federal Funds|Interest Rate Decision|GDP|Retail Sales|PPI|ISM|Jobless Claims|JOLTS|Consumer Confidence|Michigan|Powell)\b/i;

export function ensureCatalystTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS catalysts (
    date TEXT, kind TEXT, symbol TEXT, name TEXT, time TEXT, detail TEXT, PRIMARY KEY (date, kind, symbol, name));`);
}

async function nq(path, fetchImpl = fetch) {
  const r = await fetchImpl(`${NQ}/${path}`, { signal: AbortSignal.timeout(15000), headers: { accept: "application/json", "user-agent": "Mozilla/5.0 (compatible; GAPDAY/0.1)" } });
  if (!r.ok) throw new Error(`nasdaq ${path} -> HTTP ${r.status}`);
  const j = await r.json();
  if (j?.status?.rCode != null && j.status.rCode !== 200) throw new Error(`nasdaq ${path} -> rCode ${j.status.rCode}`);
  const rows = j?.data?.rows ?? [];  // null rows = genuinely no events that day
  if (!Array.isArray(rows)) throw new Error(`nasdaq ${path} -> unexpected shape`);
  return rows.filter((x) => x && typeof x === "object");
}

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const clean = (s) => String(s ?? "").replace(/<[^>]*>/g, "")
  .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e) => e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e.toLowerCase()] ?? m)
  .replace(/\s+/g, " ").trim();

export function parseEarnings(rows, tracked) {
  return rows.filter((r) => tracked.has(r.symbol)).map((r) => ({
    symbol: r.symbol, name: clean(r.name),
    time: r.time === "time-pre-market" ? "pre" : r.time === "time-after-hours" ? "after" : "tbd",
    detail: { epsForecast: clean(r.epsForecast) || null, lastYearEPS: clean(r.lastYearEPS) || null, marketCap: clean(r.marketCap) || null, quarter: clean(r.fiscalQuarterEnding) || null },
  }));
}

export function parseEconomic(rows) {
  return rows.filter((r) => r.country === "United States").map((r) => ({
    name: clean(r.eventName), time: clean(r.gmt) || "",
    detail: { actual: clean(r.actual) || null, consensus: clean(r.consensus) || null, previous: clean(r.previous) || null, major: MAJOR.test(r.eventName || "") },
  }));
}

export async function syncCatalysts(ctx, days = 8) {
  ensureCatalystTable(ctx.db);
  const tracked = new Set(ctx.db.prepare("SELECT symbol FROM assets").all().map((a) => a.symbol));
  const today = etDate(Date.now());
  let n = 0;
  for (let i = 0; i < days; i++) {
    const d = addDays(today, i);
    const [earn, eco] = await Promise.all([
      nq(`earnings?date=${d}`, ctx.fetch).catch(() => null),
      nq(`economicevents?date=${d}`, ctx.fetch).catch(() => null),
    ]);
    if (!earn && !eco) continue;
    try { tx(ctx.db, () => {
      const ins = ctx.db.prepare("INSERT OR REPLACE INTO catalysts (date, kind, symbol, name, time, detail) VALUES (?, ?, ?, ?, ?, ?)");
      if (earn) { ctx.db.prepare("DELETE FROM catalysts WHERE date = ? AND kind = 'earnings'").run(d); for (const e of parseEarnings(earn, tracked)) { ins.run(d, "earnings", e.symbol, e.name, e.time, JSON.stringify(e.detail)); n++; } }
      if (eco) { ctx.db.prepare("DELETE FROM catalysts WHERE date = ? AND kind = 'macro'").run(d); for (const e of parseEconomic(eco)) { ins.run(d, "macro", e.time || "", e.name, e.time, JSON.stringify(e.detail)); n++; } }
    }); } catch (e) { ctx.log?.(`catalysts ${d} skipped: ${e.message}`); }
  }
  ctx.db.prepare("DELETE FROM catalysts WHERE date < ?").run(addDays(today, -3));
  return n;
}

export function catalysts(ctx, now = Date.now()) {
  ensureCatalystTable(ctx.db);
  const st = status(now), today = etDate(now);
  const c = st.cycle;
  const rows = ctx.db.prepare("SELECT * FROM catalysts WHERE date >= ? ORDER BY date, kind, symbol, name").all(today);
  const byDay = new Map();
  for (const r of rows) {
    const d = JSON.parse(r.detail || "{}");
    // gap risk: reports landing between the last close before the gap and the open after it
    const gapRisk = r.kind === "earnings" && ((r.date === c.closeDay && r.time === "after") || (r.date === c.id && r.time === "pre") || (r.date > c.closeDay && r.date < c.id));
    const item = { kind: r.kind, symbol: r.symbol || null, name: r.name, time: r.time, ...d, gapRisk };
    if (!byDay.has(r.date)) byDay.set(r.date, []);
    byDay.get(r.date).push(item);
  }
  return {
    cycle: { id: c.id, closeDay: c.closeDay },
    days: [...byDay].map(([date, items]) => ({
      date,
      earnings: items.filter((i) => i.kind === "earnings"),
      macro: items.filter((i) => i.kind === "macro" && i.major),
      macroOther: items.filter((i) => i.kind === "macro" && !i.major).length,
    })),
    gapRisk: rows.length ? [...byDay.values()].flat().filter((i) => i.gapRisk).map((i) => i.symbol) : [],
  };
}
