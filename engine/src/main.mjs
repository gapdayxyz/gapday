// Engine entry: API server + background loops (index swaps, quotes, pool discovery, cycle jobs, alerts).
import { config } from "./config.mjs";
import { openDb } from "./db.mjs";
import { makeClient } from "./chain.mjs";
import { syncAssets, syncQuotes } from "./robinhood.mjs";
import { discoverPools, loadPools, initIndexStart, syncSwaps, pruneOld } from "./indexer.mjs";
import { runJobs, board } from "./cycles.mjs";
import { makeApi } from "./api.mjs";
import { makeNotifier } from "./notify.mjs";
import { detectSignals } from "./signals.mjs";
import { syncCatalysts } from "./catalysts.mjs";

const log = (msg) => console.log(`${new Date().toISOString().slice(0, 19).replace("T", " ")} ${msg}`);

const db = openDb(config.dbPath);
const pub = makeClient(config.rpcUrls);
const ctx = { db, pub, log, verifyMessage: (a) => pub.verifyMessage(a) };
ctx.notify = makeNotifier(ctx);
loadPools(ctx);

const server = makeApi(ctx);
server.listen(config.port, config.host, () => log(`API on http://${config.host}:${config.port}`));

function every(ms, name, fn) {
  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try { await fn(); } catch (e) { log(`${name} failed: ${e.shortMessage || e.message}`); }
    finally { busy = false; }
  };
  setInterval(run, ms).unref();
  return run;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Each step is retried until it succeeds (all are resumable), so one RPC or API hiccup at start-up
// can't leave a process that serves stale data forever.
async function step(name, fn) {
  for (let attempt = 1; ; attempt++) {
    try { return await fn(); }
    catch (e) { const wait = Math.min(300_000, 15_000 * attempt); log(`${name} failed (${e.shortMessage || e.message}), retrying in ${wait / 1000}s`); await sleep(wait); }
  }
}

async function boot() {
  log(`assets: ${await step("assets", () => syncAssets(ctx))} stock tokens`);
  log(`quotes: ${await step("quotes", () => syncQuotes(ctx))}`);
  log("discovering pools (the first run scans the whole chain, about 20 minutes)...");
  await step("pool discovery", () => discoverPools(ctx, log));
  log(`tracking ${ctx.pools.size} pools`);
  await step("index start", () => initIndexStart(ctx, config.backfillDays));
  log(`indexing swaps (backfill ${config.backfillDays} days on first run)...`);
  const n = await step("swap index", () => syncSwaps(ctx, log));
  log(`index up to date (+${n} swaps)`);

  every(config.pollMs, "index", () => syncSwaps(ctx));
  every(60_000, "quotes", () => syncQuotes(ctx));
  every(3600_000, "assets+pools", async () => { await syncAssets(ctx); await discoverPools(ctx, log); });
  every(24 * 3600_000, "prune", () => pruneOld(db));
  const jobs = every(30_000, "jobs", async () => { const d = await runJobs(ctx); if (d.length) log(`jobs: ${d.join(", ")}`); });
  every(60_000, "alerts", () => ctx.notify.gaps(board(ctx)));
  every(30_000, "signals", () => { detectSignals(ctx); });
  const cats = every(6 * 3600_000, "catalysts", async () => log(`catalysts: ${await syncCatalysts(ctx)} items`));
  await jobs();
  try { detectSignals(ctx); } catch (e) { log(`signals failed: ${e.message}`); }
  cats();
}

boot().catch((e) => { log(`boot failed: ${e.stack || e.message}`); process.exit(1); }); // let a supervisor restart it

// a failed background promise must never take the API down
process.on("unhandledRejection", (e) => log(`unhandled rejection: ${e?.stack || e}`));

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { log("shutting down"); server.close(); db.close(); process.exit(0); });
