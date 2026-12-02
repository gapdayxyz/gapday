// Visitor counts without tracking: no cookies, no third party, and no IP is ever stored.
// A visitor is HMAC(ip + user agent) with a random salt that lives only in memory and changes every UTC day,
// so a hash can't be linked to a person or to the same person on another day (the approach Plausible uses).
import crypto from "node:crypto";

const BOT = /bot|crawl|spider|slurp|headless|preview|facebookexternalhit|embedly|whatsapp|telegram|discord|slack|curl|wget|python|go-http|node-fetch|axios|monitor|lighthouse|pingdom|uptime|scan/i;
let salt = { day: "", key: null };
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Source: ?ref= / ?utm_source= if given, else the referring site's host (own domain ignored), else "" (direct). */
export function sourceOf(url, referer, ownHost) {
  const tag = url.searchParams.get("ref") || url.searchParams.get("utm_source");
  if (tag) return tag.toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 40);
  try {
    const h = new URL(referer).hostname.replace(/^www\./, "");
    if (h && h !== String(ownHost || "").replace(/^www\./, "").split(":")[0]) return h.replace(/^t\.co$/, "x.com").slice(0, 60);
  } catch { /* no or bad referer */ }
  return "";
}

export function trackVisit(db, { ip, ua, referer, url, host }, now = Date.now()) {
  if (!ua || BOT.test(ua)) return false;
  const day = dayOf(now);
  if (salt.day !== day) {
    salt = { day, key: crypto.randomBytes(32) };
    db.prepare("DELETE FROM visits WHERE day < ?").run(dayOf(now - 60 * 864e5)); // keep 60 days of counts
  }
  const visitor = crypto.createHmac("sha256", salt.key).update(`${ip}|${ua}`).digest("hex").slice(0, 20);
  const path = url.pathname === "/index.html" ? "/" : url.pathname.slice(0, 60);
  db.prepare("INSERT OR IGNORE INTO visits (day, visitor) VALUES (?, ?)").run(day, visitor);
  db.prepare(`INSERT INTO pageviews (day, path, source, n) VALUES (?, ?, ?, 1)
    ON CONFLICT(day, path, source) DO UPDATE SET n = n + 1`).run(day, path, sourceOf(url, referer, host));
  return true;
}

export function visitStats(db, days = 14, now = Date.now()) {
  const from = dayOf(now - (days - 1) * 864e5);
  const v = new Map(db.prepare("SELECT day, COUNT(*) n FROM visits WHERE day >= ? GROUP BY day").all(from).map((r) => [r.day, r.n]));
  const pv = new Map(db.prepare("SELECT day, SUM(n) n FROM pageviews WHERE day >= ? GROUP BY day").all(from).map((r) => [r.day, r.n]));
  const daily = Array.from({ length: days }, (_, i) => { const d = dayOf(now - (days - 1 - i) * 864e5); return { day: d, visitors: v.get(d) || 0, pageviews: pv.get(d) || 0 }; });
  const sources = db.prepare("SELECT CASE source WHEN '' THEN '(direct)' ELSE source END source, SUM(n) n FROM pageviews WHERE day >= ? GROUP BY source ORDER BY n DESC LIMIT 20").all(from);
  const pages = db.prepare("SELECT path, SUM(n) n FROM pageviews WHERE day >= ? GROUP BY path ORDER BY n DESC LIMIT 10").all(from);
  return { days, totals: { visitors: daily.reduce((a, d) => a + d.visitors, 0), pageviews: daily.reduce((a, d) => a + d.pageviews, 0) }, daily, sources, pages };
}
