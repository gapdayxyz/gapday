import fs from "node:fs";
import { fileURLToPath } from "node:url";

// Minimal .env loader (engine/.env). Real environment variables win.
const envFile = fileURLToPath(new URL("../.env", import.meta.url));
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
}

const e = process.env;
const list = (s) => (s || "").split(",").map((x) => x.trim()).filter(Boolean);

export const config = {
  host: e.HOST || "127.0.0.1",
  port: Number(e.PORT || 8787),
  dbPath: e.DB_PATH || fileURLToPath(new URL("../data/engine.db", import.meta.url)),
  rpcUrls: list(e.RPC_URL).length ? list(e.RPC_URL) : ["https://rpc.mainnet.chain.robinhood.com"],
  rhApi: e.RH_API || "https://api.robinhood.com/rhj",
  corsOrigin: e.CORS_ORIGIN || "*",
  trustProxy: e.TRUST_PROXY === "1",
  // public origin, e.g. https://gapday.xyz — enables absolute share URLs, canonical, sitemap and HSTS
  siteUrl: (e.SITE_URL || "").replace(/\/+$/, ""),
  repoUrl: e.REPO_URL || "", // public source repo, shown in the "verify" section when set
  adminToken: e.ADMIN_TOKEN || "",
  backfillDays: Number(e.BACKFILL_DAYS || 9),
  pollMs: Number(e.POLL_MS || 5000),
  tokenCa: (e.TOKEN_CA || "").toLowerCase(),
  minTokenBalance: e.MIN_TOKEN_BALANCE || "0",
  telegramToken: e.TELEGRAM_BOT_TOKEN || "",
  telegramChat: e.TELEGRAM_CHAT_ID || "",
  alertGapPct: Number(e.ALERT_GAP_PCT || 3),
  siteName: e.SITE_NAME || "GAPDAY",
  webDir: e.WEB_DIR === "" ? "" : e.WEB_DIR || fileURLToPath(new URL("../../web", import.meta.url)),
  extraHolidays: list(e.EXTRA_HOLIDAYS),
  extraHalfDays: list(e.EXTRA_HALF_DAYS),
};

export const CHAIN_ID = 4663;
export const POOL_MANAGER = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
export const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
export const ETH = "0x0000000000000000000000000000000000000000";
export const QUOTES = { [USDG]: { sym: "USDG", decimals: 6 }, [ETH]: { sym: "ETH", decimals: 18 } };
export const STOCK_DECIMALS = 18;
