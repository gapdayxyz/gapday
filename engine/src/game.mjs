// Prediction game: points only, no money. Wallet signs a plain-text message; one prediction per stock per cycle.
import { isAddress, getAddress, parseAbi, parseUnits } from "viem";
import { config } from "./config.mjs";
import { status } from "./calendar.mjs";

export const MAX_GAP_BPS = 5000; // +-50%
export const MAX_STOCKS_PER_CYCLE = 25;
const ISSUED_MAX_AGE = 10 * 60 * 1000;

export function predictionMessage({ cycle, symbol, gapBps, wallet, issued }) {
  const pctStr = `${gapBps >= 0 ? "+" : "-"}${(Math.abs(gapBps) / 100).toFixed(2)}%`;
  return [
    `${config.siteName} prediction`,
    `Cycle: ${cycle}`,
    `Stock: ${symbol}`,
    `Open gap: ${pctStr}`,
    `Wallet: ${wallet.toLowerCase()}`,
    `Issued: ${new Date(issued).toISOString()}`,
    "Points only. No money is at stake.",
  ].join("\n");
}

// Direction is worth 50, closeness up to 100 (0 once the miss reaches 5 percentage points).
export function scorePrediction(predBps, actualGap) {
  const act = actualGap * 10000;
  const err = Math.abs(predBps - act);
  const hit = (Math.abs(predBps) < 10 && Math.abs(act) < 10) || Math.sign(predBps) === Math.sign(act);
  return { points: (hit ? 50 : 0) + Math.max(0, Math.round(100 - err / 5)), hit };
}

const bad = (msg, s = 400) => Object.assign(new Error(msg), { status: s });

export function validateInput(ctx, body, now) {
  const wallet = String(body.wallet || "");
  if (!isAddress(wallet)) throw bad("wallet must be an address");
  const symbol = String(body.symbol || "").toUpperCase();
  const asset = ctx.db.prepare("SELECT symbol FROM assets WHERE symbol = ?").get(symbol);
  if (!asset) throw bad("unknown stock");
  // null, "", true, [] must not silently become a 0% or 0.01% call
  const rawGap = body.gapBps;
  const numeric = typeof rawGap === "number" || (typeof rawGap === "string" && /^-?\d+$/.test(rawGap.trim()));
  const gapBps = numeric ? Number(rawGap) : NaN;
  if (!Number.isInteger(gapBps) || Math.abs(gapBps) > MAX_GAP_BPS) throw bad(`gapBps must be an integer between -${MAX_GAP_BPS} and ${MAX_GAP_BPS}`);
  const st = status(now);
  if (st.phase !== "weekend") throw bad(st.phase === "locked" ? "predictions are locked until the open" : "predictions open when the market closes", 409);
  return { wallet: getAddress(wallet), symbol, gapBps, cycle: st.cycle.id };
}

export function messageFor(ctx, query, now = Date.now()) {
  const v = validateInput(ctx, query, now);
  const issued = now;
  return { ...v, issued, message: predictionMessage({ ...v, issued }) };
}

async function holdsEnough(ctx, wallet) {
  if (!config.tokenCa || config.minTokenBalance === "0") return true;
  const abi = parseAbi(["function balanceOf(address) view returns (uint256)", "function decimals() view returns (uint8)"]);
  const [bal, dec] = await Promise.all([
    ctx.pub.readContract({ address: config.tokenCa, abi, functionName: "balanceOf", args: [wallet] }),
    ctx.pub.readContract({ address: config.tokenCa, abi, functionName: "decimals" }),
  ]);
  return bal >= parseUnits(config.minTokenBalance, dec);
}

export async function submitPrediction(ctx, body, now = Date.now()) {
  const started = Date.now();
  const v = validateInput(ctx, body, now);
  const issued = Number(body.issued);
  if (!Number.isFinite(issued) || issued > now + 60_000 || issued < now - ISSUED_MAX_AGE) throw bad("message expired, sign again");
  const sig = String(body.signature || "");
  if (!/^0x[0-9a-fA-F]+$/.test(sig)) throw bad("signature missing");
  const message = predictionMessage({ ...v, issued });
  // publicClient.verifyMessage covers plain wallets and smart wallets (ERC-1271 / ERC-6492)
  const ok = await ctx.verifyMessage({ address: v.wallet, message, signature: sig }).catch(() => false);
  if (!ok) throw bad("signature does not match the wallet", 401);
  if (!(await holdsEnough(ctx, v.wallet))) throw bad(`hold at least ${config.minTokenBalance} tokens to play`, 403);

  // signature checks can take seconds (RPC); the lock may have passed meanwhile
  const st = status(now + (Date.now() - started));
  if (st.phase !== "weekend" || st.cycle.id !== v.cycle) throw bad("predictions are locked until the open", 409);

  const wallet = v.wallet.toLowerCase();
  const count = ctx.db.prepare("SELECT COUNT(*) n FROM predictions WHERE cycle = ? AND wallet = ? AND symbol != ?").get(v.cycle, wallet, v.symbol).n;
  if (count >= MAX_STOCKS_PER_CYCLE) throw bad(`max ${MAX_STOCKS_PER_CYCLE} stocks per cycle`, 409);
  // a replayed older signature can never overwrite a newer prediction
  ctx.db.prepare(`INSERT INTO predictions (cycle, wallet, symbol, gap_bps, issued, created) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(cycle, wallet, symbol) DO UPDATE SET gap_bps = excluded.gap_bps, issued = excluded.issued
    WHERE excluded.issued > predictions.issued`).run(v.cycle, wallet, v.symbol, v.gapBps, issued, now);
  const row = ctx.db.prepare("SELECT * FROM predictions WHERE cycle = ? AND wallet = ? AND symbol = ?").get(v.cycle, wallet, v.symbol);
  return { cycle: v.cycle, wallet, symbol: v.symbol, gapPct: row.gap_bps / 100, issued: row.issued };
}

export function walletPredictions(ctx, wallet) {
  if (!isAddress(String(wallet))) throw bad("wallet must be an address");
  return ctx.db.prepare("SELECT cycle, symbol, gap_bps, points, hit, issued FROM predictions WHERE wallet = ? ORDER BY cycle DESC, symbol LIMIT 500")
    .all(wallet.toLowerCase()).map((p) => ({ cycle: p.cycle, symbol: p.symbol, gapPct: p.gap_bps / 100, points: p.points, hit: p.hit == null ? null : !!p.hit, issued: p.issued }));
}

export function leaderboard(ctx, cycle = null, limit = 100) {
  const where = cycle ? "WHERE cycle = ? AND points IS NOT NULL" : "WHERE points IS NOT NULL";
  const rows = ctx.db.prepare(`SELECT wallet, SUM(points) points, COUNT(*) predictions, SUM(hit) hits, COUNT(DISTINCT cycle) cycles
    FROM predictions ${where} GROUP BY wallet ORDER BY points DESC, hits DESC LIMIT ?`).all(...(cycle ? [cycle, limit] : [limit]));
  return rows.map((r, i) => ({ rank: i + 1, wallet: r.wallet, points: r.points, predictions: r.predictions, hits: r.hits,
    hitRatePct: Math.round((r.hits / r.predictions) * 1000) / 10, cycles: r.cycles }));
}
