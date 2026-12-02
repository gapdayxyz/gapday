// Daily database backup: a consistent snapshot (VACUUM INTO works while the engine keeps writing), gzipped,
// the newest KEEP days kept. Usage: node backup.mjs <db path> <backup dir>
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { pipeline } from "node:stream/promises";

const [DB = "/var/lib/gapday/engine.db", DIR = "/var/backups/gapday"] = process.argv.slice(2);
const KEEP = Number(process.env.KEEP || 7);
fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });

const day = new Date().toISOString().slice(0, 10);
const raw = path.join(DIR, `engine-${day}.db`), gz = `${raw}.gz`;
fs.rmSync(raw, { force: true });
const db = new DatabaseSync(DB, { readOnly: true });
db.exec(`VACUUM INTO '${raw.replace(/'/g, "''")}'`);
db.close();

// sanity check before keeping it: the copy opens and has data
const check = new DatabaseSync(raw, { readOnly: true });
const swaps = check.prepare("SELECT COUNT(*) n FROM swaps").get().n, results = check.prepare("SELECT COUNT(*) n FROM results").get().n;
check.close();
if (!swaps) throw new Error("backup has no swaps, not keeping it");

await pipeline(fs.createReadStream(raw), zlib.createGzip({ level: 6 }), fs.createWriteStream(gz, { mode: 0o600 }));
fs.rmSync(raw);

const old = fs.readdirSync(DIR).filter((f) => /^engine-\d{4}-\d{2}-\d{2}\.db\.gz$/.test(f)).sort().reverse().slice(KEEP);
for (const f of old) fs.rmSync(path.join(DIR, f));
console.log(`backup ok: ${gz} (${(fs.statSync(gz).size / 1e6).toFixed(1)} MB, ${swaps} swaps, ${results} results), removed ${old.length} old`);
