#!/usr/bin/env node
// gapday: the GAPDAY weekend gap board in your terminal. Reads the public API at https://gapday.xyz.
// No dependencies, no tracking, read-only.

const VERSION = "0.1.0";
const BASE = (process.env.GAPDAY_API || "https://gapday.xyz").replace(/\/+$/, "");
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("-")));
const words = args.filter((a) => !a.startsWith("-"));
const JSON_OUT = flags.has("--json");
const color = process.stdout.isTTY && !process.env.NO_COLOR && !flags.has("--no-color");

const c = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const red = c("31"), green = c("32"), dim = c("2"), bold = c("1"), inv = c("7");
const ET = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const et = (ms) => `${ET.format(ms)} ET`;
const usd = (x, d = 2) => (x == null ? "—" : `$${Number(x).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`);
const pct = (x) => (x == null || !Number.isFinite(x) ? "—" : `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(2)}%`);
const tone = (x, s) => (x == null ? dim(s) : x > 0 ? green(s) : x < 0 ? red(s) : s);
const pad = (s, n, right = false) => { const raw = String(s).replace(/\x1b\[[0-9;]*m/g, ""); const fill = " ".repeat(Math.max(0, n - raw.length)); return right ? fill + s : s + fill; };
const dur = (sec) => { sec = Math.max(0, Math.round(sec)); const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60); return d ? `${d}d ${h}h ${m}m` : h ? `${h}h ${m}m` : `${m}m`; };

async function get(path) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(BASE + path, { signal: ctl.signal, headers: { "user-agent": `gapday-cli/${VERSION}` } });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`${path} returned HTTP ${r.status}`);
    return await r.json();
  } catch (e) {
    if (e.name === "AbortError") throw new Error(`${BASE} did not answer within 15 s`);
    throw e;
  } finally { clearTimeout(t); }
}

const PHASE = {
  trading: "Weekday session. On-chain price vs. the latest official quote:",
  weekend: "Wall Street is closed. The chain is trading. Gap since the close:",
  locked: "Calls are locked. Waiting for the open. Gap since the close:",
};

async function board(limit) {
  const [st, b] = await Promise.all([get("/api/status"), get("/api/board")]);
  if (JSON_OUT) return console.log(JSON.stringify({ status: st, board: b }, null, 2));
  const trading = st.phase === "trading";
  const metric = (s) => (trading ? s.premiumPct : s.gapPct);
  const next = trading ? "The weekend gap starts" : st.phase === "weekend" ? "Calls lock" : "Wall St. opens";
  console.log(`\n ${inv(bold(" GAP")) + inv(red(bold("DAY ")))}  ${dim(et(st.now))}`);
  console.log(` ${next} in ${bold(dur(st.secondsToNext))} ${dim(`(${et(st.nextEventAt)})`)}\n`);
  console.log(` ${dim(PHASE[st.phase] || "")}`);
  const rows = b.stocks.filter((s) => s.chain && s.chain.confidence !== "low" && metric(s) != null)
    .sort((a, z) => Math.abs(metric(z)) - Math.abs(metric(a))).slice(0, limit);
  if (!rows.length) console.log(dim("  No stock has enough on-chain trades yet."));
  console.log(dim(`  ${pad("SYMBOL", 7)} ${pad("CHAIN", 12, true)} ${pad(trading ? "VS WALL ST" : "GAP", 10, true)}  ${pad("TRADES", 6, true)}  CONF`));
  for (const s of rows) {
    const m = metric(s);
    console.log(`  ${pad(bold(s.symbol), 7)} ${pad(usd(s.chain.price), 12, true)} ${pad(tone(m, pct(m)), 10, true)}  ${pad(s.chain.trades, 6, true)}  ${dim(s.chain.confidence)}`);
  }
  const thin = b.stocks.filter((s) => s.chain && s.chain.confidence === "low").length;
  console.log(dim(`\n  ${rows.length} of ${b.stocks.length} stocks shown, sorted by size of the move${thin ? `. ${thin} with thin on-chain data hidden` : ""}.`));
  console.log(dim(`  More: gapday <SYMBOL> · gapday verdict · gapday proof · ${BASE}\n`));
}

async function stock(sym) {
  const s = await get(`/api/stock/${encodeURIComponent(sym.toUpperCase())}`);
  if (!s) { console.error(`No stock token "${sym.toUpperCase()}". Try NVDA, TSLA or SPY.`); process.exitCode = 1; return; }
  if (JSON_OUT) return console.log(JSON.stringify(s, null, 2));
  console.log(`\n ${bold(s.symbol)} ${dim(s.name || "")}`);
  console.log(`  On chain       ${bold(usd(s.chain?.price))}  ${dim(`${s.chain?.trades ?? 0} trades · ${usd(s.chain?.volumeUsd, 0)} · ${s.chain?.confidence ?? "no data"} confidence`)}`);
  console.log(`  Official       ${usd(s.official?.tokenPrice)}${s.official?.halted ? red("  halted") : ""}`);
  if (s.premiumPct != null) console.log(`  Chain vs. WS   ${tone(s.premiumPct, pct(s.premiumPct))}`);
  if (s.gapPct != null) console.log(`  Gap since close ${tone(s.gapPct, pct(s.gapPct))}`);
  const r = s.refs || {};
  if (r.close && r.open) {
    const g = (r.open.price / r.close.price - 1) * 100, call = r.lock ? (r.lock.price / r.close.price - 1) * 100 : null;
    console.log(dim(`\n  Last gap (${s.history?.[0]?.cycle || "previous cycle"})`));
    console.log(`  Close ${usd(r.close.price)} → open ${usd(r.open.price)}  real gap ${tone(g, pct(g))}${call != null ? `  chain called ${tone(call, pct(call))}` : ""}`);
  }
  const big = (s.largestTrades24h || []).slice(0, 3);
  if (big.length) {
    console.log(dim("\n  Largest trades, 24 h"));
    for (const t of big) console.log(`  ${pad(t.side === "buy" ? green("buy ") : red("sell"), 4)} ${pad(usd(t.usd, 0), 9, true)} at ${usd(t.price)}  ${dim(et(t.at))}`);
  }
  console.log(dim(`\n  ${BASE}/#board\n`));
}

async function verdict() {
  const r = await get("/api/results/latest");
  if (!r) { console.log("No weekend has been scored yet."); return; }
  if (JSON_OUT) return console.log(JSON.stringify(r, null, 2));
  const s = r.summary;
  console.log(`\n ${bold(`Verdict for the ${r.cycle.kind} gap into ${r.cycle.id}`)}`);
  console.log(`  The chain called the direction on ${bold(`${s.directionHits} of ${s.called}`)} stocks (${bold(`${s.directionAccuracyPct}%`)}), median miss ${s.medianAbsErrorPp} pp.\n`);
  console.log(dim(`  ${pad("SYMBOL", 7)} ${pad("CHAIN CALL", 11, true)} ${pad("REAL GAP", 10, true)}  HIT`));
  for (const x of r.stocks.filter((x) => x.chainGapPct != null).sort((a, z) => Math.abs(z.actualGapPct) - Math.abs(a.actualGapPct)).slice(0, 12))
    console.log(`  ${pad(bold(x.symbol), 7)} ${pad(tone(x.chainGapPct, pct(x.chainGapPct)), 11, true)} ${pad(tone(x.actualGapPct, pct(x.actualGapPct)), 10, true)}  ${x.directionHit ? green("yes") : red("no")}`);
  console.log(dim(`\n  Only calls with medium or high confidence count. ${BASE}/#verdict\n`));
}

async function proof() {
  const p = await get("/api/proof");
  if (JSON_OUT) return console.log(JSON.stringify(p, null, 2));
  const ex = p.chain?.explorer || "https://robin.etherscan.io";
  console.log(`\n ${bold("Don't trust. Verify.")}`);
  console.log(`  Indexed block  ${bold(`#${Number(p.indexer.block).toLocaleString("en-US")}`)} ${dim(`${p.chain.name} (${p.chain.chainId})${p.indexer.live ? " · live" : ""}`)}`);
  if (p.lastTrade) console.log(`  Last swap      ${p.lastTrade.symbol} ${p.lastTrade.side} ${usd(p.lastTrade.usd, 0)}\n                 ${dim(`${ex}/tx/${p.lastTrade.tx}`)}`);
  for (const [k, v] of Object.entries(p.contracts || {})) console.log(`  ${pad(k, 14)} ${dim(`${ex}/address/${v}`)}`);
  if (p.repo) console.log(`  Source code    ${dim(p.repo)}`);
  console.log("");
}

function help() {
  console.log(`
 gapday ${VERSION}: the GAPDAY weekend gap board in your terminal.
 Wall St. closes. The chain doesn't. Data from ${BASE}

 Usage
   npx gapday              biggest moves right now
   npx gapday NVDA         one stock: chain vs. official, last gap, largest trades
   npx gapday verdict      last weekend: the chain's call vs. the real open
   npx gapday proof        latest indexed block, last swap, contracts read

 Options
   --top=N      rows on the board (default 15)
   --json       raw JSON from the public API
   --no-color   plain output (NO_COLOR works too)

 Points only. Not investment advice. Stock tokens are not available to US persons.
`);
}

const top = Number((args.find((a) => a.startsWith("--top=")) || "").split("=")[1]) || 15;
const cmd = (words[0] || "").toLowerCase();
try {
  if (flags.has("-h") || flags.has("--help") || cmd === "help") help();
  else if (flags.has("-v") || flags.has("--version")) console.log(VERSION);
  else if (!cmd || cmd === "board") await board(Math.min(100, Math.max(1, top)));
  else if (cmd === "verdict") await verdict();
  else if (cmd === "proof") await proof();
  else if (/^[a-z0-9.\-]{1,12}$/i.test(cmd)) await stock(cmd);
  else { help(); process.exitCode = 1; }
} catch (e) {
  console.error(`gapday: ${e.message}`);
  process.exitCode = 1;
}
