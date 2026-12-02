import { test } from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { verifyMessage } from "viem";
import { etToMs, status, cycleById, cyclesAround, closeMs } from "../src/calendar.mjs";
import { swapPrice, robustVwap, chainPriceAt, confidenceOf } from "../src/pricing.mjs";
import { scorePrediction, predictionMessage, submitPrediction, leaderboard } from "../src/game.mjs";
import { openDb } from "../src/db.mjs";
import { settle, results, board, candles, wallStreetOpen, chainBenchmark } from "../src/cycles.mjs";
import { calendarFeed } from "../src/ics.mjs";
import { trackVisit, visitStats } from "../src/visits.mjs";
import { storeSwaps } from "../src/indexer.mjs";
import { parseAssets, parseQuotes, tokenMid } from "../src/robinhood.mjs";
import { resultCard } from "../src/card.mjs";

const iso = (ms) => new Date(ms).toISOString();

test("calendar: ET conversion handles DST", () => {
  assert.equal(iso(etToMs("2026-12-04", 16)), "2026-12-04T21:00:00.000Z"); // EST
  assert.equal(iso(etToMs("2026-07-10", 16)), "2026-07-10T20:00:00.000Z"); // EDT
});

test("calendar: Thanksgiving week has a holiday gap and a half-day weekend gap", () => {
  const c = cycleById("2026-11-30");
  assert.equal(c.closeDay, "2026-11-27");
  assert.equal(c.halfDayClose, true);
  assert.equal(iso(c.close), "2026-11-27T18:00:00.000Z"); // 13:00 ET
  assert.equal(iso(c.lock), "2026-11-30T01:00:00.000Z"); // Sun 20:00 ET
  assert.equal(iso(c.open), "2026-11-30T14:30:00.000Z");
  assert.equal(c.kind, "weekend");
  const h = cycleById("2026-11-27");
  assert.equal(h.closeDay, "2026-11-25");
  assert.equal(h.kind, "holiday");
  assert.equal(cycleById("2026-12-01"), null); // Monday -> Tuesday is not a gap
});

test("calendar: phases across a weekend", () => {
  assert.equal(status(Date.parse("2026-12-04T15:00:00Z")).phase, "trading");
  const w = status(Date.parse("2026-12-05T12:00:00Z"));
  assert.equal(w.phase, "weekend");
  assert.equal(w.cycle.id, "2026-12-07");
  assert.equal(status(Date.parse("2026-12-07T02:00:00Z")).phase, "locked");
  const after = status(Date.parse("2026-12-07T15:00:00Z"));
  assert.equal(after.phase, "trading");
  assert.equal(after.previous.id, "2026-12-07");
  // Christmas 2026 is Friday: Thursday 24th half day -> Monday 28th
  const x = cycleById("2026-12-28");
  assert.equal(x.closeDay, "2026-12-24");
  assert.equal(iso(closeMs("2026-12-24")), "2026-12-24T18:00:00.000Z");
  assert.ok(cyclesAround(Date.parse("2026-12-02T12:00:00Z")).some((c) => c.id === "2026-11-30"));
});

test("pricing: sqrtPrice to USD for both token orders", () => {
  // USDG (6 dp) is currency0, stock (18 dp) currency1, price 150 USD
  const p1 = 1e12 / 150; // stock raw per USDG raw
  const sqrt1 = BigInt(Math.round(Math.sqrt(p1) * 2 ** 96));
  assert.ok(Math.abs(swapPrice(sqrt1, false, 6) - 150) < 1e-6);
  // stock currency0, USDG currency1
  const p2 = 150 / 1e12;
  const sqrt2 = BigInt(Math.round(Math.sqrt(p2) * 2 ** 96));
  assert.ok(Math.abs(swapPrice(sqrt2, true, 6) - 150) < 1e-6);
  // ETH/USDG at 3000
  const sqrt3 = BigInt(Math.round(Math.sqrt(3000 / 1e12) * 2 ** 96));
  assert.ok(Math.abs(swapPrice(sqrt3, true, 6, 18) - 3000) < 1e-6);
});

test("pricing: robust VWAP drops a junk print", () => {
  const rows = [150, 150.2, 149.9, 150.1, 150.05, 400].map((price) => ({ price, usd: 100 }));
  const v = robustVwap(rows);
  assert.equal(v.n, 5);
  assert.ok(Math.abs(v.price - 150.05) < 0.1);
  assert.equal(confidenceOf(12, 6000, 60), "high");
  assert.equal(confidenceOf(1, 50, 60), "low");
});

test("game: scoring and signed message", async () => {
  assert.deepEqual(scorePrediction(240, 0.021), { points: 50 + 94, hit: true });
  assert.equal(scorePrediction(-100, 0.02).hit, false);
  assert.equal(scorePrediction(5000, -0.05).points, 0);
  const acct = privateKeyToAccount(generatePrivateKey());
  const msg = predictionMessage({ cycle: "2026-12-07", symbol: "NVDA", gapBps: -125, wallet: acct.address, issued: 0 });
  assert.match(msg, /Open gap: -1\.25%/);
  assert.ok(await verifyMessage({ address: acct.address, message: msg, signature: await acct.signMessage({ message: msg }) }));
});

test("robinhood: parse registry and quotes", () => {
  const a = parseAssets({ assets: [{ tokenSymbol: "NVDA", tokenName: "NVIDIA • Robinhood Token", currentMultiplier: "1.0012",
    deployments: [{ chainId: 4663, contractAddress: "0xD0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC" }] }] });
  assert.equal(a[0].name, "NVIDIA");
  assert.equal(a[0].address, "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec");
  const q = parseQuotes({ quotes: [{ tokenSymbol: "NVDA", bid: "153.8", ask: "153.84", tokenBid: "154.0", tokenAsk: "154.2", isTradingHalt: false, generatedAt: "2026-12-02T12:00:00Z" }] });
  assert.equal(tokenMid({ token_bid: q[0].tokenBid, token_ask: q[0].tokenAsk, halt: 0 }), 154.1);
});

// End-to-end on an in-memory DB: swaps -> board -> predictions -> settle -> results/leaderboard/card.
test("engine: a full weekend cycle", async () => {
  const db = openDb(":memory:");
  const accounts = [privateKeyToAccount(generatePrivateKey()), privateKeyToAccount(generatePrivateKey())];
  const ctx = { db, verifyMessage: (a) => verifyMessage(a) };
  db.prepare("INSERT INTO assets (symbol, name, address, multiplier) VALUES ('NVDA', 'NVIDIA', '0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec', 1)").run();
  db.prepare("INSERT INTO quotes (symbol, token_bid, token_ask, halt, fetched) VALUES ('NVDA', 149.9, 150.1, 0, 0)").run();

  // synthetic swaps through storeSwaps: USDG currency0, NVDA currency1, price ramps 150 -> 153
  const pools = new Map([["0xpool", { symbol: "NVDA", quote: "0x5fc5360d0400a0fd4f2af552add042d716f1d168", stockIs0: false }]]);
  const closeTs = Date.parse("2026-12-04T21:00:00Z") / 1000;
  const logs = [];
  for (let i = 0; i < 300; i++) {
    const price = 150 + (3 * i) / 299;
    const sqrt = BigInt(Math.round(Math.sqrt(1e12 / price) * 2 ** 96));
    logs.push({ blockNumber: BigInt(1000 + i), logIndex: 0, transactionHash: "0x" + "ab".repeat(32),
      args: { id: "0xpool", sqrtPriceX96: sqrt, amount0: -1_000_000_000n, amount1: 6_000_000_000_000_000n } });
  }
  // blocks 1000..1299 spread from Friday close to the Monday lock (~52h)
  const lockTs = Date.parse("2026-12-07T01:00:00Z") / 1000;
  storeSwaps(db, pools, [{ a: 1000n, ta: closeTs - 1200, b: 1299n, tb: lockTs, logs }]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM swaps").get().n, 300);
  assert.equal(db.prepare("SELECT side FROM swaps LIMIT 1").get().side, "buy");

  db.prepare("INSERT INTO refs (cycle, symbol, kind, price, ts, source) VALUES ('2026-12-07', 'NVDA', 'close', 150, ?, 'official')").run(closeTs);
  const sat = Date.parse("2026-12-05T18:00:00Z");
  const b = board(ctx, sat);
  assert.equal(b.phase, "weekend");
  assert.ok(b.stocks[0].gapPct > 0.5 && b.stocks[0].gapPct < 1.5, `gap ${b.stocks[0].gapPct}`);

  for (const [i, bps] of [[0, 180], [1, -50]]) {
    const acct = accounts[i];
    const msg = predictionMessage({ cycle: "2026-12-07", symbol: "NVDA", gapBps: bps, wallet: acct.address, issued: sat });
    await submitPrediction(ctx, { wallet: acct.address, symbol: "nvda", gapBps: bps, issued: sat, signature: await acct.signMessage({ message: msg }) }, sat);
  }
  // wrong signature is refused
  await assert.rejects(submitPrediction(ctx, { wallet: accounts[0].address, symbol: "NVDA", gapBps: 10, issued: sat, signature: "0x1234" }, sat), /signature/);
  // locked after Sunday 20:00 ET
  await assert.rejects(submitPrediction(ctx, { wallet: accounts[0].address, symbol: "NVDA", gapBps: 10, issued: lockTs * 1000 + 1, signature: "0x12" }, lockTs * 1000 + 1000), /locked/);

  db.prepare("INSERT INTO refs (cycle, symbol, kind, price, ts, source) VALUES ('2026-12-07', 'NVDA', 'lock', 153, ?, 'chain')").run(lockTs);
  db.prepare("INSERT INTO refs (cycle, symbol, kind, price, ts, source) VALUES ('2026-12-07', 'NVDA', 'open', 152.7, ?, 'official')").run(lockTs + 48600);
  const rows = settle(ctx, cycleById("2026-12-07"));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].directionHit, true);
  const r = results(ctx, "2026-12-07");
  assert.equal(r.summary.directionHits, 1);
  assert.equal(r.stocks[0].actualGapPct, 1.8);
  const lb = leaderboard(ctx);
  assert.equal(lb[0].wallet, accounts[0].address.toLowerCase());
  assert.equal(lb[0].points, 150);
  assert.match(resultCard(r), /NVDA/);
});

// ---------- new engines ----------
import { betaOf } from "../src/cryptolink.mjs";
import { parseEarnings, parseEconomic, catalysts, ensureCatalystTable } from "../src/catalysts.mjs";
import { detectSignals, recentSignals } from "../src/signals.mjs";

test("cryptolink: beta and correlation", () => {
  const xs = Array.from({ length: 50 }, (_, i) => Math.sin(i) / 100);
  const r = betaOf(xs, xs.map((x) => 2 * x));
  assert.ok(Math.abs(r.beta - 2) < 1e-9 && Math.abs(r.corr - 1) < 1e-9);
  assert.equal(betaOf(xs.slice(0, 10), xs.slice(0, 10)), null); // too few samples
  assert.equal(betaOf(xs, xs.map(() => 0)), null); // flat series
});

test("catalysts: parse Nasdaq rows and flag gap risk", () => {
  const e = parseEarnings([{ symbol: "NVDA", name: "NVIDIA", time: "time-pre-market", epsForecast: "$1.20" }, { symbol: "XXXX", name: "x", time: "time-after-hours" }], new Set(["NVDA"]));
  assert.equal(e.length, 1); assert.equal(e[0].time, "pre"); assert.equal(e[0].detail.epsForecast, "$1.20");
  const m = parseEconomic([{ country: "United States", eventName: "CPI m/m", actual: "&nbsp;", consensus: "0.3%" }, { country: "India", eventName: "PMI" }]);
  assert.equal(m.length, 1); assert.equal(m[0].detail.major, true); assert.equal(m[0].detail.actual, null);
  const db = openDb(":memory:"); ensureCatalystTable(db);
  db.prepare("INSERT INTO catalysts VALUES ('2026-12-07','earnings','NVDA','NVIDIA','pre','{}')").run();
  db.prepare("INSERT INTO catalysts VALUES ('2026-12-08','earnings','AAPL','Apple','pre','{}')").run();
  const c = catalysts({ db }, Date.parse("2026-12-05T15:00:00Z"));
  assert.deepEqual(c.gapRisk, ["NVDA"]);
});

test("signals: spike and whale detection with dedupe", () => {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO assets (symbol, name, address, multiplier) VALUES ('NVDA','NVIDIA','0x1',1)").run();
  const now = Date.parse("2026-12-03T15:00:00Z"), t = now / 1000;
  const ins = db.prepare("INSERT INTO swaps (block, log_index, pool, symbol, ts, price, usd, side, tx) VALUES (?, 0, 'p', 'NVDA', ?, 150, ?, 'buy', '0xabc')");
  let b = 1;
  for (let h = 23; h >= 2; h--) ins.run(b++, t - h * 3600, 100);        // quiet day: $100 an hour
  for (let k = 0; k < 5; k++) ins.run(b++, t - 600 - k, 1000);          // busy last hour
  ins.run(b++, t - 300, 60000);                                         // one whale
  const n = detectSignals({ db }, now);
  const s = recentSignals({ db });
  assert.ok(n >= 2);
  assert.ok(s.some((x) => x.type === "spike"));
  assert.ok(s.some((x) => x.type === "whale" && x.severity === 3));
  assert.equal(detectSignals({ db }, now), 0); // same hour, same trade: no duplicates
});

// ---------- regression tests for the audit fixes ----------
import http from "node:http";
import { makeApi } from "../src/api.mjs";
import { runJobs, replay, OPEN_FALLBACK_DELAY } from "../src/cycles.mjs";
import { validateInput } from "../src/game.mjs";

test("api: a malformed request URL gets a 400 instead of killing the process", async () => {
  const db = openDb(":memory:");
  const server = makeApi({ db, log: () => {} });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const code = await new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port, path: "//", method: "GET" }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on("error", () => resolve("error")); req.end();
  });
  const health = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.status);
  server.close();
  assert.equal(code, 400);
  assert.equal(health, 200); // still alive
});

test("game: missing or non-numeric gapBps is rejected", () => {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO assets (symbol, name, address, multiplier) VALUES ('NVDA','NVIDIA','0x1',1)").run();
  const sat = Date.parse("2026-12-05T18:00:00Z"), w = "0x000000000000000000000000000000000000dEaD";
  for (const g of [null, "", true, [], "1.5", undefined]) assert.throws(() => validateInput({ db }, { wallet: w, symbol: "NVDA", gapBps: g }, sat), /gapBps/);
  assert.equal(validateInput({ db }, { wallet: w, symbol: "NVDA", gapBps: "-125" }, sat).gapBps, -125);
});

test("pricing: a real move beyond the band is kept (low confidence), junk is not", () => {
  const db = openDb(":memory:");
  const ins = db.prepare("INSERT INTO swaps (block, log_index, pool, symbol, ts, price, usd, side, tx) VALUES (?, 0, 'p', ?, ?, ?, 100, 'buy', '0x')");
  for (let i = 0; i < 6; i++) ins.run(i + 1, "BIG", 1000 + i, 130 + i * 0.1); // +30% vs anchor 100, all agreeing
  const p = chainPriceAt(db, "BIG", 1010, { anchor: 100, band: 0.2 });
  assert.ok(p && p.outOfBand && p.confidence === "low" && Math.abs(p.price - 130.25) < 0.5);
  ins.run(50, "JUNK", 1000, 5); ins.run(51, "JUNK", 1001, 900); ins.run(52, "JUNK", 1002, 40);
  assert.equal(chainPriceAt(db, "JUNK", 1010, { anchor: 100, band: 0.2 }), null);
});

test("cycles: open is snapshotted officially at +1 min, chain fills the rest at +7 min, then settles", async () => {
  const db = openDb(":memory:");
  for (const [s, a] of [["NVDA", "0x1"], ["THIN", "0x2"]]) db.prepare("INSERT INTO assets (symbol, name, address, multiplier) VALUES (?, ?, ?, 1)").run(s, s, a);
  const c = cycleById("2026-12-07");
  for (const s of ["NVDA", "THIN"]) for (const k of ["close", "lock"]) db.prepare("INSERT INTO refs (cycle, symbol, kind, price, ts, source) VALUES (?, ?, ?, 100, 0, 'official')").run(c.id, s, k);
  db.prepare("INSERT INTO meta (k, v) VALUES ('snap_2026-12-07_close', '1'), ('snap_2026-12-07_lock', '1')").run();
  // THIN has no usable quote (wide spread) but trades on chain right after the open
  const ins = db.prepare("INSERT INTO swaps (block, log_index, pool, symbol, ts, price, usd, side, tx) VALUES (?, 0, 'p', 'THIN', ?, 101, 50, 'buy', '0x')");
  for (let i = 0; i < 5; i++) ins.run(100 + i, c.open / 1000 + 90 + i * 30);
  const quotes = { quotes: [
    { tokenSymbol: "NVDA", bid: "102", ask: "102.1", tokenBid: "102", tokenAsk: "102.1", isTradingHalt: false, generatedAt: "" },
    { tokenSymbol: "THIN", bid: "50", ask: "150", tokenBid: "50", tokenAsk: "150", isTradingHalt: false, generatedAt: "" } ] };
  const ctx = { db, fetch: async () => ({ ok: true, json: async () => quotes }) };
  const d1 = await runJobs(ctx, c.open + 90_000);
  assert.ok(d1.includes(`${c.id}:open-official`) && !d1.some((x) => x.endsWith(":settled")));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM refs WHERE kind = 'open'").get().n, 1); // NVDA only, THIN waits
  const d2 = await runJobs(ctx, c.open + OPEN_FALLBACK_DELAY + 1000);
  assert.ok(d2.includes(`${c.id}:open`) && d2.includes(`${c.id}:settled`));
  assert.equal(db.prepare("SELECT source FROM refs WHERE kind = 'open' AND symbol = 'THIN'").get().source, "chain");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM results").get().n, 2);
  assert.deepEqual(await runJobs(ctx, c.open + OPEN_FALLBACK_DELAY + 60_000), []); // settled: nothing more to do
});

test("cycles: replay of an unsettled cycle is null and not cached", () => {
  const db = openDb(":memory:");
  assert.equal(replay({ db }, "2026-12-07"), null);
});

// ---------- regression tests, second audit ----------
test("api: prototype keys are not valid chart ranges", async () => {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO assets (symbol, name, address, multiplier) VALUES ('NVDA','NVIDIA','0x1',1)").run();
  const server = makeApi({ db, log: () => {} });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const codes = await Promise.all(["constructor", "toString", "__proto__"].map((r) => fetch(`http://127.0.0.1:${port}/api/series?symbols=NVDA&range=${r}`).then((x) => x.status)));
  server.close();
  assert.deepEqual(codes, [400, 400, 400]);
});

test("web: unknown pages get the HTML 404 page, scripts still get JSON", async () => {
  const db = openDb(":memory:");
  const server = makeApi({ db, log: () => {} });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const html = await fetch(`http://127.0.0.1:${port}/no-such-page`, { headers: { accept: "text/html" } });
  const json = await fetch(`http://127.0.0.1:${port}/no-such-page`);
  const ico = await fetch(`http://127.0.0.1:${port}/favicon.ico`);
  const sec = await fetch(`http://127.0.0.1:${port}/.well-known/security.txt`);
  server.close();
  assert.equal(html.status, 404);
  assert.match(html.headers.get("content-type"), /text\/html/);
  assert.match(await html.text(), /This page closed/);
  assert.equal(json.status, 404);
  assert.deepEqual(await json.json(), { error: "not found" });
  assert.equal(ico.status, 200);
  assert.match(await sec.text(), /^Contact: /);
});

test("chart: candles ignore junk prints and mark the hours Wall Street is open", () => {
  // bucket 0: real trades 100..103 plus a junk print at 160 (outside the band) and an outlier at 112
  const rows = [[1, 100], [2, 103], [3, 160], [4, 99], [5, 101], [6, 112], [7, 101.5], [8, 100.5], [12, 104]].map(([ts, price]) => ({ ts, price }));
  const c = candles(rows, 0, 10, 3, 101);
  assert.deepEqual(c[0], { o: 100, h: 103, l: 99, c: 100.5 });
  assert.deepEqual(c[1], { o: 104, h: 104, l: 104, c: 104 });
  assert.equal(c[2], null);
  assert.equal(wallStreetOpen(etToMs("2026-12-02", 10, 0)), true);
  assert.equal(wallStreetOpen(etToMs("2026-12-02", 17, 0)), false);
  assert.equal(wallStreetOpen(etToMs("2026-12-05", 12, 0)), false); // Saturday
  assert.equal(wallStreetOpen(etToMs("2026-11-27", 14, 0)), false); // half day closes at 1 PM
});

test("leaderboard: the chain is scored as a benchmark player with the same rules, thin calls left out", () => {
  const db = openDb(":memory:");
  const ins = db.prepare("INSERT INTO results (cycle, symbol, chain_gap, actual_gap, confidence) VALUES (?, ?, ?, ?, ?)");
  ins.run("2026-11-30", "A", 0.01, 0.01, "high");     // exact: 50 + 100
  ins.run("2026-11-30", "B", 0.01, -0.01, "medium");  // wrong way, 2 pp off: 0 + 60
  ins.run("2026-11-30", "C", 0.03, 0.03, "low");      // thin data: not counted
  ins.run("2026-11-23", "A", null, 0.02, "high");     // no chain call: not counted
  const b = chainBenchmark({ db });
  assert.deepEqual([b.predictions, b.points, b.hits, b.hitRatePct, b.avgPoints, b.cycles], [2, 210, 1, 50, 105, 1]);
  assert.equal(chainBenchmark({ db }, "2026-11-23").predictions, 0);
});

test("calendar: feed has calls-open and verdict events with reminders, valid line lengths", () => {
  const now = Date.parse("2026-12-02T15:00:00Z");
  const all = calendarFeed({ site: "https://gapday.xyz", now }), once = calendarFeed({ once: true, now });
  assert.match(all, /^BEGIN:VCALENDAR\r\n/);
  assert.match(all, /DTSTART:20261204T210000Z\r\nDTEND:20261207T010000Z/); // Fri 4 PM ET → Sun 8 PM ET
  assert.match(all, /TRIGGER;RELATED=END:-PT1H/);
  assert.equal((once.match(/BEGIN:VEVENT/g) || []).length, 2);
  assert.ok((all.match(/BEGIN:VEVENT/g) || []).length >= 16);
  assert.ok(all.split("\r\n").every((l) => Buffer.byteLength(l) <= 75));
});

test("visits: unique per day without storing IPs, bots ignored, sources from ?ref and referrer", () => {
  const db = openDb(":memory:");
  const u = (p) => new URL(p, "https://gapday.xyz");
  const chrome = "Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36";
  const day = Date.parse("2026-12-04T22:00:00Z");
  trackVisit(db, { ip: "1.2.3.4", ua: chrome, referer: "https://t.co/abc", url: u("/"), host: "gapday.xyz" }, day);
  trackVisit(db, { ip: "1.2.3.4", ua: chrome, referer: "https://gapday.xyz/#call", url: u("/"), host: "gapday.xyz" }, day + 60_000);
  trackVisit(db, { ip: "5.6.7.8", ua: chrome, referer: "", url: u("/?ref=Telegram"), host: "gapday.xyz" }, day);
  assert.equal(trackVisit(db, { ip: "9.9.9.9", ua: "Twitterbot/1.0", url: u("/"), host: "gapday.xyz" }, day), false);
  const s = visitStats(db, 3, day);
  assert.equal(s.daily.at(-1).visitors, 2);
  assert.equal(s.daily.at(-1).pageviews, 3);
  assert.deepEqual(Object.fromEntries(s.sources.map((r) => [r.source, r.n])), { "x.com": 1, "(direct)": 1, telegram: 1 });
  const stored = JSON.stringify(db.prepare("SELECT * FROM visits").all());
  assert.ok(!stored.includes("1.2.3.4") && !stored.includes("5.6.7.8"));
});

test("signals: a long-lasting dislocation is reported once per gap, not every hour", () => {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO assets (symbol, name, address, multiplier) VALUES ('NVDA','NVIDIA','0x1',1)").run();
  const c = cycleById("2026-12-07");
  db.prepare("INSERT INTO refs (cycle, symbol, kind, price, ts, source) VALUES (?, 'NVDA', 'close', 100, 0, 'official')").run(c.id);
  const ins = db.prepare("INSERT INTO swaps (block, log_index, pool, symbol, ts, price, usd, side, tx) VALUES (?, 0, 'p', 'NVDA', ?, 104, 500, 'buy', '0x')");
  const sat = Date.parse("2026-12-05T12:00:00Z");
  let b = 1;
  for (let h = 0; h < 5; h++) for (let k = 0; k < 12; k++) ins.run(b++, sat / 1000 + h * 3600 - k * 60);
  for (let h = 0; h < 5; h++) detectSignals({ db }, sat + h * 3600_000);
  const dis = recentSignals({ db }).filter((s) => s.type === "dislocation");
  assert.equal(dis.length, 1);
});

test("catalysts: HTML entities are decoded and odd rows are ignored", () => {
  const e = parseEarnings([{ symbol: "NVDA", name: "Procter &amp; Gamble&#39;s", time: "time-pre-market" }], new Set(["NVDA"]));
  assert.equal(e[0].name, "Procter & Gamble's");
});
