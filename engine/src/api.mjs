// HTTP API (JSON). No framework; every route is listed in ROUTES.
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { config, CHAIN_ID, POOL_MANAGER, USDG } from "./config.mjs";
import { status } from "./calendar.mjs";
import { board, stockDetail, results, settledCycles, chainBenchmark, cycleView, replayCycle, runJobs, stats, replay, sparks, flow, series, RANGES, OPEN_FALLBACK_DELAY, cyclesAround } from "./cycles.mjs";
import { calendarFeed } from "./ics.mjs";
import { trackVisit, visitStats } from "./visits.mjs";
import { messageFor, submitPrediction, walletPredictions, leaderboard } from "./game.mjs";
import { resultCard } from "./card.mjs";
import { catalysts } from "./catalysts.mjs";
import { recentSignals } from "./signals.mjs";
import { cryptoLink } from "./cryptolink.mjs";
import { backfillOlder } from "./indexer.mjs";
import { meta } from "./db.mjs";

const MAX_BODY = 8 * 1024;
const err = (msg, s = 400) => Object.assign(new Error(msg), { status: s });

function cached(ms, fn) {
  let at = 0, val;
  return (...a) => { const now = Date.now(); if (now - at > ms) { val = fn(...a); at = now; } return val; };
}

export function makeApi(ctx) {
  const boardCached = cached(3000, () => board(ctx));
  const statsCached = cached(10000, () => stats(ctx));
  const sparksCached = cached(60000, () => sparks(ctx));
  const startedAt = Date.now();
  const proofCached = cached(5000, () => {
    const db = ctx.db;
    const last = db.prepare("SELECT block, ts, symbol, price, usd, side, tx FROM swaps ORDER BY block DESC, log_index DESC LIMIT 1").get();
    const counts = db.prepare("SELECT COUNT(*) n, MIN(ts) first, MAX(ts) last FROM swaps").get();
    return {
      chain: { name: "Robinhood Chain", chainId: CHAIN_ID, explorer: "https://robin.etherscan.io" },
      indexer: { block: ctx.indexed?.block ?? null, blockTime: ctx.indexed ? ctx.indexed.ts * 1000 : null, live: ctx.liveAt != null && Date.now() - ctx.liveAt < 120_000,
        startedAt, uptimeSec: Math.round((Date.now() - startedAt) / 1000) },
      lastTrade: last && { block: last.block, at: last.ts * 1000, symbol: last.symbol, price: last.price, usd: Math.round(last.usd), side: last.side, tx: last.tx },
      contracts: { poolManager: POOL_MANAGER, usdg: USDG },
      coverage: { pools: ctx.pools?.size ?? 0, stockTokens: db.prepare("SELECT COUNT(*) n FROM assets").get().n, swapsIndexed: counts.n,
        from: counts.first ? counts.first * 1000 : null, to: counts.last ? counts.last * 1000 : null,
        settledWeekends: db.prepare("SELECT COUNT(DISTINCT cycle) n FROM results").get().n },
      sources: [
        { name: "Stock token registry (official)", url: `${config.rhApi}/assets` },
        { name: "Stock token quotes (official)", url: `${config.rhApi}/prices` },
        { name: "Uniswap v4 PoolManager (Initialize + Swap events)", url: `https://robin.etherscan.io/address/${POOL_MANAGER}` },
        { name: "Robinhood Chain RPC", url: config.rpcUrls[0] },
        { name: "Earnings + US macro calendar (Nasdaq public JSON)", url: "https://www.nasdaq.com/market-activity/earnings" },
      ],
      repo: config.repoUrl || null,
    };
  });
  const stockCache = new Map();
  const historyCached = cached(60_000, () => ({
    cycles: settledCycles(ctx).map((c) => { const r = results(ctx, c.id); return r && { cycle: r.cycle, summary: r.summary }; }).filter(Boolean),
  }));
  const flowCache = new Map();
  const flowCached = (w) => { if (!flowCache.has(w)) flowCache.set(w, cached(8000, () => flow(ctx, w))); return flowCache.get(w)(); };
  const adminOk = (req) => {
    const a = Buffer.from(String(req.headers["x-admin-token"] || "")), b = Buffer.from(config.adminToken);
    return b.length > 0 && a.byteLength === b.byteLength && crypto.timingSafeEqual(a, b);
  };
  const admin = (req) => { if (!adminOk(req)) throw err("admin token required", 401); };

  const ROUTES = [
    ["GET", /^\/api\/health$/, () => {
      const lagSec = ctx.indexed ? Math.round(Date.now() / 1000 - ctx.indexed.ts) : null;
      // healthy = reached the chain head recently (a rewind for new pools replays old blocks on purpose)
      const ok = ctx.liveAt != null && Date.now() - ctx.liveAt < 120_000;
      return { ok, rewinding: !!ctx.rewinding, indexedBlock: ctx.indexed?.block ?? null, indexLagSec: lagSec,
        pools: ctx.pools?.size ?? 0, quotesAt: ctx.quotesFetched ?? null, phase: status(Date.now()).phase };
    }],
    ["GET", /^\/api\/status$/, () => {
      const st = status(Date.now());
      return { phase: st.phase, now: st.now, nextEventAt: st.nextEventAt, secondsToNext: st.secondsToNext,
        cycle: cycleView(st.cycle), previous: cycleView(st.previous), lastSettled: settledCycles(ctx)[0]?.id ?? null };
    }],
    ["GET", /^\/api\/board$/, () => boardCached()],
    ["GET", /^\/api\/stock\/([A-Za-z0-9.\-]{1,12})$/, ({ m }) => {
      const k = m[1].toUpperCase(), hit = stockCache.get(k);
      if (hit && Date.now() - hit.at < 8000) return hit.val;
      const val = stockDetail(ctx, k, Date.now(), boardCached());
      if (!val) throw err("unknown stock", 404);
      if (stockCache.size > 300) stockCache.clear();
      stockCache.set(k, { at: Date.now(), val });
      return val;
    }],
    ["GET", /^\/api\/results\/latest$/, () => results(ctx) ?? Promise.reject(err("no settled cycle yet", 404))],
    ["GET", /^\/api\/results\/(\d{4}-\d{2}-\d{2})$/, ({ m }) => results(ctx, m[1]) ?? Promise.reject(err("cycle not settled", 404))],
    ["GET", /^\/api\/cycles$/, () => ({ cycles: settledCycles(ctx) })],
    ["GET", /^\/api\/stats$/, () => statsCached()],
    ["GET", /^\/api\/sparks$/, () => sparksCached()],
    ["GET", /^\/api\/catalysts$/, () => catalysts(ctx)],
    // Everything a skeptic needs to check that the numbers are real: live chain position, a real last trade,
    // the contracts and APIs the data comes from. All links resolve on public explorers / endpoints.
    ["GET", /^\/api\/proof$/, () => proofCached()],
    ["GET", /^\/api\/signals$/, ({ url }) => {
      const type = url.searchParams.get("type"), symbol = url.searchParams.get("symbol");
      if (type && !["spike", "whale", "momentum", "dislocation"].includes(type)) throw err("unknown signal type");
      if (symbol && !/^[A-Za-z0-9.\-]{1,12}$/.test(symbol)) throw err("bad symbol");
      return { signals: recentSignals(ctx, { type, symbol: symbol?.toUpperCase() ?? null }) };
    }],
    ["GET", /^\/api\/crypto$/, () => cryptoLink(ctx)],
    ["GET", /^\/api\/history$/, () => historyCached()],
    ["POST", /^\/api\/admin\/backfill$/, ({ req, url }) => {
      admin(req);
      const days = Math.min(44, Math.max(1, Number(url.searchParams.get("days")) || 14)); // prune keeps 45 days
      if (ctx.backfilling) return { started: false, reason: "already running" };
      backfillOlder(ctx, days, ctx.log)
        .then(async (n) => {
          ctx.log?.(`history backfill done (+${n} swaps)`);
          // score every past gap the new history now covers, so the track record fills itself
          const now = Date.now();
          for (const c of cyclesAround(now, days, 0)) {
            if (c.open + OPEN_FALLBACK_DELAY > now || meta.get(ctx.db, `settled_${c.id}`) || c.close < now - (days - 1) * 86400_000) continue;
            try { const rows = await replayCycle(ctx, c.id); ctx.log?.(`history: scored ${c.id} (${rows.length} stocks)`); }
            catch (e) { ctx.log?.(`history: ${c.id} failed: ${e.message}`); }
          }
        })
        .catch((e) => ctx.log?.(`history backfill failed: ${e.message}`));
      return { started: true, days };
    }],
    ["GET", /^\/api\/series$/, ({ url }) => {
      const range = url.searchParams.get("range") || "1d";
      if (!Object.hasOwn(RANGES, range)) throw err(`range must be one of ${Object.keys(RANGES).join(", ")}`);
      const syms = [...new Set(String(url.searchParams.get("symbols") || "").toUpperCase().split(",").map((s) => s.trim()).filter(Boolean))].slice(0, 4);
      if (!syms.length) throw err("symbols required");
      const known = new Set(ctx.db.prepare("SELECT symbol FROM assets").all().map((a) => a.symbol));
      const bad = syms.filter((s) => !known.has(s));
      if (bad.length) throw err(`unknown stock: ${bad.join(", ")}`, 404);
      return series(ctx, syms, range);
    }],
    ["GET", /^\/api\/flow$/, ({ url }) => {
      const w = Number(url.searchParams.get("window")) || 3600;
      if (![900, 3600, 14400, 86400].includes(w)) throw err("window must be 900, 3600, 14400 or 86400");
      return flowCached(w);
    }],
    ["GET", /^\/api\/replay\/(latest|\d{4}-\d{2}-\d{2})$/, ({ m }) =>
      replay(ctx, m[1] === "latest" ? null : m[1]) ?? Promise.reject(err("no settled weekend to replay", 404))],
    ["GET", /^\/api\/tape$/, ({ url }) => {
      const limit = Math.min(60, Math.max(1, Number(url.searchParams.get("limit")) || 30));
      const since = Number(url.searchParams.get("since")) || 0;
      const rows = ctx.db.prepare(`SELECT s.block, s.log_index, s.symbol, s.ts, s.price, s.usd, s.side, s.tx FROM swaps s
        WHERE s.usd >= 5 AND (s.block > ? OR ?) ORDER BY s.block DESC, s.log_index DESC LIMIT ?`).all(since, since ? 0 : 1, limit);
      return { trades: rows.map((r) => ({ id: `${r.block}-${r.log_index}`, block: r.block, symbol: r.symbol, at: r.ts * 1000,
        price: r.price, usd: Math.round(r.usd), side: r.side, tx: r.tx })) };
    }],
    ["GET", /^\/api\/leaderboard$/, ({ url }) => {
      const c = url.searchParams.get("cycle");
      if (c && !/^\d{4}-\d{2}-\d{2}$/.test(c)) throw err("bad cycle");
      return { cycle: c, leaders: leaderboard(ctx, c), benchmark: chainBenchmark(ctx, c) };
    }],
    ["GET", /^\/api\/predict\/message$/, ({ url }) => messageFor(ctx, Object.fromEntries(url.searchParams))],
    ["POST", /^\/api\/predict$/, ({ body }) => submitPrediction(ctx, body)],
    ["GET", /^\/api\/predictions\/(0x[0-9a-fA-F]{40})$/, ({ m }) => ({ wallet: m[1].toLowerCase(), predictions: walletPredictions(ctx, m[1]) })],
    ["GET", /^\/api\/card\/(latest|\d{4}-\d{2}-\d{2})\.svg$/, ({ m, res }) => {
      const r = results(ctx, m[1] === "latest" ? null : m[1]);
      if (!r && m[1] !== "latest") throw err("cycle not settled", 404); // never cache an empty card for a real date
      const svg = resultCard(r);
      res.writeHead(200, { ...SECURITY, "content-type": "image/svg+xml; charset=utf-8", "cache-control": "public, max-age=300" });
      res.end(svg);
      return SENT;
    }],
    ["GET", /^\/api\/admin\/visits$/, ({ req, url }) => { admin(req); return visitStats(ctx.db, Math.min(90, Math.max(1, Number(url.searchParams.get("days")) || 14))); }],
    ["GET", /^\/api\/calendar\.ics$/, ({ url, res }) => {
      const once = url.searchParams.has("once");
      const body = calendarFeed({ site: config.siteUrl, once });
      res.writeHead(200, { ...SECURITY, "content-type": "text/calendar; charset=utf-8", "cache-control": "public, max-age=3600",
        "content-disposition": `${once ? "attachment" : "inline"}; filename="gapday.ics"` });
      res.end(body);
      return SENT;
    }],
    ["POST", /^\/api\/admin\/jobs$/, async ({ req }) => { admin(req); return { done: await runJobs(ctx) }; }],
    ["POST", /^\/api\/admin\/replay\/(\d{4}-\d{2}-\d{2})$/, async ({ req, m, url }) => {
      admin(req);
      const rows = await replayCycle(ctx, m[1], { force: url.searchParams.get("force") === "1" });
      return { cycle: m[1], stocks: rows.length };
    }],
    ["GET", /^\/api\/admin\/state$/, ({ req }) => {
      admin(req);
      return { swapsNext: meta.get(ctx.db, "swaps_next"), poolsScanned: meta.get(ctx.db, "pools_scanned"),
        swaps: ctx.db.prepare("SELECT COUNT(*) n FROM swaps").get().n,
        events: ctx.db.prepare("SELECT ts, kind, data FROM events ORDER BY id DESC LIMIT 30").all() };
    }],
  ];

  // per-IP rate limit on API calls (static files are not counted)
  const hits = new Map();
  const limited = (ip, cost, perMin) => {
    const now = Date.now(), k = `${ip}:${perMin}`;
    let h = hits.get(k);
    if (!h || now - h.t > 60_000) { h = { t: now, n: 0 }; hits.set(k, h); }
    h.n += cost;
    if (hits.size > 20_000) for (const [key, v] of hits) if (now - v.t > 60_000) hits.delete(key); // drop expired windows only
    return h.n > perMin;
  };
  // Behind a reverse proxy set TRUST_PROXY=1: the client is the hop the proxy appended (the last one), not the first.
  const clientIp = (req) => {
    if (config.trustProxy) { const hops = String(req.headers["x-forwarded-for"] || "").split(",").map((s) => s.trim()).filter(Boolean); if (hops.length) return hops.at(-1); }
    return req.socket.remoteAddress || "?";
  };

  const server = http.createServer(async (req, res) => {
    res.setHeader("access-control-allow-origin", config.corsOrigin);
    res.setHeader("access-control-allow-headers", "content-type, x-admin-token");
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
    res.setHeader("x-content-type-options", "nosniff");
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
    let url = null;
    try {
      try { url = new URL(req.url, "http://x"); } catch { throw err("bad request URL"); }
      const ip = clientIp(req);
      if (!url.pathname.startsWith("/api/") && req.method === "GET" && config.webDir) {
        // count page loads (not assets) for the owner's visitor stats; never blocks or breaks a page
        if (/^\/(index\.html|privacy)?$/.test(url.pathname)) {
          try { trackVisit(ctx.db, { ip, ua: req.headers["user-agent"], referer: req.headers.referer, url, host: req.headers.host }); }
          catch (e) { ctx.log?.(`visit count failed: ${e.message}`); }
        }
        return serveStatic(url.pathname, res, url);
      }
      if (limited(ip, 1, 240) || (req.method === "POST" && limited(ip, 1, 30))) throw err("too many requests", 429);
      let m, route;
      for (const r of ROUTES) if (r[0] === req.method && (m = url.pathname.match(r[1]))) { route = r; break; }
      if (!route) throw err("not found", 404);
      let body = {};
      if (req.method === "POST") {
        const raw = await readBody(req);
        if (raw.length) { try { body = JSON.parse(raw); } catch { throw err("body must be JSON"); } }
      }
      const out = await route[2]({ req, res, m, url, body });
      if (out === SENT) return;
      send(res, 200, out);
    } catch (e) {
      if (!e.status) ctx.log?.(`api error ${req.method} ${url?.pathname ?? req.url}: ${e.stack || e.message}`);
      send(res, e.status || 500, { error: e.status ? e.message : "internal error" });
    }
  });
  return server;
}

const SENT = Symbol("sent");

// Serves the website folder (WEB_DIR) for local preview. Production can put nginx in front instead.
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".ico": "image/x-icon", ".json": "application/json", ".webmanifest": "application/manifest+json", ".txt": "text/plain; charset=utf-8" };
// Security headers for every page and API response (what securityheaders.com / Mozilla Observatory / Lighthouse look for).
// style-src needs 'unsafe-inline' because the UI sets inline style attributes (positions, colors); scripts stay 'self' only.
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com", "img-src 'self' data:", "connect-src 'self'",
  "frame-ancestors 'self'", "base-uri 'self'", "form-action 'self'", "object-src 'none'", "manifest-src 'self'",
].join("; ");
const SECURITY = {
  "content-security-policy": CSP,
  "x-frame-options": "SAMEORIGIN",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
};
const hsts = () => (config.siteUrl.startsWith("https://") ? { "strict-transport-security": "max-age=31536000; includeSubDomains" } : {});

// gzip / brotli for text, remembered per file version so it is compressed once
const COMPRESSIBLE = /^(text\/|application\/(json|javascript|manifest\+json)|image\/svg)/;
const packed = new Map();
function encode(req, type, buf, cacheKey) {
  const ae = String(req?.headers["accept-encoding"] || "");
  if (buf.length < 1024 || !COMPRESSIBLE.test(type)) return { body: buf, enc: null };
  const enc = /\bbr\b/.test(ae) ? "br" : /\bgzip\b/.test(ae) ? "gzip" : null;
  if (!enc) return { body: buf, enc: null };
  const k = cacheKey && `${enc}:${cacheKey}`;
  if (k && packed.has(k)) return { body: packed.get(k), enc };
  const body = enc === "br"
    ? zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: cacheKey ? 9 : 4 } })
    : zlib.gzipSync(buf, { level: cacheKey ? 9 : 5 });
  if (k) { if (packed.size > 200) packed.clear(); packed.set(k, body); }
  return { body, enc };
}

// Version links by content: a file's hash covers its own bytes AND the hashes of the files it links to,
// so changing barcode.js also changes app.js's URL (which imports it) and index.html's link to app.js.
const ASSET_REF = /(["'(])(\.{0,2}\/[\w./-]+\.(?:js|css))\?v=[\w-]+/g;
function withHashes(file, text, root, seen = new Set()) {
  return text.replace(ASSET_REF, (m, q, ref) => {
    const target = path.resolve(path.dirname(file), ref.startsWith("/") ? path.join(root, ref) : ref);
    const h = target.startsWith(root + path.sep) ? contentHash(target, root, seen) : null;
    return h ? `${q}${ref}?v=${h}` : m;
  });
}
function contentHash(file, root, seen = new Set()) {
  if (seen.has(file)) return "cycle";
  seen.add(file);
  try {
    let text = fs.readFileSync(file, "utf8");
    if (file.endsWith(".js") || file.endsWith(".css")) text = withHashes(file, text, root, seen);
    return crypto.createHash("sha256").update(text).digest("hex").slice(0, 10);
  } catch { return null; }
  finally { seen.delete(file); }
}

// Unknown pages: people get the HTML 404 page, scripts keep the JSON error.
function notFound(res, root) {
  const wantsHtml = /text\/html/.test(res.req?.headers?.accept || "");
  const page = root && path.join(root, "404.html");
  if (!wantsHtml || !page || !fs.existsSync(page)) return send(res, 404, { error: "not found" });
  const body = fs.readFileSync(page);
  res.writeHead(404, { ...SECURITY, ...hsts(), "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-length": body.length });
  res.end(body);
}

function serveStatic(pathname, res, url) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return send(res, 400, { error: "bad path" }); }
  if (rel === "/robots.txt") return sendText(res, "text/plain; charset=utf-8", `User-agent: *\nAllow: /\nDisallow: /api/\n${config.siteUrl ? `Sitemap: ${config.siteUrl}/sitemap.xml\n` : ""}`);
  if (rel === "/sitemap.xml" && config.siteUrl) return sendText(res, "application/xml; charset=utf-8",
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${config.siteUrl}/</loc><changefreq>hourly</changefreq></url><url><loc>${config.siteUrl}/privacy</loc><changefreq>monthly</changefreq></url></urlset>\n`);
  if (rel.endsWith("/")) rel += "index.html";
  if (rel === "/privacy") rel = "/privacy.html"; // clean URL for the privacy & terms page
  const root = path.resolve(config.webDir);
  const file = path.resolve(root, "." + rel);
  if (!file.startsWith(root + path.sep)) return notFound(res, root);
  fs.stat(file, (se, st) => {
    if (se || !st.isFile()) return notFound(res, root);
    fs.readFile(file, (e, buf) => {
      if (e) return notFound(res, root);
      const ext = path.extname(file), type = TYPES[ext] || "application/octet-stream";
      // Asset links carry ?v=<content hash>, rewritten here from whatever version the source says.
      // That makes the year-long immutable cache safe: a changed file always gets a new URL.
      if (ext === ".html" || ext === ".js" || ext === ".css") buf = Buffer.from(withHashes(file, buf.toString("utf8"), root));
      if (ext === ".html" && config.siteUrl) {
        // absolute URLs for social cards and the canonical link once the public domain is known
        const page = `${config.siteUrl}${rel === "/index.html" ? "/" : rel.replace(/\.html$/, "")}`;
        buf = Buffer.from(buf.toString("utf8")
          .replaceAll('content="/assets/', `content="${config.siteUrl}/assets/`)
          .replace("</title>", `</title>\n  <link rel="canonical" href="${page}">\n  <meta property="og:url" content="${page}">`));
      }
      // versioned files (?v=N) never change under the same URL; images change rarely
      const cache = ext === ".html" ? "no-store"
        : url?.searchParams.has("v") ? "public, max-age=31536000, immutable"
        : /\.(png|jpg|webp|ico|svg)$/.test(ext) ? "public, max-age=86400" : "no-cache";
      const { body, enc } = encode(res.req, type, buf, crypto.createHash("sha1").update(buf).digest("hex"));
      res.writeHead(200, { ...SECURITY, ...hsts(), "content-type": type, "cache-control": cache, vary: "accept-encoding",
        "last-modified": st.mtime.toUTCString(), ...(enc ? { "content-encoding": enc } : {}), "content-length": body.length });
      res.end(body);
    });
  });
}

function sendText(res, type, text) {
  res.writeHead(200, { ...SECURITY, ...hsts(), "content-type": type, "cache-control": "public, max-age=3600" });
  res.end(text);
}

function send(res, code, obj) {
  if (res.headersSent) return res.end();
  const type = "application/json; charset=utf-8";
  const { body, enc } = encode(res.req, type, Buffer.from(JSON.stringify(obj)));
  res.writeHead(code, { ...SECURITY, ...hsts(), "content-type": type, "cache-control": "no-store", vary: "accept-encoding", ...(enc ? { "content-encoding": enc } : {}) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > MAX_BODY) { reject(err("body too large", 413)); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
