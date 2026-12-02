import { createPublicClient, http, fallback, parseAbiItem } from "viem";

export function makeClient(urls) {
  return createPublicClient({ transport: fallback(urls.map((u) => http(u, { retryCount: 2, timeout: 25_000 }))) });
}

export const EV = {
  Initialize: parseAbiItem("event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)"),
  Swap: parseAbiItem("event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)"),
};

// size / range refusals: always worth splitting
const TOO_BIG = /exceeds limit|exceed|too many|block range|query spans|are allowed|response size|limit of \d+/i;
// timeouts: split only while the range is still large, so a dead RPC can't trigger a storm of tiny requests
const TIMEOUT = /timeout|timed out/i;

// eth_getLogs with automatic range splitting when the RPC refuses a big range (10k log cap, block range cap).
export async function getLogsSplit(pub, params, from, to) {
  try {
    return await pub.getLogs({ ...params, fromBlock: from, toBlock: to });
  } catch (e) {
    const msg = `${e.details || ""} ${e.shortMessage || ""} ${e.message || ""}`;
    const splittable = TOO_BIG.test(msg) || (TIMEOUT.test(msg) && to - from > 2000n);
    if (to <= from || !splittable) throw e;
    const mid = (from + to) / 2n;
    const a = await getLogsSplit(pub, params, from, mid);
    const b = await getLogsSplit(pub, params, mid + 1n, to);
    return a.concat(b);
  }
}

const tsCache = new Map();
export async function blockTs(pub, n) {
  const k = n.toString();
  if (tsCache.has(k)) return tsCache.get(k);
  const b = await pub.getBlock({ blockNumber: n });
  const ts = Number(b.timestamp);
  if (tsCache.size > 5000) tsCache.clear();
  tsCache.set(k, ts);
  return ts;
}

// The RPC returns blockTimestamp = 0 on logs, so log times are interpolated between the range's end blocks
// (blocks are ~0.11 s apart, so the error inside a few-thousand-block range is seconds).
export function interpTs(a, ta, b, tb, n) {
  if (b === a) return ta;
  return Math.round(ta + ((tb - ta) * Number(n - a)) / Number(b - a));
}

export async function blockAtTs(pub, ts) {
  let lo = 1n, hi = await pub.getBlockNumber();
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n;
    if ((await blockTs(pub, mid)) < ts) lo = mid; else hi = mid;
  }
  return hi;
}
