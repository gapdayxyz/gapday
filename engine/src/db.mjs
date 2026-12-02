import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export function openDb(file) {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
    CREATE TABLE IF NOT EXISTS assets (
      symbol TEXT PRIMARY KEY, name TEXT, address TEXT UNIQUE, multiplier REAL, status TEXT, logo TEXT, isin TEXT, updated INTEGER);
    CREATE TABLE IF NOT EXISTS quotes (
      symbol TEXT PRIMARY KEY, bid REAL, ask REAL, token_bid REAL, token_ask REAL, halt INTEGER, volume REAL,
      day_high REAL, day_low REAL, generated INTEGER, fetched INTEGER);
    CREATE TABLE IF NOT EXISTS pools (
      id TEXT PRIMARY KEY, symbol TEXT, quote TEXT, stock_is0 INTEGER, fee INTEGER, tick_spacing INTEGER, hooks TEXT, block INTEGER);
    CREATE INDEX IF NOT EXISTS pools_symbol ON pools(symbol);
    CREATE TABLE IF NOT EXISTS swaps (
      block INTEGER, log_index INTEGER, pool TEXT, symbol TEXT, ts INTEGER, price REAL, usd REAL, side TEXT, tx TEXT,
      PRIMARY KEY (block, log_index));
    CREATE INDEX IF NOT EXISTS swaps_sym_ts ON swaps(symbol, ts);
    CREATE INDEX IF NOT EXISTS swaps_ts ON swaps(ts);
    CREATE TABLE IF NOT EXISTS eth_usd (block INTEGER, log_index INTEGER, ts INTEGER, price REAL, usd REAL, PRIMARY KEY (block, log_index));
    CREATE INDEX IF NOT EXISTS eth_usd_ts ON eth_usd(ts);
    CREATE TABLE IF NOT EXISTS refs (
      cycle TEXT, symbol TEXT, kind TEXT, price REAL, ts INTEGER, source TEXT, n INTEGER, usd REAL, confidence TEXT,
      PRIMARY KEY (cycle, symbol, kind));
    CREATE TABLE IF NOT EXISTS results (
      cycle TEXT, symbol TEXT, close REAL, lock_chain REAL, open REAL, chain_gap REAL, actual_gap REAL, error_pp REAL,
      direction_hit INTEGER, crowd_median REAL, crowd_n INTEGER, confidence TEXT, open_source TEXT, close_source TEXT,
      PRIMARY KEY (cycle, symbol));
    CREATE TABLE IF NOT EXISTS predictions (
      cycle TEXT, wallet TEXT, symbol TEXT, gap_bps INTEGER, issued INTEGER, created INTEGER, points INTEGER, hit INTEGER,
      PRIMARY KEY (cycle, wallet, symbol));
    CREATE INDEX IF NOT EXISTS predictions_wallet ON predictions(wallet);
    CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, kind TEXT, data TEXT);
    -- privacy-friendly visit counts: a daily-salted hash per visitor (salt kept in memory only), no IPs, no cookies
    CREATE TABLE IF NOT EXISTS visits (day TEXT, visitor TEXT, PRIMARY KEY (day, visitor));
    CREATE TABLE IF NOT EXISTS pageviews (day TEXT, path TEXT, source TEXT, n INTEGER, PRIMARY KEY (day, path, source));
  `);
  return db;
}

export const meta = {
  get: (db, k) => db.prepare("SELECT v FROM meta WHERE k = ?").get(k)?.v ?? null,
  set: (db, k, v) => db.prepare("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(k, String(v)),
};

export function logEvent(db, kind, data) {
  db.prepare("INSERT INTO events (ts, kind, data) VALUES (?, ?, ?)").run(Date.now(), kind, JSON.stringify(data));
}

export function tx(db, fn) {
  db.exec("BEGIN");
  try { const r = fn(); db.exec("COMMIT"); return r; }
  catch (e) { db.exec("ROLLBACK"); throw e; }
}
