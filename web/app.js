// GAPDAY front end. Talks to the engine API on the same origin.
import { mountHands } from "./hands.js?v=27";
import { initMotion } from "./motion.js?v=27";
import { gapChart, lineColors, rangeStats, fmtUsd, fmtPct, compact } from "./tvchart.js?v=1";
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, signal: AbortSignal.timeout(20000), headers: { "content-type": "application/json", ...(opts.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status });
  return j;
}

const usd = (x, d = 2) => (x == null ? "—" : `$${Number(x).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`);
const compactUsd = (x) => (x == null ? "—" : `$${Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(x)}`);
// sign only when the rounded value isn't zero (no "−0.00%")
const pctTxt = (x, d = 2) => { if (x == null || !Number.isFinite(x)) return "—"; const r = Number(x.toFixed(d)); return `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r).toFixed(d)}%`; };
const cls = (x) => (x == null || Math.abs(x) < 0.005 ? "" : x > 0 ? "up" : "down"); // 0.00% stays neutral
const ET = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", minute: "2-digit" });
// second clock for an international audience: UTC (24 h), never the visitor's local zone
const UTC = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const ago = (ms) => { const s = Math.max(0, Math.round((Date.now() - ms) / 1000)); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ago`; };
const badge = (sym) => `<span class="mono-badge" aria-hidden="true">${esc(sym.slice(0, 4))}</span>`;
const ICON_GO = `<svg class="i go" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>`;
const ICON_CHECK = `<svg class="i" viewBox="0 0 24 24" aria-label="right"><path d="M20 6 9 17l-5-5"/></svg>`;
const ICON_X = `<svg class="i" viewBox="0 0 24 24" aria-label="wrong"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;
const ICON_WAVE = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>`;

// Enter opens a focused row, but never when the key belongs to a button/link inside it
function onRowEnter(container, rowSel, fn) {
  container.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const row = e.target.closest(rowSel);
    if (!row || e.target !== row) return;
    e.preventDefault();
    fn(row);
  });
}
// re-render a list without throwing keyboard focus back to <body>
function keepFocus(container, render) {
  const a = document.activeElement;
  const inside = a && container.contains(a) && a !== container;
  const row = inside ? a.closest("[data-sym]") : null;
  const sym = row?.dataset.sym, isStar = inside && a.matches("[data-star]");
  render();
  if (!sym) return;
  const again = container.querySelector(`[data-sym="${CSS.escape(sym)}"]`);
  const target = isStar ? again?.querySelector("[data-star]") || container.querySelector(`[data-star="${CSS.escape(sym)}"]`) : again;
  target?.focus({ preventScroll: true });
}

const state = { status: null, board: null, results: null, sort: "move", q: "", hideThin: true, wallet: null };

/* ---------- color scales ---------- */
const mix = (a, b, t) => { const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); const x = p(a), y = p(b);
  return `rgb(${x.map((v, i) => Math.round(v + (y[i] - v) * t)).join(",")})`; };
const relLum = (rgb) => { const [r, g, b] = rgb.match(/\d+/g).map(Number).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
// dark text when it contrasts better than white does
const textOn = (rgb) => { const L = relLum(rgb); return (1.05 / (L + 0.05)) >= ((L + 0.05) / 0.05) ? null : "#0b0b0b"; };
function heatColor(p, base = "#202020", pos = "#f4f4f1", neg = "#d42127") {
  if (p == null) return { bg: base, fg: textOn(mix(base, base, 0)) }; // no data: still pick readable text for the base
  const t = clamp(Math.abs(p) / 3, 0, 1) ** 0.8;
  const bg = mix(base, p >= 0 ? pos : neg, t);
  return { bg, fg: textOn(bg) };
}

/* ---------- count-up ---------- */
function countTo(el, to, fmt = (v) => Math.round(v).toLocaleString("en-US")) {
  if (to == null) { el.textContent = "—"; return; }
  const from = Number(el.dataset.v || 0);
  el.dataset.v = to;
  if (reduced || from === to) { el.textContent = fmt(to); return; }
  const t0 = performance.now(), dur = 1100;
  const step = (now) => { const k = Math.min(1, (now - t0) / dur), e = 1 - (1 - k) ** 3; el.textContent = fmt(from + (to - from) * e); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}

/* ---------- hero ambience: falling slips + parallax ---------- */
function makeSlips() {
  if (reduced) return;
  const box = $("#slips");
  for (let i = 0; i < 18; i++) {
    const s = document.createElement("i");
    s.className = `slip${i % 3 ? " w" : ""}`;
    s.style.left = `${Math.random() * 100}%`;
    s.style.animationDuration = `${9 + Math.random() * 10}s`;
    s.style.animationDelay = `${-Math.random() * 18}s`;
    s.style.setProperty("--dx", `${-80 + Math.random() * 160}px`);
    s.style.setProperty("--rot", `${(Math.random() > 0.5 ? 1 : -1) * (300 + Math.random() * 500)}deg`);
    box.append(s);
  }
}
const hands = mountHands($("#hands-canvas"), { reduced });
// the number between the fingertips: SPY's live gap (or chain vs official while markets are open)
function updateHands() {
  const b = state.board; if (!b) return;
  const s = b.stocks.find((x) => x.symbol === "SPY"); if (!s) return;
  const trading = b.phase === "trading";
  hands.setGap(trading ? "SPY · CHAIN VS WALL ST" : "SPY · WEEKEND GAP", pctTxt(metric(s)), `${usd(s.chain?.price)} on chain`);
}

/* ---------- status + countdown ---------- */
// "Friday" most weeks, but Thursday before a Good Friday, Wednesday before Thanksgiving, etc.
const closeLabel = () => { const c = state.status?.cycle; return c ? new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "long" }).format(c.closeAt) + "’s" : "the last"; };
const PHASE_TEXT = { trading: "Markets open · weekend starts in", weekend: "Wall Street is closed · calls lock in", locked: "Calls locked · Monday open in" };
async function loadStatus() {
  const prev = state.status;
  state.status = await api("/api/status");
  if (prev && (prev.lastSettled !== state.status.lastSettled || prev.phase !== state.status.phase)) {
    safe(loadResults); safe(loadLeaders); safe(loadReplay); safe(loadHistory); safe(loadBoard);
  }
  $("#phase-label").textContent = PHASE_TEXT[state.status.phase] || state.status.phase;
  state.clockSkew = Date.now() - state.status.now;
  renderTimeline();
  if (state.status.phase === "weekend" && $("#call-msg").className === "call-msg ") setMsg("");
  refreshCallButtons();
}
function tickCountdown() {
  const st = state.status; if (!st) return;
  let s = Math.max(0, Math.round((st.nextEventAt - (Date.now() - (state.clockSkew || 0))) / 1000));
  if (s === 0 && Date.now() - (tickCountdown.last || 0) > 8000) { tickCountdown.last = Date.now(); loadStatus().catch(() => {}); }
  const d = Math.floor(s / 86400); s %= 86400;
  const h = String(Math.floor(s / 3600)).padStart(2, "0"), m = String(Math.floor((s % 3600) / 60)).padStart(2, "0"), sec = String(s % 60).padStart(2, "0");
  $("#countdown").textContent = `${d ? d + "d " : ""}${h}:${m}:${sec}`;
}

/* ---------- timeline ---------- */
const fmtBoth = (ms) => (ms ? `${ET.format(ms)} ET (${UTC.format(ms)} UTC)` : "—");
const STEPS = [
  { t: "Friday close", body: (c) => `At ${fmtBoth(c?.closeAt)} the engine snapshots the official price of every stock token. That is the line every weekend move is measured from.${c?.halfDayClose ? " This one is a 1 PM half day." : ""}` },
  { t: "Weekend tape", body: () => `The exchange is closed, but tokens keep changing hands on Uniswap v4. Every swap is priced in USD, junk pools are filtered out, and the board shows each stock’s gap against ${closeLabel()} close, live.` },
  { t: "Calls lock", body: (c) => `At ${fmtBoth(c?.lockAt)} two things freeze: your call, and the chain’s own call (the volume-weighted price at that minute).` },
  { t: "Monday verdict", body: (c) => `At ${fmtBoth(c?.openAt)} the official open comes in. The chain’s call and every player’s call get scored, and the result card goes out.` },
];
let selectedStep = null;
function renderTimeline() {
  const st = state.status; if (!st) return;
  const nowIdx = st.phase === "trading" ? -1 : st.phase === "weekend" ? 1 : 2, c = st.cycle;
  $$(".step").forEach((b, i) => { b.classList.toggle("done", i <= nowIdx); b.classList.toggle("now", i === nowIdx); });
  $('[data-time="close"]').textContent = `${ET.format(c.closeAt)} ET`;
  $('[data-time="lock"]').textContent = `${ET.format(c.lockAt)} ET`;
  $('[data-time="open"]').textContent = `${ET.format(c.openAt)} ET`;
  const f = st.phase === "trading" ? 0 : Math.min(1, (Date.now() - c.closeAt) / (c.openAt - c.closeAt));
  $("#track-fill").style.width = `${Math.round(f * 100)}%`;
  $("#faq-times").textContent = `Calls open when Wall Street closes: ${st.phase === "trading" ? "next on" : "this round opened"} ${fmtBoth(c.closeAt)}. They lock at ${fmtBoth(c.lockAt)}, and the verdict lands a minute after the open at ${fmtBoth(c.openAt)}. Holidays and half days shift these times; the countdown at the top is always current.`;
  showStep(selectedStep ?? Math.max(0, nowIdx));
}
function showStep(i) {
  selectedStep = i;
  $$(".step").forEach((b, k) => b.setAttribute("aria-selected", String(k === i)));
  $("#step-panel").innerHTML = `<b>${esc(STEPS[i].t)}</b>${esc(STEPS[i].body(state.status?.cycle))}`;
}
$$(".step").forEach((b, i) => b.addEventListener("click", () => showStep(i)));

/* ---------- tape + whale toasts ---------- */
let tapeLast = 0;
const seen = new Set();
async function loadTape() {
  const first = !tapeLast;
  const j = await api(`/api/tape?limit=${first ? 12 : 20}${first ? "" : `&since=${tapeLast}`}`);
  const list = $("#tape");
  if (first) list.innerHTML = "";
  for (const t of j.trades.filter((t) => !seen.has(t.id)).reverse()) {
    seen.add(t.id);
    const li = document.createElement("li");
    if (!first) li.className = "new";
    li.dataset.at = t.at;
    li.innerHTML = `<span class="sym">${esc(t.symbol)}</span><span class="${t.side}">${t.side === "buy" ? "BUY" : "SELL"}</span>
      <span>${usd(t.price)}</span><span class="usd">${usd(t.usd, 0)}</span><span class="ago">${ago(t.at)}</span>`;
    list.prepend(li);
    tapeLast = Math.max(tapeLast, t.block);
    if (!first) { heatFlash(t); dispatchEvent(new CustomEvent("gap:trade", { detail: t })); }
    if (!first && !quietToasts() && t.usd >= 2500 && Date.now() - (loadTape.lastToast || 0) > 8000 && (loadTape.lastToast = Date.now())) toast(`${ICON_WAVE}<span><b>${esc(t.symbol)}</b> ${t.side === "buy" ? "bought" : "sold"} ${usd(t.usd, 0)} on chain at ${usd(t.price)}</span>`);
  }
  while (list.children.length > 12) list.lastElementChild.remove();
  if (tapeLast) $("#tape-block").textContent = `block ${tapeLast.toLocaleString("en-US")}`;
}
// ambient trade/signal pop-ups would cover the content on a phone; actions (copied, saved, locked) still toast
const quietToasts = () => matchMedia("(max-width: 700px)").matches;
const tickAgo = () => $$("#tape li[data-at]").forEach((li) => { const a = li.querySelector(".ago"); if (a) a.textContent = ago(+li.dataset.at); });
function toast(html) {
  const box = $("#toasts");
  if (box.children.length >= 3) box.firstElementChild.remove();
  const t = document.createElement("div");
  t.className = "toast"; t.innerHTML = html;
  box.append(t);
  setTimeout(() => { t.classList.add("out"); setTimeout(() => t.remove(), 320); }, 5200);
}

/* ---------- stats counters ---------- */
async function loadStats() {
  const s = await api("/api/stats");
  for (const el of $$("[data-count]")) {
    const v = s[el.dataset.count];
    countTo(el, v, el.hasAttribute("data-usd") ? compactUsd : undefined);
  }
}

/* ---------- board, heatmap, SPY ---------- */
const metric = (s) => (state.board?.phase === "trading" ? s.premiumPct : s.gapPct);
async function loadBoard() {
  state.board = await api("/api/board");
  renderBoard(); renderMarquee(); renderHeat(); updateHands(); fillPicker(); renderSpy(); renderVersus(); renderWatch(); renderPaletteIfOpen(); checkAlerts(); renderBreadth();
}
function renderBoard() { keepFocus($("#board-body"), renderBoardNow); }
function renderBoardNow() {
  const b = state.board; if (!b) return;
  const inGap = b.phase !== "trading";
  $("#gap-h").textContent = inGap ? "Gap vs Fri close" : "Chain vs official";
  $("#board-note").textContent = inGap
    ? `Live gap between each token’s on-chain price and ${closeLabel()} official close. Click a stock for its chart.`
    : `Markets are open, so this shows how far the on-chain price sits from the official quote. When the bell rings (${state.status ? ET.format(state.status.cycle.closeAt) + " ET" : "at the close"}), the column turns into the gap.`;
  const q = state.q.toLowerCase();
  const hit = (s) => !q || s.symbol.toLowerCase().includes(q) || (s.name || "").toLowerCase().includes(q);
  const thin = (s) => !(s.chain && s.chain.confidence !== "low");
  let rows = b.stocks.filter((s) => (s.chain || s.official) && hit(s) && (!state.onlyWatch || watch.has(s.symbol)));
  const hiddenThin = state.hideThin ? rows.filter(thin).length : 0;
  if (state.hideThin) rows = rows.filter((s) => !thin(s));
  const by = {
    move: (x, y) => Math.abs(metric(y) ?? -1) - Math.abs(metric(x) ?? -1),
    volume: (x, y) => (y.chain?.volumeUsd || 0) - (x.chain?.volumeUsd || 0),
    az: (x, y) => x.symbol.localeCompare(y.symbol),
  }[state.sort];
  rows.sort(by);
  const body = $("#board-body");
  if (!rows.length) {
    const why = hiddenThin ? `${hiddenThin} ${hiddenThin === 1 ? "match is" : "matches are"} hidden because the on-chain data is thin. Turn off “Hide thin data” to see ${hiddenThin === 1 ? "it" : "them"}.`
      : state.onlyWatch && !watch.size ? "Your watchlist is empty. Tap the star next to a stock to add it."
      : q ? `No stock matches “${esc(state.q)}”. Try a ticker like NVDA or a name like Tesla.` : "No stocks to show yet.";
    body.innerHTML = `<tr><td colspan="7" class="muted">${why}</td></tr>`; return;
  }
  body.innerHTML = rows.slice(0, 80).map((s) => {
    const m = metric(s);
    return `<tr class="click" data-sym="${esc(s.symbol)}" tabindex="0" aria-label="${esc(s.symbol)} details">
      <td class="star-c">${starBtn(s.symbol)}</td>
      <td><div class="stock">${badge(s.symbol)}<div><b>${esc(s.symbol)}${recentSignalFor(s.symbol) ? `<span class="sbadge" title="${esc(recentSignalFor(s.symbol).title)}">signal</span>` : ""}</b><small>${esc(s.name)}</small></div></div></td>
      <td class="r">${usd(s.official?.tokenPrice)}</td><td class="r">${usd(s.chain?.price)}</td>
      <td class="r gap ${cls(m)}">${pctTxt(m)}</td><td class="r hide-sm">${s.chain ? s.chain.trades : "—"}</td>
      <td class="r hide-sm"><span class="badge ${s.chain?.confidence || "low"}">${s.chain?.confidence || "none"}</span> ${ICON_GO}</td></tr>`;
  }).join("");
}
$("#board-body").addEventListener("click", (e) => { const st = e.target.closest("[data-star]"); if (st) { e.stopPropagation(); toggleWatch(st.dataset.star); return; } const tr = e.target.closest("tr[data-sym]"); if (tr) openStock(tr.dataset.sym); });
onRowEnter($("#board-body"), "tr[data-sym]", (tr) => openStock(tr.dataset.sym));
$("#q").addEventListener("input", (e) => { state.q = e.target.value.trim(); renderBoard(); });
$("#thin").addEventListener("change", (e) => { state.hideThin = e.target.checked; renderBoard(); });
$$("#board .seg button").forEach((b) => b.addEventListener("click", () => {
  $$("#board .seg button").forEach((x) => x.classList.toggle("on", x === b)); state.sort = b.dataset.sort; renderBoard();
}));
addEventListener("keydown", (e) => { if (e.key === "/" && !/input|select|textarea/i.test(document.activeElement.tagName)) { e.preventDefault(); $("#q").focus(); $("#board").scrollIntoView(); } });

function renderMarquee() {
  const items = state.board.stocks.filter((s) => s.chain && s.chain.confidence !== "low").slice(0, 24);
  if (!items.length) return;
  const html = items.map((s) => `<span><b>${esc(s.symbol)}</b>${usd(s.chain.price)} <span class="${cls(metric(s))}">${pctTxt(metric(s))}</span></span>`).join("");
  $("#marquee").innerHTML = html + html;
}

/* ---------- heatmap: squarified treemap grouped by sector (Finviz / TradingView style) ---------- */
const SECTORS = [
  ["Index & ETFs", "SPY QQQ SOXX TTEQ INDA EWY SGOV IWM DIA VTI ARKK SMH XLK XLF EEM"],
  ["Chips", "NVDA AMD INTC SNDK SKHY TSM QCOM MU CRDO LITE AVGO ARM CBRS ASML SMCI MRVL TXN"],
  ["AI & Cloud", "CRWV NBIS ANT IREN WYFI MDB NET DDOG PLTR ORCL DELL IBM MSFT ZM SNOW CRM ADBE NOW"],
  ["Big Tech", "META AMZN GOOGL GOOG AAPL NFLX TSLA BABA SHOP UBER"],
  ["Crypto", "MSTR GLXY CRCL COIN HOOD MARA RIOT BMNR"],
  ["Consumer & Meme", "AMC GME TTWO BB HIMS LULU RBLX SNAP F NKE DIS SBUX"],
  ["Metals & Energy", "GLD SLV GDX USO RUN BE OKLO GEV XOM CVX"],
  ["Defense & Space", "LMT HII GE SPCX BA AUR RTX NOC RKLB"],
  ["Health", "PFE UNH MRNA LLY JNJ NVO"],
];
const sectorOf = new Map();
SECTORS.forEach(([n, list]) => list.split(" ").forEach((s) => sectorOf.set(s, n)));
const sectorName = (s) => sectorOf.get(s) || "Other";

const heat = { color: "move", size: "volume", filter: "all", spot: 0, flashes: true, zoom: null, sparks: {}, tiles: [], rects: new Map() };

function squarify(items, x, y, w, h, out = []) {
  const total = items.reduce((a, b) => a + b.v, 0);
  if (!total || w <= 1 || h <= 1) return out;
  const k = (w * h) / total;
  const rest = items.map((it) => ({ it, a: it.v * k }));
  const worst = (row, side) => { let s = 0, mx = 0, mn = Infinity; for (const r of row) { s += r.a; mx = Math.max(mx, r.a); mn = Math.min(mn, r.a); } return Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn)); };
  let row = [];
  const place = () => {
    const s = row.reduce((a, r) => a + r.a, 0);
    if (w >= h) { const cw = s / h; let yy = y; for (const r of row) { const rh = r.a / cw; out.push({ item: r.it, x, y: yy, w: cw, h: rh }); yy += rh; } x += cw; w -= cw; }
    else { const rh = s / w; let xx = x; for (const r of row) { const rw = r.a / rh; out.push({ item: r.it, x: xx, y, w: rw, h: rh }); xx += rw; } y += rh; h -= rh; }
    row = [];
  };
  while (rest.length) {
    const side = Math.min(w, h), next = rest[0];
    if (!row.length || worst([...row, next], side) <= worst(row, side)) { row.push(next); rest.shift(); } else place();
  }
  if (row.length) place();
  return out;
}

const sparkPath = (pts, W, H, pad = 2) => {
  const v = pts.filter((p) => p != null); if (v.length < 2) return null;
  const lo = Math.min(...v), hi = Math.max(...v), span = hi - lo || 1;
  let d = "", first = true;
  pts.forEach((p, i) => { if (p == null) return; const x = (i / (pts.length - 1)) * W, y = H - pad - ((p - lo) / span) * (H - 2 * pad); d += `${first ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`; first = false; });
  return { d, lo, hi, first: v[0], last: v.at(-1) };
};
async function loadSparks() { heat.sparks = (await api("/api/sparks")).sparks; renderHeat(); renderWatch(); }

const sizeVal = (s) => heat.size === "equal" ? 1 : heat.size === "trades" ? Math.max(1, s.chain.trades) ** 0.8 : Math.max(20, s.chain.volumeUsd) ** 0.62;
function tileColor(s, maxTrades) {
  if (heat.color === "activity") { const t = clamp((s.chain?.trades || 0) / (maxTrades || 1), 0, 1); const bg = mix("#1e1e1e", "#d42127", t ** 0.7); return { bg, fg: textOn(bg) }; }
  // thin data never goes past half strength, so one illiquid pool can't light up like a real move
  const v = metric(s) * (state.board.phase === "trading" ? 2 : 1);
  return heatColor(s.chain?.confidence === "low" ? clamp(v, -1.5, 1.5) : v, "#262626");
}

function renderHeat() {
  if (!state.board) return;
  const all = state.board.stocks.filter((s) => s.chain && metric(s) != null && Math.abs(metric(s)) < 40)
    .sort((a, b) => b.chain.volumeUsd - a.chain.volumeUsd).slice(0, 60);
  heat.tiles = all;
  const lim = state.board.phase === "trading" ? "1.5" : "3";
  $("#heat-scale").innerHTML = heat.color === "move" ? `<span>−${lim}%</span><i></i><span>0</span><i class="pos"></i><span>+${lim}%</span>`
    : `<span>fewer trades</span><i style="background:linear-gradient(90deg,#1e1e1e,#e5262a)"></i><span>more</span>`;
  const grid = $("#heat-grid");
  if (!all.length) { heat.rects.forEach((el) => el.remove()); heat.rects.clear(); grid.innerHTML = `<p class="muted">Not enough on-chain trading right now.</p>`; return; }
  grid.querySelector(".muted")?.remove();

  // groups
  const byG = new Map();
  for (const s of all) { const g = sectorName(s.symbol); if (!byG.has(g)) byG.set(g, []); byG.get(g).push({ s, v: sizeVal(s) }); }
  let groups = [...byG].map(([name, items]) => ({ name, items: items.sort((a, b) => b.v - a.v), v: items.reduce((a, b) => a + b.v, 0) })).sort((a, b) => b.v - a.v);
  if (heat.zoom && !groups.some((g) => g.name === heat.zoom)) heat.zoom = null;
  if (heat.zoom) groups = groups.filter((g) => g.name === heat.zoom);
  renderCrumbs();

  const W = grid.clientWidth, H = grid.clientHeight;
  const maxTrades = Math.max(...all.map((s) => s.chain.trades));
  const want = new Set();
  const node = (key, cls, tiny = false) => {
    want.add(key);
    let el = heat.rects.get(key);
    const tag = cls === "tile" && !tiny ? "BUTTON" : "DIV";
    if (el && el.tagName !== tag) { el.remove(); heat.rects.delete(key); el = null; }
    if (!el) { el = document.createElement(tag.toLowerCase()); if (tag === "DIV" && cls === "tile") el.setAttribute("aria-hidden", "true"); el.className = cls; el.dataset.key = key; grid.append(el); heat.rects.set(key, el); if (!reduced) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300 }); }
    return el;
  };
  const place = (el, r) => { el.style.left = `${r.x}px`; el.style.top = `${r.y}px`; el.style.width = `${Math.max(0, r.w)}px`; el.style.height = `${Math.max(0, r.h)}px`; };

  for (const g of squarify(groups, 0, 0, W, H)) {
    const head = g.h > 70 && g.w > 80 ? 22 : 0;
    const ge = node(`g:${g.item.name}`, "tm-group");
    place(ge, { x: g.x + 1, y: g.y + 1, w: g.w - 2, h: g.h - 2 });
    // sector move: weighted by size, but thin (low-confidence) prints don't get to drag the whole sector
    const solid = g.item.items.filter((t) => t.s.chain.confidence !== "low");
    const basis = solid.length ? solid : g.item.items;
    const wavg = basis.reduce((a, t) => a + metric(t.s) * t.v, 0) / basis.reduce((a, t) => a + t.v, 0);
    ge.innerHTML = head ? `<button class="tm-head" data-zoom="${esc(g.item.name)}" aria-label="Zoom into ${esc(g.item.name)}" title="${esc(g.item.name)} ${pctTxt(wavg)}"><em class="tm-name">${esc(g.item.name.toUpperCase())}</em>
      ${g.w > 150 ? `<span class="${cls(wavg)}">${pctTxt(wavg)}</span>` : ""}${heat.zoom ? "" : `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg>`}</button>` : "";
    ge.title = head ? "" : g.item.name;
    for (const t of squarify(g.item.items, g.x + 2, g.y + 2 + head, g.w - 4, g.h - 4 - head)) {
      const s = t.item.s, m = metric(s), c = tileColor(s, maxTrades);
      const el = node(`t:${s.symbol}`, "tile", t.w < 26 || t.h < 26);
      el.dataset.sym = s.symbol;
      place(el, { x: t.x + 1, y: t.y + 1, w: t.w - 2, h: t.h - 2 });
      el.style.background = c.bg; el.style.color = c.fg || "";
      const pass = heat.filter === "all" || (heat.filter === "up" ? m > 0 : m < 0);
      el.classList.toggle("dim", !pass || Math.abs(m) < heat.spot);
      el.classList.toggle("thin", s.chain.confidence === "low");
      el.setAttribute("aria-label", `${s.symbol} ${pctTxt(m)}, ${sectorName(s.symbol)}`);
      const mn = Math.min(t.w, t.h), fs = clamp(mn / 3.6, 9, 46);
      const showSym = t.w > 26 && t.h > 16, showPct = t.w > 38 && t.h > 34, big = t.w > 150 && t.h > 96;
      const sp = big && heat.sparks[s.symbol] ? sparkPath(heat.sparks[s.symbol], 200, 50) : null;
      el.innerHTML = `${sp ? `<svg class="mini" viewBox="0 0 200 50" preserveAspectRatio="none" aria-hidden="true"><path d="${sp.d}" fill="none" stroke="${c.fg ? "#0b0b0b" : "#f4f4f1"}" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>` : ""}
        <span class="ping"></span>
        <span class="tm-in">${showSym ? `<b style="font-size:${fs.toFixed(0)}px">${esc(s.symbol)}</b>` : ""}${showPct ? `<span class="pct" style="font-size:${clamp(fs * 0.5, 10, 20).toFixed(0)}px">${pctTxt(m)}</span>` : ""}
        ${big ? `<small>${usd(s.chain.price)} · ${compactUsd(s.chain.volumeUsd)}</small>` : ""}</span>`;
    }
  }
  for (const [key, el] of heat.rects) if (!want.has(key)) { el.remove(); heat.rects.delete(key); }
}

function renderCrumbs() {
  $("#tm-crumbs").innerHTML = heat.zoom
    ? `<button data-zoom="">All sectors</button><span aria-hidden="true">›</span><b>${esc(heat.zoom)}</b>`
    : `<b>All sectors</b><span class="dim">· click a sector name to zoom</span>`;
}

// hover card with the stock, its 24 h line and its sector peers
const pop = $("#tm-pop"), heatGrid = $("#heat-grid");
function showPop(sym, e) {
  const s = state.board?.stocks.find((x) => x.symbol === sym); if (!s) return;
  const m = metric(s), sec = sectorName(sym);
  const sp = heat.sparks[sym] ? sparkPath(heat.sparks[sym], 240, 56, 3) : null;
  const ch = sp ? (sp.last / sp.first - 1) * 100 : null;
  const peers = heat.tiles.filter((x) => sectorName(x.symbol) === sec && x.symbol !== sym).slice(0, 5);
  pop.innerHTML = `<div class="p-head"><div><b>${esc(sym)}</b><span>${esc(s.name)}</span></div><p class="mono ${cls(m)}">${pctTxt(m)}</p></div>
    ${sp ? `<svg viewBox="0 0 240 56" preserveAspectRatio="none" class="p-spark" aria-hidden="true"><path d="${sp.d} L240 56 L0 56 Z" fill="rgba(229,38,42,.14)"/><path d="${sp.d}" fill="none" stroke="#e5262a" stroke-width="1.8"/></svg>` : ""}
    <div class="p-grid"><span>Chain</span><b>${usd(s.chain?.price)}</b><span>Official</span><b>${usd(s.official?.tokenPrice)}</b>
      <span>Volume</span><b>${compactUsd(s.chain?.volumeUsd)}</b><span>24 h chain</span><b class="${cls(ch)}">${pctTxt(ch)}</b></div>
    ${peers.length ? `<p class="p-sec">${esc(sec)}</p>${peers.map((p) => `<div class="p-peer"><span>${esc(p.symbol)}</span><i style="width:${clamp(Math.abs(metric(p)) * 30, 3, 90)}px" class="${metric(p) < 0 ? "neg" : ""}"></i><span class="mono ${cls(metric(p))}">${pctTxt(metric(p))}</span></div>`).join("")}` : ""}
    <p class="p-hint">${s.chain?.confidence === "low" ? "Thin data · " : ""}Click to open</p>`;
  pop.hidden = false;
  movePop(e);
}
function movePop(e) {
  const pw = pop.offsetWidth, ph = pop.offsetHeight;
  let x = e.clientX + 18, y = e.clientY + 18;
  if (x + pw > innerWidth - 8) x = e.clientX - pw - 18;
  if (y + ph > innerHeight - 8) y = innerHeight - ph - 8;
  pop.style.transform = `translate(${x}px, ${y}px)`;
}
let popSym = null;
heatGrid.addEventListener("pointermove", (e) => {
  const t = e.target.closest(".tile");
  if (!t) { pop.hidden = true; popSym = null; return; }
  if (t.dataset.sym !== popSym) { popSym = t.dataset.sym; showPop(popSym, e); } else movePop(e);
});
heatGrid.addEventListener("pointerleave", () => { pop.hidden = true; popSym = null; });
heatGrid.addEventListener("click", (e) => {
  const z = e.target.closest("[data-zoom]"); if (z) { heat.zoom = z.dataset.zoom || null; pop.hidden = true; renderHeat(); return; }
  const t = e.target.closest(".tile"); if (t) openStock(t.dataset.sym);
});
$("#tm-crumbs").addEventListener("click", (e) => { const z = e.target.closest("[data-zoom]"); if (z) { heat.zoom = null; renderHeat(); } });
heatGrid.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && heat.zoom) { heat.zoom = null; renderHeat(); return; }
  const dirs = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
  const d = dirs[e.key]; if (!d) return;
  e.preventDefault();
  const cur = document.activeElement.closest(".tile"); if (!cur) return;
  const c = cur.getBoundingClientRect(), cx = c.left + c.width / 2, cy = c.top + c.height / 2;
  let best = null, bestScore = Infinity;
  for (const t of $$(".tile", heatGrid)) {
    if (t === cur) continue;
    const r = t.getBoundingClientRect(), dx = r.left + r.width / 2 - cx, dy = r.top + r.height / 2 - cy;
    const along = dx * d[0] + dy * d[1]; if (along <= 0) continue;
    const score = along + Math.abs(dx * d[1] + dy * d[0]) * 2;
    if (score < bestScore) { bestScore = score; best = t; }
  }
  best?.focus();
});
heatGrid.addEventListener("focusin", (e) => { const t = e.target.closest(".tile"); if (t) { const r = t.getBoundingClientRect(); showPop(t.dataset.sym, { clientX: r.right - 10, clientY: r.top }); } });
heatGrid.addEventListener("focusout", () => { pop.hidden = true; });

$$("#heat [data-color]").forEach((b) => b.addEventListener("click", () => { $$("#heat [data-color]").forEach((x) => x.classList.toggle("on", x === b)); heat.color = b.dataset.color; renderHeat(); }));
$$("#heat [data-size]").forEach((b) => b.addEventListener("click", () => { $$("#heat [data-size]").forEach((x) => x.classList.toggle("on", x === b)); heat.size = b.dataset.size; renderHeat(); }));
$$("#heat [data-filter]").forEach((b) => b.addEventListener("click", () => { $$("#heat [data-filter]").forEach((x) => x.classList.toggle("on", x === b)); heat.filter = b.dataset.filter; renderHeat(); }));
$("#spot").addEventListener("input", (e) => { heat.spot = +e.target.value / 100; $("#spot-out").textContent = pctTxt(heat.spot).replace("+", ""); renderHeat(); });
$("#flashes").addEventListener("change", (e) => { heat.flashes = e.target.checked; });
new ResizeObserver(() => renderHeat()).observe(heatGrid);

function heatFlash(t) {
  if (!heat.flashes) return;
  const tile = heat.rects.get(`t:${t.symbol}`); if (!tile) return;
  tile.classList.remove("flash-buy", "flash-sell"); void tile.offsetWidth;
  tile.classList.add(t.side === "buy" ? "flash-buy" : "flash-sell");
  const ping = $(".ping", tile); if (!ping) return;
  ping.textContent = `${t.side === "buy" ? "+" : "−"}${compactUsd(t.usd)}`;
  ping.classList.add("show"); clearTimeout(ping._t); ping._t = setTimeout(() => ping.classList.remove("show"), 1600);
}

let spyLoadedAt = 0;
async function renderSpy() {
  const s = state.board.stocks.find((x) => x.symbol === "SPY");
  if (!s) return;
  const trading = state.board.phase === "trading";
  $("#spy-label").textContent = trading ? "SPY · chain vs official" : `SPY · gap vs ${closeLabel()} close`;
  const m = metric(s);
  const el = $("#spy-num");
  countTo(el, m, (v) => pctTxt(v));
  el.className = `spy-num mono ${cls(m)}`;
  $("#spy-sub").textContent = `${usd(s.chain?.price)} on chain · ${s.chain?.trades ?? 0} trades in the window · S&P 500 ETF token`;
  if (Date.now() - spyLoadedAt < 5 * 60_000) return;
  try {
    const d = await api("/api/stock/SPY");
    spyLoadedAt = Date.now();
    const pts = d.series.slice(-96);
    if (pts.length > 2) {
      const lo = Math.min(...pts.map((p) => p.price)), hi = Math.max(...pts.map((p) => p.price)), W = 300, H = 56;
      const path = pts.map((p, i) => `${i ? "L" : "M"}${((i / (pts.length - 1)) * W).toFixed(1)} ${(H - ((p.price - lo) / (hi - lo || 1)) * (H - 6) - 3).toFixed(1)}`).join(" ");
      $("#spy-spark").innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
        <path d="${path} L${W} ${H} L0 ${H} Z" fill="rgba(229,38,42,.12)"/><path class="line" d="${path}" fill="none" stroke="#e5262a" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`;
    }
  } catch { /* sparkline is decoration */ }
}

/* ---------- drawer ---------- */
let drawerReq = 0, drawerReturn = null;
async function openStock(sym) {
  const my = ++drawerReq;
  const d = $("#drawer");
  $("#drawer-body").innerHTML = `<p class="dim">Loading ${esc(sym)}…</p>`;
  d.classList.add("open"); d.setAttribute("aria-hidden", "false");
  if (!d.dataset.open) drawerReturn = document.activeElement;
  d.dataset.open = "1";
  setTimeout(() => $(".icon-btn", d).focus(), 0);
  try {
    const s = await api(`/api/stock/${encodeURIComponent(sym)}`);
    if (my !== drawerReq) return; // a newer stock was opened meanwhile
    const refs = s.refs || {}, last = s.history?.[0];
    const m = s.phase === "trading" ? s.premiumPct : s.gapPct;
    setTimeout(() => drawDrawerChart(s.symbol, "1d"), 0);
    $("#drawer-body").innerHTML = `
      <p class="eyebrow"><span class="dot small"></span>${esc(s.name)}</p>
      <h3 class="d-title" id="d-title">${esc(s.symbol)}</h3>
      ${drawerActions(s)}
      <div class="d-kv">
        <div><p>Official</p><b>${usd(s.official?.tokenPrice)}</b></div>
        <div><p>Chain now</p><b>${usd(s.chain?.price)}</b></div>
        <div><p>${s.phase === "trading" ? "vs official" : "Gap vs Fri"}</p><b class="${cls(m)}">${pctTxt(m)}</b></div>
      </div>
      <div class="d-ranges" role="group" aria-label="Range">${["1h", "4h", "1d", "3d", "1w"].map((r) => `<button data-drange="${r}" class="${r === "1d" ? "on" : ""}">${r}</button>`).join("")}</div>
      <div class="d-bc" id="d-bc" data-sym="${esc(s.symbol)}"><p class="dim">Loading chart…</p></div>
      <p class="dim small-t">Hairline blocks are on-chain volume, the line is the on-chain price. Hover or use ← → to read any point.</p>
      ${last ? `<p>Last gap (${new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(Date.parse(last.cycle))} open): chain called <b class="mono">${pctTxt(last.chainGapPct)}</b>, it opened <b class="mono">${pctTxt(last.actualGapPct)}</b>${last.directionHit == null ? "" : last.directionHit ? " · direction right" : " · direction wrong"}.</p>` : ""}
      <h4>Largest trades, last 24 h</h4>
      <div class="d-trades">${(s.largestTrades24h || []).map((t) => `<a href="https://robin.etherscan.io/tx/${esc(t.tx)}" target="_blank" rel="noopener">
        <span>${ET.format(t.at)} ET</span><span class="${t.side}">${t.side}</span><span>${usd(t.usd, 0)}</span>
        <svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7"/><path d="M7 7h10v10"/></svg></a>`).join("") || `<p class="dim">No trades in the last 24 hours.</p>`}</div>`;
  } catch (e) {
    $("#drawer-body").innerHTML = `<p class="miss">Could not load ${esc(sym)}: ${esc(e.message)}</p>`;
  }
}
function closeDrawer() { const d = $("#drawer"); d.classList.remove("open"); d.setAttribute("aria-hidden", "true"); delete d.dataset.open; drawerReturn?.focus?.({ preventScroll: true }); drawerReturn = null; }
$$("[data-close]").forEach((el) => el.addEventListener("click", closeDrawer));
addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!$("#remind-pop").hidden) { closeRemind(); return; }       // small pop-ups first
    if (!$("#mnav").hidden) { closeMenu(); return; }
    if (!$("#kmodal").hidden) { closePalette(); return; }          // then the palette
    if ($("#drawer").classList.contains("open")) { closeDrawer(); return; }
    if (heat.zoom) { heat.zoom = null; renderHeat(); }           // then heatmap zoom
    return;
  }
  if (e.key === "Tab") {                                            // keep Tab inside the open dialog
    const box = !$("#kmodal").hidden ? $("#kmodal .kbox") : $("#drawer").classList.contains("open") ? $("#drawer .drawer-panel") : null;
    if (!box) return;
    const f = $$("button:not([disabled]), a[href], input, select, [tabindex='0']", box).filter((x) => x.offsetParent);
    if (!f.length) return;
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f.at(-1).focus(); }
    else if (!e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); }
  }
});

function lineChart(series, refs) {
  if (!series?.length) return `<p class="dim">Not enough trades to draw a chart yet.</p>`;
  const W = 600, H = 236, P = 8;
  const lines = [refs.close, refs.lock, refs.open].filter(Boolean).map((r) => r.price);
  const ys = series.map((p) => p.price).concat(lines);
  const lo = Math.min(...ys), hi = Math.max(...ys), span = hi - lo || 1;
  const t0 = series[0].t, t1 = series.at(-1).t;
  const x = (t) => P + ((t - t0) / (t1 - t0 || 1)) * (W - 2 * P);
  const y = (v) => H - P - ((v - lo) / span) * (H - 2 * P);
  const pts = series.map((p) => `${x(p.t).toFixed(1)},${y(p.price).toFixed(1)}`).join(" ");
  const hline = (r, color, dash) => (r ? `<line x1="${P}" x2="${W - P}" y1="${y(r.price)}" y2="${y(r.price)}" stroke="${color}" stroke-width="1" ${dash ? 'stroke-dasharray="4 5"' : ""} opacity="0.8"/>` : "");
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Price chart">
    ${hline(refs.close, "#8c8c88", true)}${hline(refs.lock, "#e5262a")}${hline(refs.open, "#f4f4f1")}
    <polyline fill="none" stroke="#e5262a" stroke-width="2" points="${pts}" vector-effect="non-scaling-stroke"/>
    <text x="${W - P}" y="14" text-anchor="end" fill="#8c8c88" font-size="11" font-family="JetBrains Mono">${usd(hi)}</text>
    <text x="${W - P}" y="${H - 2}" text-anchor="end" fill="#8c8c88" font-size="11" font-family="JetBrains Mono">${usd(lo)}</text></svg>`;
}

/* ---------- rewind ---------- */
const rw = { data: null, i: 0, playing: false, speed: 1, timer: null };
async function loadReplay() {
  try { rw.data = await api("/api/replay/latest"); }
  catch (e) { $("#rw-tiles").innerHTML = `<p class="muted">${e.status === 404 ? "No finished weekend to replay yet." : "Replay unavailable right now."}</p>`; return; }
  const d = rw.data;
  $("#rw-range").max = d.frames.length - 1;
  $("#rw-tiles").innerHTML = d.stocks.map((s) => `<button class="rw-tile" data-sym="${esc(s.symbol)}" aria-label="${esc(s.symbol)}"><b>${esc(s.symbol)}</b><span>—</span></button>`).join("");
  drawFrame(0);
}
function frameLabel(ms) {
  const c = rw.data.cycle;
  if (ms >= c.openAt) return "Monday open · the verdict";
  if (ms >= c.lockAt) return "Calls locked · waiting for the bell";
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "long" }).format(ms);
  return `${day} · Wall Street closed, chain trading`;
}
function drawFrame(i) {
  const d = rw.data; if (!d) return;
  rw.i = i; $("#rw-range").value = i;
  const ms = d.frames[i], final = ms >= d.cycle.openAt;
  $("#rw-time").textContent = `${ET.format(ms)} ET`;
  $("#rw-phase").textContent = frameLabel(ms);
  const tiles = $$("#rw-tiles .rw-tile");
  const now = d.stocks.map((s, k) => {
    const g = final ? s.actualGapPct : s.gaps[i];
    const c = heatColor(g, "#d9d7d0", "#111111", "#d42127");
    const t = tiles[k];
    t.style.background = c.bg;
    t.style.color = c.fg || "#fff";
    t.querySelector("span").textContent = pctTxt(g);
    return { s, g };
  });
  const top = now.filter((x) => x.g != null).sort((a, b) => Math.abs(b.g) - Math.abs(a.g)).slice(0, 6);
  const max = Math.max(1, ...top.map((x) => Math.abs(x.g)));
  $("#rw-movers").innerHTML = top.map((x) => `<li><span>${esc(x.s.symbol)}</span><span class="bar ${x.g < 0 ? "neg" : ""}" style="width:${(Math.abs(x.g) / max) * 100}%"></span><span class="v">${pctTxt(x.g)}</span></li>`).join("");
  const fin = $("#rw-final");
  if (final) {
    const called = d.stocks.filter((s) => s.chainGapPct != null);
    const hits = called.filter((s) => s.directionHit).length;
    fin.innerHTML = `<span class="stamp">${esc(ET.format(d.cycle.openAt).toUpperCase())}</span><br>Of the ${called.length} most traded stocks, the chain called <b>${hits}</b> directions right at the lock (${esc(ET.format(d.cycle.lockAt))} ET).`;
    fin.classList.add("show");
  } else fin.classList.remove("show");
}
function setPlaying(on) {
  rw.playing = on;
  $("#rw-icon").innerHTML = on ? `<path d="M6 4h4v16H6zM14 4h4v16h-4z"/>` : `<path d="M6 3 20 12 6 21Z"/>`;
  $("#rw-play").setAttribute("aria-label", on ? "Pause replay" : "Play replay");
  clearInterval(rw.timer);
  if (on) rw.timer = setInterval(() => {
    const n = rw.i + rw.speed;
    if (n >= rw.data.frames.length - 1) { drawFrame(rw.data.frames.length - 1); setPlaying(false); return; }
    drawFrame(n);
  }, 260);
}
$("#rw-play").addEventListener("click", () => { if (!rw.data) return; if (!rw.playing && rw.i >= rw.data.frames.length - 1) drawFrame(0); setPlaying(!rw.playing); });
$("#rw-range").addEventListener("input", (e) => { setPlaying(false); drawFrame(+e.target.value); });
$$("#rewind .seg button").forEach((b) => b.addEventListener("click", () => { $$("#rewind .seg button").forEach((x) => x.classList.toggle("on", x === b)); rw.speed = +b.dataset.speed; }));
$("#rw-tiles").addEventListener("click", (e) => { const t = e.target.closest(".rw-tile"); if (t) openStock(t.dataset.sym); });
// auto-play once when the section first scrolls into view
new IntersectionObserver((es, o) => es.forEach((e) => { if (e.isIntersecting && rw.data && !reduced) { setPlaying(true); o.disconnect(); } }), { threshold: 0.4 }).observe($("#rewind"));

/* ---------- verdict ---------- */
async function loadResults(cycle) {
  try { state.results = await api(cycle ? `/api/results/${encodeURIComponent(cycle)}` : "/api/results/latest"); } catch (e) { if (e.status !== 404) throw e; state.results = null; }
  const r = state.results;
  if (!r) {
    $("#verdict-note").textContent = "No weekend has been scored yet. The first verdict lands Monday at 9:30 AM ET.";
    $("#verdict-body").innerHTML = `<tr><td colspan="6" class="muted">Nothing scored yet.</td></tr>`;
    $("#verdict-share").href = xIntent("Wall St. closes. The chain doesn’t. Live weekend gaps for tokenized stocks on Robinhood Chain.");
    return;
  }
  const s = r.summary;
  const usedChain = r.stocks.some((x) => x.sources?.close === "chain" || x.sources?.open === "chain");
  $("#verdict-note").textContent = `Gap into the ${new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(Date.parse(r.cycle.id))} open. Calls counted only where the chain had real volume at lock.${usedChain ? " Close and open for this weekend were rebuilt from on-chain prices." : ""}`;
  $("#s-hits").textContent = s.called ? `${s.directionHits}/${s.called}` : "—";
  $("#s-hits-sub").textContent = s.directionAccuracyPct != null ? `${s.directionAccuracyPct}% of confident calls got the direction` : "";
  $("#s-miss").textContent = s.medianAbsErrorPp != null ? s.medianAbsErrorPp.toFixed(2) : "—";
  const conf = r.stocks.filter((x) => x.chainGapPct != null && x.confidence !== "low");
  const best = [...conf].sort((a, b) => Math.abs(a.errorPp) - Math.abs(b.errorPp))[0];
  if (best) { $("#s-best").textContent = best.symbol; $("#s-best-sub").textContent = `called ${pctTxt(best.chainGapPct)}, opened ${pctTxt(best.actualGapPct)}`; }
  const rows = conf.length ? conf : r.stocks.filter((x) => x.chainGapPct != null);
  $("#verdict-body").innerHTML = rows.slice(0, 30).map((x) => `<tr class="click" data-sym="${esc(x.symbol)}" tabindex="0">
    <td><div class="stock">${badge(x.symbol)}<div><b>${esc(x.symbol)}</b><small>${esc(x.confidence || "")} data</small></div></div></td>
    <td class="r">${usd(x.close)}</td><td class="r ${cls(x.chainGapPct)}">${pctTxt(x.chainGapPct)}</td>
    <td class="r ${cls(x.actualGapPct)}">${pctTxt(x.actualGapPct)}</td><td class="r hide-sm">${x.errorPp == null ? "—" : Math.abs(x.errorPp).toFixed(2) + " pp"}</td>
    <td class="r ${x.directionHit ? "hit" : "miss"}">${x.directionHit == null ? "—" : x.directionHit ? ICON_CHECK : ICON_X}</td></tr>`).join("");
  foldList($("#verdict-body"), 6);
  $("#verdict-chart").innerHTML = barChart(conf.slice(0, 8));
  $("#card-link").href = `/api/card/${r.cycle.id}.svg`;
  const day = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" }).format(Date.parse(r.cycle.id));
  $("#verdict-share").href = xIntent(s.called
    ? `Wall St. was closed. The chain kept trading and called ${s.directionHits} of ${s.called} stock openings right (${s.directionAccuracyPct}%) for ${day}’s open.${best ? ` Closest: $${best.symbol}, called ${pctTxt(best.chainGapPct)}, opened ${pctTxt(best.actualGapPct)}.` : ""}`
    : "Wall St. closes. The chain doesn’t. Live weekend gaps for tokenized stocks on Robinhood Chain.");
}
$("#verdict-body").addEventListener("click", (e) => { const tr = e.target.closest("tr[data-sym]"); if (tr) openStock(tr.dataset.sym); });
onRowEnter($("#verdict-body"), "tr[data-sym]", (tr) => openStock(tr.dataset.sym));
function barChart(rows) {
  if (!rows.length) return `<p class="dim">No confident calls to chart.</p>`;
  const W = 560, H = 250, mid = H / 2 - 6, max = Math.max(...rows.flatMap((r) => [Math.abs(r.chainGapPct), Math.abs(r.actualGapPct)]), 0.5);
  const bw = W / rows.length, scale = (mid - 18) / max;
  const bars = rows.map((r, i) => {
    const x = i * bw + bw * 0.18, w = bw * 0.3;
    const b = (v, dx, color) => { const h = Math.abs(v) * scale; const y = v >= 0 ? mid - h : mid;
      return `<rect class="bar ${v < 0 ? "neg" : ""}" x="${x + dx}" y="${y}" width="${w}" height="${Math.max(h, 1.5)}" rx="3" fill="${color}" style="transition-delay:${i * 60}ms"/>`; };
    return b(r.chainGapPct, 0, "#e5262a") + b(r.actualGapPct, w + 4, "#f4f4f1") +
      `<text x="${x + w}" y="${H - 4}" text-anchor="middle" fill="#8c8c88" font-size="11" font-family="JetBrains Mono">${esc(r.symbol)}</text>`;
  }).join("");
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Bar chart of chain call versus actual open"><line x1="0" x2="${W}" y1="${mid}" y2="${mid}" stroke="rgba(255,255,255,.15)"/>${bars}</svg>`;
}

/* ---------- call monday ---------- */
function fillPicker() {
  const sel = $("#pick");
  if (sel.options.length) return;
  const liquid = state.board.stocks.filter((s) => s.chain).sort((a, b) => (b.chain.volumeUsd || 0) - (a.chain.volumeUsd || 0));
  const rest = state.board.stocks.filter((s) => !s.chain).sort((a, b) => a.symbol.localeCompare(b.symbol));
  sel.innerHTML = [...liquid, ...rest].map((s) => `<option value="${esc(s.symbol)}">${esc(s.symbol)} · ${esc(s.name)}</option>`).join("");
  // the S&P 500 is the call everyone understands; the drawer's "Call it" can still preselect any stock
  if ([...sel.options].some((o) => o.value === "SPY")) sel.value = "SPY";
  updateCall();
}
function score(predBps, actBps) {
  const err = Math.abs(predBps - actBps);
  const hit = (Math.abs(predBps) < 10 && Math.abs(actBps) < 10) || Math.sign(predBps) === Math.sign(actBps);
  return (hit ? 50 : 0) + Math.max(0, Math.round(100 - err / 5));
}
function updateCall() {
  const bps = +$("#call-range").value, act = +$("#what-if").value;
  $("#call-out").textContent = pctTxt(bps / 100);
  $("#whatif-out").textContent = pctTxt(act / 100);
  $("#score-out").textContent = `${score(bps, act)} pts`;
  $("#call-sum").textContent = `${$("#pick").value || "—"} opens ${pctTxt(bps / 100)}`;
  renderVersus(); refreshCallButtons();
}
["#call-range", "#what-if", "#pick"].forEach((s) => $(s).addEventListener("input", updateCall));
function renderVersus() {
  const sym = $("#pick").value; if (!sym || !state.board) return;
  const s = state.board.stocks.find((x) => x.symbol === sym);
  const you = +$("#call-range").value / 100;
  const weekend = state.board.phase !== "trading";
  const rowsV = [
    ["You", you, "#e5262a", pctTxt(you)],
    ["Chain now", weekend ? s?.gapPct : null, "#111", weekend ? pctTxt(s?.gapPct) : state.status?.cycle ? `from ${ET.format(state.status.cycle.closeAt)}` : "after the close"],
    ["Crowd", s?.crowd?.medianPct ?? null, "#9a9993", s?.crowd ? `${pctTxt(s.crowd.medianPct)}` : "no calls"],
  ];
  $("#versus").innerHTML = rowsV.map(([k, v, c, label]) => `<div class="vs-row"><span>${k}</span><div class="vs-track">${v == null ? "" :
    `<i class="vs-dot" style="left:${clamp(50 + v * 10, 0, 100)}%;background:${c}"></i>`}</div><span class="mono">${esc(label)}</span></div>`).join("");
}

function setMsg(text, kind = "") { const m = $("#call-msg"); m.textContent = text; m.className = `call-msg ${kind}`; }
function refreshCallButtons() {
  const phase = state.status?.phase;
  $("#st-wallet").classList.toggle("ok", !!state.wallet);
  $("#submit").disabled = state.submitting || !(state.wallet && phase === "weekend");
  if (state.status?.cycle) $("#st-lock").textContent = `Call saved until ${ET.format(state.status.cycle.lockAt)} ET`;
  $("#call-remind").hidden = phase !== "trading"; // before the game opens, offer a reminder instead of a dead button
  // tell people up front when the button will work, wallet or not
  if (phase && phase !== "weekend" && !$("#call-msg").classList.contains("err") && !state.connecting) {
    setMsg(phase === "trading" ? `Calls open when Wall Street closes (${ET.format(state.status.cycle.closeAt)} ET). You can connect now and practise with the slider.` : `Calls are locked until the open (${ET.format(state.status.cycle.openAt)} ET).`);
  }
}
const hexUtf8 = (s) => "0x" + [...new TextEncoder().encode(s)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function loadMyCalls() {
  if (!state.wallet) return;
  try {
    const j = await api(`/api/predictions/${state.wallet}`);
    $("#my-calls").innerHTML = j.predictions.length ? `<p>Your recent calls</p><ul>${j.predictions.slice(0, 6).map((p) =>
      `<li>${esc(p.cycle)} · ${esc(p.symbol)} ${pctTxt(p.gapPct)}${p.points != null ? ` · ${p.points} pts` : ""}</li>`).join("")}</ul>` : "";
  } catch { /* optional */ }
}
// Sharing: X intent on every device, plus the phone's own share sheet where it exists.
const SITE = location.origin;
const xIntent = (text) => `https://x.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(SITE)}&via=gapdayxyz`;
function showCallShare(r) {
  const box = $("#call-share");
  const text = `My call: $${r.symbol} opens ${pctTxt(r.gapPct)} at the next open. Wall St. is closed, the chain isn’t. Can you beat the chain?`;
  box.innerHTML = `<a class="btn btn-x" href="${esc(xIntent(text))}" target="_blank" rel="noopener"><svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4l16 16"/><path d="M20 4 4 20"/></svg><span>Share your call on X</span></a>
    ${navigator.share ? `<button class="btn btn-ghost-light" id="call-native"><svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><path d="m16 6-4-4-4 4"/><path d="M12 2v13"/></svg><span>More ways to share</span></button>` : ""}`;
  box.hidden = false;
  $("#call-native")?.addEventListener("click", () => navigator.share({ title: "GAPDAY", text, url: SITE }).catch(() => {}));
}

// No injected wallet: on a phone, reopen this page inside a wallet app's browser; on a computer, point to an extension.
const isPhone = () => matchMedia("(pointer: coarse)").matches || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
function showWalletHelp() {
  const box = $("#wallet-help");
  const here = `${location.origin}${location.pathname}#call`, hostPath = `${location.host}${location.pathname}#call`;
  const opt = (href, name, sub) => `<a class="wh-opt" href="${esc(href)}" rel="noopener"><b>${esc(name)}</b><span>${esc(sub)}</span><svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7"/><path d="M7 7h10v10"/></svg></a>`;
  box.innerHTML = isPhone()
    ? `<p>Open GAPDAY in your wallet app to connect and sign:</p>
       ${opt(`https://metamask.app.link/dapp/${hostPath}`, "MetaMask", "Opens this page in the MetaMask app")}
       ${opt(`https://go.cb-w.com/dapp?cb_url=${encodeURIComponent(here)}`, "Coinbase Wallet", "Opens this page in Coinbase Wallet")}
       ${opt(`https://link.trustwallet.com/open_url?coin_id=60&url=${encodeURIComponent(here)}`, "Trust Wallet", "Opens this page in Trust Wallet")}
       <p class="wh-note">Signing is a free message: no transaction, no gas. Never share your seed phrase.</p>`
    : `<p>Add a browser wallet, then reload this page:</p>
       ${opt("https://metamask.io/download/", "MetaMask", "Browser extension")}
       ${opt("https://rabby.io/", "Rabby", "Browser extension")}
       <p class="wh-note">Signing is a free message: no transaction, no gas. Never share your seed phrase.</p>`;
  box.querySelectorAll("a").forEach((a) => { if (!isPhone()) a.target = "_blank"; });
  box.hidden = false;
}
$("#connect").addEventListener("click", async () => {
  if (!window.ethereum) { setMsg(isPhone() ? "Phone browsers have no wallet built in." : "No browser wallet found.", "err"); showWalletHelp(); return; }
  if (state.connecting) return;
  state.connecting = true;
  const btn = $("#connect"); btn.disabled = true;
  setMsg("Check your wallet: approve the connection there.");
  try {
    const [addr] = await window.ethereum.request({ method: "eth_requestAccounts" });
    if (!addr) throw new Error("the wallet returned no account");
    state.wallet = addr;
    $("#connect span").textContent = `${addr.slice(0, 6)}…${addr.slice(-4)}`;
    setMsg("Wallet connected.", "ok");
    loadMyCalls();
  } catch (e) { setMsg(e.code === 4001 ? "Connection cancelled." : e.code === -32002 ? "Your wallet already has a request open. Open the wallet to finish it." : `Could not connect: ${e.message}`, "err"); }
  finally { state.connecting = false; btn.disabled = false; refreshCallButtons(); }
});
$("#submit").addEventListener("click", async () => {
  const btn = $("#submit"), label = btn.innerHTML;
  const symbol = $("#pick").value, gapBps = +$("#call-range").value;
  if (state.submitting) return;
  state.submitting = true;
  btn.disabled = true; btn.innerHTML = `<span class="spin"></span><span>Waiting for signature…</span>`;
  try {
    const m = await api(`/api/predict/message?wallet=${state.wallet}&symbol=${encodeURIComponent(symbol)}&gapBps=${gapBps}`);
    $("#st-sign").classList.add("ok");
    const signature = await window.ethereum.request({ method: "personal_sign", params: [hexUtf8(m.message), state.wallet] });
    btn.innerHTML = `<span class="spin"></span><span>Saving…</span>`;
    const r = await api("/api/predict", { method: "POST", body: JSON.stringify({ wallet: state.wallet, symbol, gapBps, issued: m.issued, signature }) });
    $("#st-done").classList.add("ok");
    setMsg(`Locked: ${r.symbol} ${pctTxt(r.gapPct)}. You can change it until ${ET.format(state.status.cycle.lockAt)} ET.`, "ok");
    toast(`${ICON_CHECK}<span>Call locked: <b>${esc(r.symbol)}</b> ${pctTxt(r.gapPct)}</span>`);
    showCallShare(r);
    loadMyCalls();
  } catch (e) {
    $("#st-sign").classList.remove("ok");
    setMsg(e.code === 4001 ? "Signature cancelled." : e.message, "err");
  } finally { state.submitting = false; btn.innerHTML = label; refreshCallButtons(); }
});

/* ---------- leaderboard ---------- */
async function loadLeaders() {
  const j = await api("/api/leaderboard");
  const b = j.benchmark, n = (x) => Number(x).toLocaleString("en-US");
  // the chain plays every weekend under the same rules: the opponent to beat, pinned above the players
  const bench = b?.predictions ? `<tr class="bench">
    <td class="mono">—</td><td><span class="bench-name"><i aria-hidden="true"></i>THE CHAIN</span><small>benchmark · ${b.cycles} weekend${b.cycles === 1 ? "" : "s"}</small></td>
    <td class="r">${n(b.points)}<small>${b.avgPoints} per call</small></td><td class="r">${b.predictions}</td><td class="r hide-sm">${b.hitRatePct}%</td></tr>` : "";
  $("#leaders-note").textContent = b?.predictions
    ? `The chain plays too: its call at the lock on every stock with real volume, scored with the same rules. It got the direction right ${b.hitRatePct}% of the time and averages ${b.avgPoints} points per call. Can you beat it?`
    : "All-time points from settled weekends.";
  const opens = state.status ? `${ET.format(state.status.cycle.closeAt)} ET` : "the next close";
  $("#leaders-body").innerHTML = bench + (j.leaders.length ? j.leaders.slice(0, 50).map((l) => `<tr>
    <td class="mono">${l.rank}</td><td class="mono">${esc(l.wallet.slice(0, 6))}…${esc(l.wallet.slice(-4))}</td>
    <td class="r">${n(l.points)}<small>${Math.round(l.points / l.predictions)} per call</small></td><td class="r">${l.predictions}</td><td class="r hide-sm">${l.hitRatePct}%</td></tr>`).join("")
    : `<tr class="lb-empty"><td colspan="5"><b>No player has been scored yet.</b> Be the first to beat the chain: calls open ${esc(opens)}.
        <span class="lb-cta"><a class="pill pill-light sm" href="#call">Call Monday</a><button class="remind-btn" data-remind>Remind me</button></span></td></tr>`);
}

/* ---------- local prefs (watchlist, alerts, compare) ---------- */
const store = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode: keep in memory */ } },
};
const watch = new Set(store.get("gapday.watch", ["SPY", "NVDA", "TSLA"]));
const alerts = store.get("gapday.alerts", {}); // { SYM: thresholdPct }
const fired = new Map();
const ICON_STAR = (on) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true" ${on ? 'fill="currentColor"' : ""}><path d="M11.5 2.3a.6.6 0 0 1 1 0l2.6 5.3 5.8.8a.6.6 0 0 1 .3 1l-4.2 4.1 1 5.8a.6.6 0 0 1-.9.6L12 17.2l-5.2 2.7a.6.6 0 0 1-.9-.6l1-5.8-4.2-4.1a.6.6 0 0 1 .3-1l5.8-.8z"/></svg>`;
const ICON_BELL = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>`;
const starBtn = (sym) => `<button class="star${watch.has(sym) ? " on" : ""}" data-star="${esc(sym)}" aria-pressed="${watch.has(sym)}" aria-label="${watch.has(sym) ? "Remove" : "Add"} ${esc(sym)} ${watch.has(sym) ? "from" : "to"} watchlist">${ICON_STAR(watch.has(sym))}</button>`;

function toggleWatch(sym) {
  if (watch.has(sym)) watch.delete(sym); else watch.add(sym);
  store.set("gapday.watch", [...watch]);
  toast(`${ICON_STAR(watch.has(sym))}<span><b>${esc(sym)}</b> ${watch.has(sym) ? "added to" : "removed from"} your watchlist</span>`);
  renderWatch(); renderBoard();
  $$(`[data-star="${CSS.escape(sym)}"]`).forEach((b) => { b.classList.toggle("on", watch.has(sym)); b.innerHTML = ICON_STAR(watch.has(sym)); b.setAttribute("aria-pressed", watch.has(sym)); });
}

function renderWatch() { const box = $("#watch"); if (box) keepFocus(box, renderWatchNow); }
function renderWatchNow() {
  const box = $("#watch"); if (!box || !state.board) return;
  const items = [...watch].map((sym) => state.board.stocks.find((s) => s.symbol === sym)).filter(Boolean);
  box.innerHTML = `<span class="w-label">${ICON_STAR(true)} Watchlist</span>` + (items.length ? items.map((s) => {
    const m = metric(s), sp = heat.sparks[s.symbol] ? sparkPath(heat.sparks[s.symbol], 60, 20, 1) : null;
    return `<div class="wchip" data-sym="${esc(s.symbol)}" role="button" tabindex="0" aria-label="${esc(s.symbol)} ${pctTxt(m)}">
      <b>${esc(s.symbol)}</b>${alerts[s.symbol] ? `<span class="bell" title="Alert at ${esc(alerts[s.symbol])}%">${ICON_BELL}</span>` : ""}
      ${sp ? `<svg viewBox="0 0 60 20" class="wspark" aria-hidden="true"><path d="${sp.d}" fill="none" stroke="${m >= 0 ? "#d7f5d0" : "#ff4a3d"}" stroke-width="1.4"/></svg>` : ""}
      <span class="mono">${usd(s.chain?.price ?? s.official?.tokenPrice)}</span><span class="mono ${cls(m)}">${pctTxt(m)}</span>
      <button class="wx" data-unwatch="${esc(s.symbol)}" aria-label="Remove ${esc(s.symbol)}">×</button></div>`;
  }).join("") : `<span class="dim small-t">Star a stock to pin it here.</span>`) + `<button class="wadd" id="w-add">+ Add</button>`;
}
$("#watch").addEventListener("click", (e) => {
  const x = e.target.closest("[data-unwatch]"); if (x) { e.stopPropagation(); toggleWatch(x.dataset.unwatch); return; }
  if (e.target.closest("#w-add")) { openPalette(""); return; }
  const c = e.target.closest(".wchip"); if (c) openStock(c.dataset.sym);
});
onRowEnter($("#watch"), ".wchip", (c) => openStock(c.dataset.sym));
$("#only-watch").addEventListener("change", (e) => { state.onlyWatch = e.target.checked; renderBoard(); });

/* ---------- drawer actions: star, call, alert, copy contract ---------- */
function drawerActions(s) {
  return `<div class="d-actions">
    ${starBtn(s.symbol).replace('class="star', 'class="dbtn star')}
    <button class="dbtn" data-dcall="${esc(s.symbol)}">Call it</button>
    <button class="dbtn" data-copy="${esc(s.address || "")}" ${s.address ? "" : "disabled"}>Copy contract</button>
    ${s.address ? `<a class="dbtn" href="https://robin.etherscan.io/token/${esc(s.address)}" target="_blank" rel="noopener">Explorer ↗</a>` : ""}
  </div>
  <form class="d-alert" data-alert="${esc(s.symbol)}">${ICON_BELL}<label for="al-${esc(s.symbol)}">Alert me when the move reaches</label>
    <input id="al-${esc(s.symbol)}" type="number" step="0.1" min="0.1" max="20" value="${esc(alerts[s.symbol] ?? 1)}" inputmode="decimal"><span>%</span>
    <button class="dbtn">${alerts[s.symbol] ? "Update" : "Set"}</button>${alerts[s.symbol] ? `<button type="button" class="dbtn ghost" data-unalert="${esc(s.symbol)}">Remove</button>` : ""}</form>`;
}
$("#drawer").addEventListener("click", async (e) => {
  const st = e.target.closest("[data-star]"); if (st) { toggleWatch(st.dataset.star); return; }
  const c = e.target.closest("[data-dcall]"); if (c) { closeDrawer(); $("#pick").value = c.dataset.dcall; updateCall(); $("#call").scrollIntoView({ behavior: reduced ? "auto" : "smooth" }); return; }
  const cp = e.target.closest("[data-copy]"); if (cp) {
    try { await navigator.clipboard.writeText(cp.dataset.copy); cp.textContent = "Copied ✓"; } catch { cp.textContent = "Copy failed"; }
    setTimeout(() => (cp.textContent = "Copy contract"), 1600); return;
  }
  const un = e.target.closest("[data-unalert]"); if (un) { delete alerts[un.dataset.unalert]; store.set("gapday.alerts", alerts); toast(`${ICON_BELL}<span>Alert removed for <b>${esc(un.dataset.unalert)}</b></span>`); openStock(un.dataset.unalert); renderWatch(); }
});
$("#drawer").addEventListener("submit", async (e) => {
  const f = e.target.closest("[data-alert]"); if (!f) return;
  e.preventDefault();
  const sym = f.dataset.alert, v = clamp(Number(f.querySelector("input").value) || 1, 0.1, 20);
  alerts[sym] = Math.round(v * 10) / 10; store.set("gapday.alerts", alerts);
  if ("Notification" in window && Notification.permission === "default") { try { await Notification.requestPermission(); } catch { /* toast still works */ } }
  toast(`${ICON_BELL}<span>We’ll ping you when <b>${esc(sym)}</b> moves ${alerts[sym]}% or more (while this tab is open).</span>`);
  openStock(sym); renderWatch();
});
function checkAlerts() {
  if (!state.board) return;
  for (const [sym, thr] of Object.entries(alerts)) {
    const s = state.board.stocks.find((x) => x.symbol === sym); const m = s && metric(s);
    if (m == null || Math.abs(m) < thr) continue;
    if (Date.now() - (fired.get(sym) || 0) < 30 * 60e3) continue;
    fired.set(sym, Date.now());
    const msg = `${sym} is ${pctTxt(m)} ${state.board.phase === "trading" ? "vs the official quote" : `vs ${closeLabel()} close`} on chain`;
    toast(`${ICON_BELL}<span><b>Alert:</b> ${esc(msg)}</span>`);
    if ("Notification" in window && Notification.permission === "granted") { try { new Notification("GAPDAY", { body: msg }); } catch { /* ignore */ } }
  }
}

/* ---------- command palette (Ctrl/Cmd K) ---------- */
const pal = { items: [], i: 0 };
const go = (id) => () => { closePalette(); $(id).scrollIntoView({ behavior: reduced ? "auto" : "smooth" }); };
function paletteItems(q) {
  const ql = q.trim().toLowerCase();
  const acts = [
    { t: "Replay last weekend", k: "action", run: () => { closePalette(); $("#rewind").scrollIntoView({ behavior: "smooth" }); setTimeout(() => { if (rw.data) { drawFrame(0); setPlaying(true); } }, 600); } },
    { t: "Heatmap · only rising stocks", k: "action", run: () => { closePalette(); $('#heat [data-filter="up"]').click(); go("#heat")(); } },
    { t: "Heatmap · only falling stocks", k: "action", run: () => { closePalette(); $('#heat [data-filter="down"]').click(); go("#heat")(); } },
    { t: `${heat.flashes ? "Turn off" : "Turn on"} live trade flashes`, k: "action", run: () => { closePalette(); $("#flashes").click(); } },
    { t: "Call Monday", k: "action", run: go("#call") },
    { t: "Open last result card", k: "action", run: () => { closePalette(); open($("#card-link").href, "_blank", "noopener"); } },
    ...[["Heatmap", "#heat"], ["Chart", "#chart"], ["Order flow", "#flow"], ["Catalysts", "#catalysts"], ["Signals", "#signals"], ["Rewind", "#rewind"], ["Gap board", "#board"], ["Verdict", "#verdict"], ["Leaderboard", "#leaders"], ["Verify the data", "#verify"]].map(([t, id]) => ({ t: `Go to ${t}`, k: "section", run: go(id) })),
  ];
  const stocks = (state.board?.stocks || []).map((s) => ({ t: s.symbol, sub: s.name, k: "stock", sym: s.symbol, m: metric(s), run: () => { closePalette(); openStock(s.symbol); } }));
  if (!ql) return [...stocks.filter((s) => watch.has(s.sym)), ...acts].slice(0, 12);
  const score = (it) => { const t = it.t.toLowerCase(), s = (it.sub || "").toLowerCase(); if (t === ql) return 0; if (t.startsWith(ql)) return 1; if (t.includes(ql)) return 2; if (s.includes(ql)) return 3; return 9; };
  const hits = [...stocks, ...acts].map((it) => [score(it), it]).filter(([s]) => s < 9).sort((a, b) => a[0] - b[0]).map(([, it]) => it);
  const top = hits.find((h) => h.k === "stock");
  if (top) hits.splice(1, 0,
    { t: `Call ${top.sym} for Monday`, k: "action", run: () => { closePalette(); $("#pick").value = top.sym; updateCall(); go("#call")(); } },
    { t: `Chart ${top.sym}`, k: "action", run: () => { closePalette(); addCompare(top.sym); go("#chart")(); } });
  return hits.slice(0, 12);
}
function renderPalette() {
  const list = $("#klist");
  pal.items = paletteItems($("#kq").value);
  pal.i = Math.min(pal.i, Math.max(0, pal.items.length - 1));
  list.innerHTML = pal.items.length ? pal.items.map((it, i) => `<li role="option" aria-selected="${i === pal.i}" data-i="${i}" class="${i === pal.i ? "on" : ""}">
    <span class="kk">${it.k}</span><b>${esc(it.t)}</b>${it.sub ? `<span class="dim">${esc(it.sub)}</span>` : ""}
    ${it.k === "stock" ? `<span class="mono ${cls(it.m)}">${pctTxt(it.m)}</span>${starBtn(it.sym)}` : ""}</li>`).join("")
    : `<li class="empty dim">No match. Try a ticker like NVDA.</li>`;
}
function renderPaletteIfOpen() { if (!$("#kmodal").hidden) renderPalette(); }
function openPalette(q = "") { const m = $("#kmodal"); m.hidden = false; $("#kq").value = q; pal.i = 0; renderPalette(); $("#kq").focus(); }
function closePalette() { $("#kmodal").hidden = true; }
$("#open-k").addEventListener("click", () => openPalette());
addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("#kmodal").hidden ? openPalette() : closePalette(); }
});
$("#kq").addEventListener("input", () => { pal.i = 0; renderPalette(); });
$("#kq").addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown") { e.preventDefault(); pal.i = Math.min(pal.items.length - 1, pal.i + 1); renderPalette(); $("#klist .on")?.scrollIntoView({ block: "nearest" }); }
  else if (e.key === "ArrowUp") { e.preventDefault(); pal.i = Math.max(0, pal.i - 1); renderPalette(); $("#klist .on")?.scrollIntoView({ block: "nearest" }); }
  else if (e.key === "Enter") { e.preventDefault(); pal.items[pal.i]?.run(); }
  else if (e.key === "Escape") closePalette();
});
$("#klist").addEventListener("click", (e) => {
  const st = e.target.closest("[data-star]"); if (st) { toggleWatch(st.dataset.star); renderPalette(); return; }
  const li = e.target.closest("li[data-i]"); if (li) pal.items[+li.dataset.i]?.run();
});
$("#klist").addEventListener("pointermove", (e) => { const li = e.target.closest("li[data-i]"); if (li && +li.dataset.i !== pal.i) { pal.i = +li.dataset.i; $$("#klist li").forEach((x, k) => { x.classList.toggle("on", k === pal.i); x.setAttribute("aria-selected", k === pal.i); }); } });
$$("[data-kclose]").forEach((el) => el.addEventListener("click", closePalette));

/* ---------- order flow ---------- */
const fl = { win: 3600, data: null };
async function loadFlow() { fl.data = await api(`/api/flow?window=${fl.win}`); renderFlow(); }
function setSplit(el, a, b, label, la, lb) {
  const tot = a + b || 1;
  $(".a", el).style.width = `${(a / tot) * 100}%`; $(".b", el).style.width = `${(b / tot) * 100}%`;
  label.innerHTML = `<span class="up">${la}</span><span class="down">${lb}</span>`;
}
function renderBreadth() {
  if (!state.board) return;
  const live = state.board.stocks.filter((s) => s.chain && metric(s) != null);
  const up = live.filter((s) => metric(s) > 0).length, down = live.filter((s) => metric(s) < 0).length;
  setSplit($("#breadth"), up, down, $("#breadth-l"), `${up} up`, `${down} down`);
}
function renderFlow() {
  const d = fl.data; if (!d) return;
  setSplit($("#pressure"), d.totals.buyUsd, d.totals.sellUsd, $("#pressure-l"), `${compactUsd(d.totals.buyUsd)} bought`, `${compactUsd(d.totals.sellUsd)} sold`);
  const max = Math.max(1, ...d.buckets.flatMap((b) => [b.buyUsd, b.sellUsd]));
  const W = 480, H = 120, mid = H / 2, bw = W / 12;
  const fmtT = (ms) => `${ET.format(ms)} ET`;
  $("#buckets").innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Buy and sell volume over time">
    <line x1="0" x2="${W}" y1="${mid}" y2="${mid}" stroke="rgba(255,255,255,.18)"/>
    ${d.buckets.map((b, i) => { const hb = (b.buyUsd / max) * (mid - 4), hs = (b.sellUsd / max) * (mid - 4);
      return `<g class="bk"><title>${fmtT(b.start)} · bought ${compactUsd(b.buyUsd)} · sold ${compactUsd(b.sellUsd)}</title>
        <rect x="${i * bw + 3}" y="${mid - hb}" width="${bw - 6}" height="${Math.max(hb, 1)}" rx="2" fill="#f4f4f1"/>
        <rect x="${i * bw + 3}" y="${mid}" width="${bw - 6}" height="${Math.max(hs, 1)}" rx="2" fill="#e5262a"/></g>`; }).join("")}</svg>`;
  const buys = d.stocks.filter((s) => s.netUsd > 0).slice(0, 6), sells = d.stocks.filter((s) => s.netUsd < 0).slice(0, 6);
  const mx = Math.max(1, ...[...buys, ...sells].map((s) => Math.abs(s.netUsd)));
  const li = (s) => `<li data-sym="${esc(s.symbol)}" tabindex="0"><b>${esc(s.symbol)}</b><span class="nb"><i class="${s.netUsd < 0 ? "neg" : ""}" style="width:${(Math.abs(s.netUsd) / mx) * 100}%"></i></span>
    <span class="mono ${s.netUsd < 0 ? "down" : "up"}">${s.netUsd < 0 ? "−" : "+"}${compactUsd(Math.abs(s.netUsd))}</span><small class="dim">${s.trades} trades</small></li>`;
  $("#net-buy").innerHTML = buys.map(li).join("") || `<li class="dim">No net buying in this window.</li>`;
  $("#net-sell").innerHTML = sells.map(li).join("") || `<li class="dim">No net selling in this window.</li>`;
}
$$("#flow [data-win]").forEach((b) => b.addEventListener("click", () => { $$("#flow [data-win]").forEach((x) => x.classList.toggle("on", x === b)); fl.win = +b.dataset.win; safe(loadFlow); }));
["#net-buy", "#net-sell"].forEach((id) => {
  $(id).addEventListener("click", (e) => { const l = e.target.closest("li[data-sym]"); if (l) openStock(l.dataset.sym); });
  onRowEnter($(id), "li[data-sym]", (l) => openStock(l.dataset.sym));
});

/* ---------- chart panel (TradingView Lightweight Charts) ---------- */
let cmp = store.get("gapday.compare", ["SPY"]).slice(0, 4);
const cp = { range: "1d", data: null, mode: store.get("gapday.chartMode", "candles") };
// close, lock and open of the current and previous gap, drawn as markers when they fall in the range
function gapEvents() {
  const s = state.status; if (!s) return [];
  return [s.previous, s.cycle].filter(Boolean).flatMap((c) => [
    { at: c.closeAt, label: "Close" }, { at: c.lockAt, label: "Lock" }, { at: c.openAt, label: "Open" }]);
}
function addCompare(sym) { if (!cmp.includes(sym)) { cmp = [...cmp, sym].slice(-4); store.set("gapday.compare", cmp); } loadChart(); }
async function loadChart() {
  if (!cmp.length) cmp = ["SPY"];
  const my = (cp.req = (cp.req || 0) + 1);
  try {
    const d = await api(`/api/series?symbols=${encodeURIComponent(cmp.join(","))}&range=${cp.range}`);
    if (my !== cp.req) return;
    cp.data = d;
  }
  catch (e) {
    const bad = e.status === 404 && /unknown stock: (.+)/.exec(e.message)?.[1]?.split(", ");
    if (bad?.length) { cmp = cmp.filter((s) => !bad.includes(s)); if (!cmp.length) cmp = ["SPY"]; store.set("gapday.compare", cmp); return loadChart(); } $("#cp-chart").innerHTML = `<p class="cp-load">Chart unavailable: ${esc(e.message)}</p>`; return; }
  renderChart();
}
function renderChart() {
  const d = cp.data; if (!d) return;
  const multi = d.series.length > 1;
  gapChart($("#cp-chart"), d, { variant: "red", mode: cp.mode, events: gapEvents() });
  const colors = lineColors("red");
  $$("#chart [data-mode]").forEach((b) => {
    b.classList.toggle("on", !multi && b.dataset.mode === cp.mode);
    b.disabled = multi; b.title = multi ? "Comparing stocks: lines in %" : "";
  });
  const st = d.series.map(rangeStats);
  const main = st[0], s0 = d.series[0];
  $("#cp-price").textContent = fmtUsd(main.last);
  $("#cp-change").textContent = main.change == null ? "no trades in range" : `${main.change >= 0 ? "▲" : "▼"} ${fmtPct(main.change)}`;
  $("#cp-chips").innerHTML = d.series.map((s, k) => `<span class="cp-chip${k === 0 ? " main" : ""}" style="--c:${colors[k]}"><i></i>${esc(s.symbol)}
    ${k ? `<button data-main="${esc(s.symbol)}" aria-label="Make ${esc(s.symbol)} the main line">↑</button>` : ""}${d.series.length > 1 ? `<button data-uncmp="${esc(s.symbol)}" aria-label="Remove ${esc(s.symbol)}">×</button>` : ""}</span>`).join("");
  $("#cp-kpis").innerHTML = [
    [`${s0.symbol} · ${cp.range} change`, fmtPct(main.change), main.change],
    ["On-chain volume", compact(main.volume), null],
    ["Trades", main.trades.toLocaleString("en-US"), null],
    ["High / low", `${fmtUsd(main.hi)} / ${fmtUsd(main.lo)}`, null],
  ].map(([k, v, c]) => `<div class="cp-kpi"><p>${esc(k)}</p><b>${esc(v)}</b>${c == null ? "" : `<span>${c >= 0 ? "up" : "down"} over the range</span>`}</div>`).join("");
  const pool = (state.board?.stocks || []).filter((s) => s.chain).sort((a, b) => b.chain.volumeUsd - a.chain.volumeUsd).map((s) => s.symbol);
  $("#cp-add").innerHTML = `<option value="">+ Add stock</option>` + pool.filter((s) => !cmp.includes(s)).slice(0, 60).map((s) => `<option>${esc(s)}</option>`).join("");
}
$$("#chart [data-range]").forEach((b) => b.addEventListener("click", () => { $$("#chart [data-range]").forEach((x) => x.classList.toggle("on", x === b)); cp.range = b.dataset.range; loadChart(); }));
$("#cp-add").addEventListener("change", (e) => { if (e.target.value) addCompare(e.target.value); });
$("#cp-chips").addEventListener("click", (e) => {
  const u = e.target.closest("[data-uncmp]"); if (u) { cmp = cmp.filter((s) => s !== u.dataset.uncmp); store.set("gapday.compare", cmp); loadChart(); return; }
  const m = e.target.closest("[data-main]"); if (m) { cmp = [m.dataset.main, ...cmp.filter((s) => s !== m.dataset.main)]; store.set("gapday.compare", cmp); loadChart(); }
});
$$("#chart [data-mode]").forEach((b) => b.addEventListener("click", () => {
  cp.mode = b.dataset.mode; store.set("gapday.chartMode", cp.mode); renderChart();
}));
$("#cp-snap").addEventListener("click", () => {
  // the chart canvas on the panel's red background, with a title and the site address
  const shot = $("#cp-chart")._gc?.chart.takeScreenshot(); if (!shot) return;
  const k = shot.width / Math.max(1, $("#cp-chart").clientWidth);
  const pad = 24 * k, head = 56 * k, c = document.createElement("canvas");
  c.width = shot.width + pad * 2; c.height = shot.height + head + pad;
  const g = c.getContext("2d"); g.fillStyle = "#d42127"; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(shot, pad, head);
  g.fillStyle = "#fff"; g.font = `700 ${18 * k}px Archivo, Arial`; g.fillText(`GAPDAY · ${cmp.join(" vs ")} · ${cp.range}`, pad, 36 * k);
  g.font = `500 ${13 * k}px "JetBrains Mono", monospace`; g.textAlign = "right"; g.fillText("gapday.xyz", c.width - pad, 36 * k);
  const a = document.createElement("a"); a.download = `gapday-${cmp.join("-")}-${cp.range}.png`; a.href = c.toDataURL("image/png"); a.click();
  toast(`${ICON_CHECK}<span>Chart image saved</span>`);
});

let drawerChartReq = 0;
async function drawDrawerChart(sym, range) {
  const box = $("#d-bc"); if (!box || box.dataset.sym !== sym) return;
  const my = ++drawerChartReq;
  try {
    const d = await api(`/api/series?symbols=${encodeURIComponent(sym)}&range=${range}`);
    if (my !== drawerChartReq || $("#d-bc")?.dataset.sym !== sym) return;
    gapChart($("#d-bc"), d, { variant: "dark", mode: "candles", events: gapEvents() });
  } catch (e) { box.innerHTML = `<p class="dim">No chart: ${esc(e.message)}</p>`; }
}
$("#drawer").addEventListener("click", (e) => {
  const b = e.target.closest("[data-drange]"); if (!b) return;
  $$("#drawer [data-drange]").forEach((x) => x.classList.toggle("on", x === b));
  drawDrawerChart($("#d-bc").dataset.sym, b.dataset.drange);
});
// refresh every 30 s; a zoomed or panned view stays as it is
setInterval(() => { if (document.visibilityState === "visible") safe(loadChart); }, 30000);

/* ---------- signals feed ---------- */
const SIG = {
  spike: { label: "Volume spike", icon: `<path d="M3 3v18h18"/><path d="m7 15 4-6 4 3 5-7"/>` },
  whale: { label: "Whale", icon: `<path d="M2 16c2 0 3-2 5-2s3 2 5 2 3-2 5-2 3 2 5 2"/><path d="M4 12a8 8 0 0 1 16 0"/>` },
  momentum: { label: "Momentum", icon: `<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>` },
  dislocation: { label: "Dislocation", icon: `<path d="M8 3 4 7l4 4"/><path d="M4 7h16"/><path d="m16 21 4-4-4-4"/><path d="M20 17H4"/>` },
};
const sg = { type: "", list: [], seen: new Set(), first: true };
async function loadSignals() {
  const j = await api(`/api/signals${sg.type ? `?type=${sg.type}` : ""}`);
  sg.list = j.signals;
  if (!sg.type) {
    for (const s of j.signals) {
      if (!sg.first && !quietToasts() && !sg.seen.has(s.id) && s.severity >= 3) toast(`<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${SIG[s.type].icon}</svg><span><b>${esc(SIG[s.type].label)}:</b> ${esc(s.title)}</span>`);
      sg.seen.add(s.id);
    }
    sg.first = false;
  }
  renderSignals();
  renderBoard(); // refresh the signal badges on board rows
}
function renderSignals() { keepFocus($("#sig-feed"), renderSignalsNow); }
const sigShown = new Set();
function renderSignalsNow() {
  const box = $("#sig-feed");
  if (!sg.list.length) { box.innerHTML = `<li class="muted">Nothing unusual right now. The feed fills itself as the chain moves.</li>`; return; }
  box.innerHTML = sg.list.slice(0, 40).map((s) => `<li class="sig sev${s.severity}${sigShown.has(s.id) ? "" : " fresh"}" data-sym="${esc(s.symbol)}" tabindex="0">
    <span class="sig-ic" aria-hidden="true"><svg class="i" viewBox="0 0 24 24">${SIG[s.type]?.icon || ""}</svg></span>
    <div class="sig-main"><p><span class="sig-type">${esc(SIG[s.type]?.label || s.type)}</span><span class="sig-sev" aria-label="severity ${s.severity} of 3">${"●".repeat(s.severity)}${"○".repeat(3 - s.severity)}</span></p>
      <b>${esc(s.title)}</b></div>
    <span class="sig-sym mono">${esc(s.symbol)}</span><time class="dim mono">${ago(s.at)}</time>
    ${s.tx ? `<a class="sig-tx" href="https://robin.etherscan.io/tx/${esc(s.tx)}" target="_blank" rel="noopener" aria-label="View transaction">↗</a>` : ""}</li>`).join("");
  foldList(box, 5);
}
setInterval(() => sg.list.forEach((s) => sigShown.add(s.id)), 1000);
const recentSignalFor = (sym) => sg.list.find((s) => s.symbol === sym && Date.now() - s.at < 2 * 3600_000);
$$("#signals [data-sig]").forEach((b) => b.addEventListener("click", () => { $$("#signals [data-sig]").forEach((x) => x.classList.toggle("on", x === b)); sg.type = b.dataset.sig; safe(loadSignals); }));
$("#sig-feed").addEventListener("click", (e) => { if (e.target.closest(".sig-tx")) return; const li = e.target.closest("li[data-sym]"); if (li) openStock(li.dataset.sym); });
onRowEnter($("#sig-feed"), "li[data-sym]", (li) => openStock(li.dataset.sym));

/* ---------- catalysts ---------- */
async function loadCatalysts() {
  const c = await api("/api/catalysts");
  const box = $("#cat-days");
  if (!c.days.length) { box.innerHTML = `<p class="muted">No calendar data right now.</p>`; return; }
  const DAY = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  const T = { pre: "before open", after: "after close", tbd: "time tbd" };
  box.innerHTML = c.days.map((d) => `<article class="cat-day${d.date === c.cycle.id ? " open-day" : ""}">
      <p class="cat-date">${esc(DAY.format(new Date(d.date + "T12:00:00Z")))}${d.date === c.cycle.id ? `<span>next open</span>` : ""}</p>
      ${d.earnings.length ? `<p class="cat-k">Earnings</p><ul>${d.earnings.map((e) => `<li class="${e.gapRisk ? "risk" : ""}"><button data-csym="${esc(e.symbol)}"><b>${esc(e.symbol)}</b><span>${esc(T[e.time] || e.time)}${e.epsForecast ? ` · EPS est ${esc(e.epsForecast)}` : ""}</span>${e.gapRisk ? `<em>GAP RISK</em>` : ""}</button></li>`).join("")}</ul>` : ""}
      ${d.macro.length ? `<p class="cat-k">US data</p><ul class="macro">${d.macro.slice(0, 6).map((m) => `<li><span>${esc(m.time)}</span>${esc(m.name)}${m.consensus ? `<small>est ${esc(m.consensus)}</small>` : ""}${m.actual ? `<small class="act">act ${esc(m.actual)}</small>` : ""}</li>`).join("")}</ul>` : ""}
      ${!d.earnings.length && !d.macro.length ? `<p class="dim small-t">Quiet day.</p>` : ""}
      ${d.macroOther ? `<p class="dim small-t">+${d.macroOther} minor releases</p>` : ""}
    </article>`).join("");
  foldList(box, 3);
}
$("#cat-days").addEventListener("click", (e) => { const b = e.target.closest("[data-csym]"); if (b) openStock(b.dataset.csym); });

/* ---------- crypto link ---------- */
async function loadCrypto() {
  const c = await api("/api/crypto");
  $("#cr-price").textContent = usd(c.eth.price);
  const s24 = $("#cr-24"); s24.textContent = pctTxt(c.eth.change24hPct); s24.className = cls(c.eth.change24hPct);
  const sc = $("#cr-close"); sc.textContent = pctTxt(c.eth.sinceClosePct); sc.className = cls(c.eth.sinceClosePct);
  $("#cr-ref").textContent = c.eth.refLabel;
  $("#cr-list").innerHTML = c.stocks.slice(0, 8).map((s) => `<li data-sym="${esc(s.symbol)}" tabindex="0"><b>${esc(s.symbol)}</b>
    <span class="cr-bar"><i style="width:${clamp(Math.abs(s.corr), 0, 1) * 100}%" class="${s.corr < 0 ? "neg" : ""}"></i></span>
    <span class="mono">corr ${s.corr.toFixed(2)}</span><span class="mono dim">β ${s.beta.toFixed(2)}</span></li>`).join("") || `<li class="dim">Not enough overlap with ETH trading yet.</li>`;
}
$("#cr-list").addEventListener("click", (e) => { const li = e.target.closest("li[data-sym]"); if (li) openStock(li.dataset.sym); });
onRowEnter($("#cr-list"), "li[data-sym]", (li) => openStock(li.dataset.sym));

/* ---------- track record ---------- */
async function loadHistory() {
  const h = await api("/api/history");
  const box = $("#track-chart");
  if (!h.cycles.length) { box.innerHTML = `<p class="dim">The first weekend gets scored Monday at 9:30 AM ET.</p>`; $("#track-tabs").innerHTML = ""; return; }
  const cyc = [...h.cycles].reverse(); // oldest first
  box.innerHTML = `<div class="tr-bars">${cyc.map((c) => { const a = c.summary.directionAccuracyPct;
    return `<button class="tr-bar" data-cyc="${esc(c.cycle.id)}" aria-label="${esc(c.cycle.id)}: ${a ?? "no"} percent">
      <span class="tr-fill" style="height:${a ?? 0}%"></span><span class="tr-v mono">${a == null ? "—" : a + "%"}</span>
      <span class="tr-l mono">${esc(c.cycle.id.slice(5))}</span><span class="tr-k">${c.cycle.kind === "holiday" ? "holiday" : "weekend"} · ${c.summary.directionHits}/${c.summary.called}</span></button>`; }).join("")}</div>`;
  $("#track-tabs").innerHTML = `<span class="dim small-t">Click a bar to load that weekend</span>`;
}
$("#track-chart").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-cyc]"); if (!b) return;
  $$("#track-chart .tr-bar").forEach((x) => x.classList.toggle("on", x === b));
  await safe(() => loadResults(b.dataset.cyc));
  $("#verdict").scrollIntoView({ behavior: reduced ? "auto" : "smooth" });
});

/* ---------- verify: live proof that the data is real ---------- */
const short = (a) => (a ? `${a.slice(0, 8)}…${a.slice(-6)}` : "—");
const API_LIST = [
  ["/api/board", "every stock: official vs chain price, gap, confidence"],
  ["/api/tape?limit=5", "latest swaps with tx hashes"],
  ["/api/results/latest", "last scored weekend, per stock"],
  ["/api/signals", "detected on-chain signals"],
  ["/api/series?symbols=SPY&range=1d", "chart data: price + volume buckets"],
  ["/api/proof", "this panel"],
];
async function loadProof() {
  const p = await api("/api/proof");
  const ex = p.chain.explorer;
  const b = $("#pf-block");
  if (p.indexer.block) { b.textContent = "#" + p.indexer.block.toLocaleString("en-US"); b.href = `${ex}/block/${p.indexer.block}`; }
  $("#pf-block-sub").textContent = p.indexer.live ? `live · block time ${ago(p.indexer.blockTime)} · ${p.chain.name} (${p.chain.chainId})` : "catching up with the chain…";
  $("#pf-block").closest(".proof").classList.toggle("is-live", !!p.indexer.live);
  if (p.lastTrade) {
    const t = $("#pf-tx"); t.textContent = short(p.lastTrade.tx); t.href = `${ex}/tx/${p.lastTrade.tx}`;
    $("#pf-tx-sub").textContent = `${p.lastTrade.symbol} ${p.lastTrade.side} ${usd(p.lastTrade.usd, 0)} at ${usd(p.lastTrade.price)} · ${ago(p.lastTrade.at)}`;
  }
  $("#pf-swaps").textContent = p.coverage.swapsIndexed.toLocaleString("en-US");
  const d = (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "—");
  $("#pf-cov").textContent = `swaps indexed ${d(p.coverage.from)} → ${d(p.coverage.to)} · ${p.coverage.pools.toLocaleString("en-US")} pools · ${p.coverage.stockTokens} stock tokens · ${p.coverage.settledWeekends} weekend${p.coverage.settledWeekends === 1 ? "" : "s"} scored`;
  $("#pf-contracts").innerHTML = [["Uniswap v4 PoolManager", p.contracts.poolManager], ["USDG", p.contracts.usdg]].map(([k, a]) =>
    `<li><span>${esc(k)}</span><a class="mono" href="${ex}/address/${esc(a)}" target="_blank" rel="noopener">${esc(short(a))}</a><button class="pf-copy" data-copyaddr="${esc(a)}" aria-label="Copy ${esc(k)} address">Copy</button></li>`).join("");
  $("#pf-sources").innerHTML = p.sources.map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)} <span aria-hidden="true">↗</span></a></li>`).join("");
  if (!$("#pf-api").children.length) $("#pf-api").innerHTML = API_LIST.map(([u, what]) => `<li><a class="mono" href="${esc(u)}" target="_blank" rel="noopener">${esc(u)}</a><span class="dim">${esc(what)}</span><button class="pf-try" data-try="${esc(u)}">Try it</button></li>`).join("");
  $("#pf-repo").innerHTML = (p.repo ? `Source code: <a href="${esc(p.repo)}" target="_blank" rel="noopener">${esc(p.repo.replace(/^https?:\/\//, ""))}</a> · ` : "") + `In your terminal: <a href="https://www.npmjs.com/package/gapday" target="_blank" rel="noopener"><code>npx gapday</code></a>`;
}
$("#verify").addEventListener("click", async (e) => {
  const c = e.target.closest("[data-copyaddr]");
  if (c) { try { await navigator.clipboard.writeText(c.dataset.copyaddr); c.textContent = "Copied ✓"; } catch { c.textContent = "Failed"; } setTimeout(() => (c.textContent = "Copy"), 1500); return; }
  const t = e.target.closest("[data-try]"); if (!t) return;
  const pre = $("#pf-pre");
  pre.hidden = false; pre.textContent = `GET ${t.dataset.try}\n…`;
  try {
    const r = await fetch(t.dataset.try, { signal: AbortSignal.timeout(15000) });
    const txt = JSON.stringify(await r.json(), null, 2);
    pre.textContent = `GET ${t.dataset.try}  →  ${r.status}\n${txt.length > 2400 ? txt.slice(0, 2400) + "\n… (truncated, open the link for the full response)" : txt}`;
  } catch (err) { pre.textContent = `GET ${t.dataset.try}\n${err.message}`; }
});

/* ---------- reminders: calendar subscription (webcal), Google Calendar, one-off .ics ---------- */
function openRemind(from) {
  const pop = $("#remind-pop"), feed = `${location.host}/api/calendar.ics`;
  $("#rm-sub").href = `webcal://${feed}`;
  $("#rm-google").href = `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(`webcal://${feed}`)}`;
  const c = state.status?.cycle;
  $("#remind-sub").textContent = c
    ? `${state.status.phase === "trading" ? `Calls open ${fmtBoth(c.closeAt)}` : `Calls lock ${fmtBoth(c.lockAt)}`}, verdict ${fmtBoth(c.openAt)}. Your calendar shows it in your own time zone.`
    : "Your calendar shows it in your own time zone.";
  pop.hidden = false;
  // next to the button on wide screens, a bottom sheet on phones
  if (matchMedia("(min-width: 701px)").matches && from) {
    const r = from.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
    const left = clamp(r.left, 12, innerWidth - w - 12);
    const top = r.bottom + 8 + h < innerHeight ? r.bottom + 8 : Math.max(12, r.top - h - 8);
    Object.assign(pop.style, { left: `${left}px`, top: `${top}px` });
  } else Object.assign(pop.style, { left: "", top: "" });
  openRemind.from = from;
  pop.querySelector("a")?.focus({ preventScroll: true });
}
function closeRemind() { $("#remind-pop").hidden = true; openRemind.from?.focus?.({ preventScroll: true }); openRemind.from = null; }
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-remind]");
  if (b) { e.preventDefault(); if (!$("#mnav").hidden) closeMenu(); openRemind(b.closest("#mnav") ? null : b); return; }
  if (!$("#remind-pop").hidden && !e.target.closest("#remind-pop")) closeRemind();
});
$("#rm-close").addEventListener("click", closeRemind);
$$("#remind-pop a").forEach((a) => a.addEventListener("click", () => setTimeout(closeRemind, 50)));
addEventListener("scroll", () => { if (!$("#remind-pop").hidden && matchMedia("(min-width: 701px)").matches) closeRemind(); }, { passive: true });

/* ---------- phone menu ---------- */
function openMenu() { $("#mnav").hidden = false; $("#menu-btn").setAttribute("aria-expanded", "true"); document.documentElement.classList.add("lock"); $(".mnav-cta").focus({ preventScroll: true }); }
function closeMenu() { $("#mnav").hidden = true; $("#menu-btn").setAttribute("aria-expanded", "false"); document.documentElement.classList.remove("lock"); }
$("#menu-btn").addEventListener("click", () => ($("#mnav").hidden ? openMenu() : closeMenu()));
$$("#mnav [data-mclose]").forEach((el) => el.addEventListener("click", closeMenu));
matchMedia("(min-width: 961px)").addEventListener("change", (e) => { if (e.matches) closeMenu(); });

/* ---------- long lists fold on phones: first few items, then "Show all" ---------- */
const unfolded = new Set();
const phoneWidth = matchMedia("(max-width: 700px)");
const folds = new Map(); // id → n
function foldList(el, n) {
  if (!el) return;
  folds.set(el.id, n);
  const items = [...el.children].filter((c) => !c.classList.contains("muted"));
  const fold = phoneWidth.matches && items.length > n + 1;
  const open = unfolded.has(el.id);
  items.forEach((c, i) => c.classList.toggle("folded", fold && !open && i >= n));
  let btn = document.querySelector(`[data-unfold="${el.id}"]`);
  if (!fold) { btn?.remove(); return; }
  if (!btn) {
    btn = document.createElement("button");
    btn.className = "unfold"; btn.dataset.unfold = el.id; btn.type = "button";
    btn.addEventListener("click", () => {
      if (unfolded.has(el.id)) { unfolded.delete(el.id); foldList(el, n); (el.closest("section") || el).scrollIntoView({ block: "start" }); }
      else { unfolded.add(el.id); foldList(el, n); }
    });
    (el.closest(".table-wrap") || el).after(btn);
  }
  btn.textContent = open ? "Show less" : `Show all ${items.length}`;
  btn.setAttribute("aria-expanded", String(open));
}
phoneWidth.addEventListener("change", () => folds.forEach((n, id) => foldList(document.getElementById(id), n)));

/* ---------- reveal on scroll ---------- */
const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { threshold: 0.15 });
$$(".reveal").forEach((el) => (reduced ? el.classList.add("in") : io.observe(el)));

/* ---------- boot ---------- */
const safe = (fn) => fn().catch((e) => console.warn(fn.name, e.message));
async function boot() {
  makeSlips();
  initMotion();
  await safe(loadStatus);
  await Promise.all([safe(loadTape), safe(loadBoard), safe(loadStats), safe(loadResults), safe(loadLeaders), safe(loadReplay), safe(loadSparks), safe(loadFlow), safe(loadSignals), safe(loadCatalysts), safe(loadCrypto), safe(loadHistory), safe(loadProof)]);
  setInterval(() => safe(loadProof), 15000);
  setInterval(() => safe(loadSignals), 20000);
  setInterval(() => safe(loadCrypto), 120000);
  setInterval(() => safe(loadCatalysts), 30 * 60000);
  setInterval(() => safe(loadHistory), 5 * 60000);
  renderWatch(); safe(loadChart);
  setInterval(() => safe(loadFlow), 15000);
  setInterval(() => safe(loadSparks), 60000);
  refreshCallButtons();
  setInterval(tickCountdown, 1000); tickCountdown();
  setInterval(() => safe(loadTape), 4000);
  setInterval(tickAgo, 5000);
  setInterval(() => safe(loadBoard), 20000);
  setInterval(() => safe(loadStats), 30000);
  setInterval(() => safe(loadStatus), 60000);
}
boot();


/* ---------- token CA strip: shown only when web/token.json has a valid address ---------- */
(async () => {
  const box = document.getElementById("ca-strip"); if (!box) return;
  let t; try { t = await (await fetch("/token.json", { cache: "no-cache" })).json(); } catch { return; }
  const ca = String(t?.ca || "").trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(ca)) return;
  if (/^[A-Z0-9]{1,12}$/.test(t.symbol || "")) document.getElementById("ca-sym").textContent = "$" + t.symbol;
  document.getElementById("ca-addr").textContent = ca;
  document.getElementById("ca-addr").title = ca;
  const links = (Array.isArray(t.links) ? t.links : []).filter((l) => /^https:\/\//.test(l?.url || "") && l.label).slice(0, 3);
  links.unshift({ label: "Explorer", url: `https://robin.etherscan.io/token/${ca}` });
  document.getElementById("ca-links").innerHTML = links.map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}</a>`).join("");
  const btn = document.getElementById("ca-copy");
  btn.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(ca); btn.textContent = "Copied ✓"; } catch { btn.textContent = "Copy failed"; }
    setTimeout(() => (btn.textContent = "Copy"), 1800);
  });
  box.hidden = false;
})();
