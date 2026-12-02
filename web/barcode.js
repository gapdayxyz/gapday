// Barcode chart: volume as stepped blocks of hairlines, price lines on top, a pinned hover marker.
// data: { start, stepMs, points, series: [{ symbol, prices[], vols[], trades[] }] }

const COLORS = ["#ffffff", "#ffb020", "#111111", "#ffd2cc"];
const escB = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtUsd = (x, d = 2) => (x == null ? "—" : `$${Number(x).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`);
const fmtPct = (x) => { if (x == null || !Number.isFinite(x)) return "—"; const r = Number(x.toFixed(2)); return `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r).toFixed(2)}%`; };
const compact = (x) => `$${Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(x || 0)}`;
const ET_FMT = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", minute: "2-digit" });
const pillBg = (c) => (c === "#111111" ? "rgba(244,244,241,.92)" : "rgba(11,11,11,.78)");
let uid = 0;

export function barcodeChart(el, data, { variant = "red", height = 320 } = {}) {
  const id = `bc${++uid}`;
  const n = data.points, S = data.series;
  const W = 1000, H = height, TOP = 56, BOT = 8;
  // rebase every line to % from its first price so several stocks share one axis
  const rebased = S.map((s) => { const b = s.prices.find((p) => p != null); return s.prices.map((p) => (p == null || !b ? null : (p / b - 1) * 100)); });
  const all = rebased.flat().filter((v) => v != null);
  const lo = Math.min(0, ...all), hi = Math.max(0, ...all), pad = (hi - lo || 1) * 0.15;
  const y = (v) => TOP + (1 - (v - lo + pad) / (hi - lo + 2 * pad)) * (H - TOP - BOT);
  const bw = W / n, x = (i) => i * bw + bw / 2;
  const vols = S[0].vols, vmax = Math.max(1, ...vols);
  const ink = variant === "red" ? "#2a0405" : "#e5262a";

  // volume is merged into ~30 wide blocks so each block reads as a dense barcode
  const per = Math.max(1, Math.ceil(n / 30)), nb = Math.ceil(n / per), blockW = W / nb;
  const merged = Array.from({ length: nb }, (_, b) => vols.slice(b * per, b * per + per).reduce((a, v) => a + v, 0));
  const mmax = Math.max(1, ...merged);
  const blocks = merged.map((v, b) => {
    // square-root scale so one spike doesn't flatten the rest of the skyline
    const h = v ? Math.max(10, Math.sqrt(v / mmax) * (H - TOP) * 0.88) : 0;
    return h ? `<rect x="${(b * blockW).toFixed(2)}" y="${(H - h).toFixed(2)}" width="${(blockW - 0.6).toFixed(2)}" height="${h.toFixed(2)}" fill="url(#${id}-hair)"/>` : "";
  }).join("");
  const lines = rebased.map((r, k) => {
    let d = "", pen = false;
    // quiet buckets have no trade: bridge them so the line reads as one path
    r.forEach((v, i) => { if (v == null) return; d += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`; pen = true; });
    const c = variant === "red" ? COLORS[k] : ["#f4f4f1", "#ffb020", "#e5262a", "#8c8c88"][k];
    return `<path class="bc-line" d="${d}" fill="none" stroke="${c}" stroke-width="2.4" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;
  }).join("");

  el.classList.add("bc", `bc-${variant}`);
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="bc-svg" role="img" aria-label="Price and volume chart">
      <defs><pattern id="${id}-hair" width="2.2" height="10" patternUnits="userSpaceOnUse"><rect width="0.75" height="10" fill="${ink}"/></pattern></defs>
      <g class="bc-blocks">${blocks}</g>
      <line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" stroke="${variant === "red" ? "rgba(0,0,0,.25)" : "rgba(255,255,255,.15)"}" stroke-dasharray="3 6" vector-effect="non-scaling-stroke"/>
      ${lines}</svg>
    <div class="bc-pin" hidden><i class="bc-stem"></i><i class="bc-ring"></i><div class="bc-label"></div></div>
    <div class="bc-dots"></div>`;

  const pin = el.querySelector(".bc-pin"), label = el.querySelector(".bc-label"), dots = el.querySelector(".bc-dots");
  const colorOf = (k) => (variant === "red" ? COLORS[k] : ["#f4f4f1", "#ffb020", "#e5262a", "#8c8c88"][k]);
  function show(i) {
    i = Math.max(0, Math.min(n - 1, i));
    const r = el.getBoundingClientRect(), px = (x(i) / W) * r.width;
    const vals = rebased.map((s) => s[i]);
    const top = Math.min(...vals.filter((v) => v != null).map((v) => (y(v) / H) * r.height), r.height * 0.6);
    pin.hidden = false;
    pin.style.left = `${px}px`;
    pin.style.setProperty("--top", `${Math.max(18, top - 30)}px`);
    // end of the bucket, never later than now; NYSE time like the rest of the site
    const when = `${ET_FMT.format(Math.min(data.start + (i + 1) * data.stepMs, Date.now()))} ET`;
    const main = S[0].prices[i];
    label.innerHTML = `<b>${main != null ? fmtUsd(main) : "no trades"}</b><span>${fmtPct(vals[0])} · ${when}</span>` +
      S.slice(1).map((s, k) => `<span style="--c:${colorOf(k + 1)};--cb:${pillBg(colorOf(k + 1))}" class="bc-other">${escB(s.symbol)} ${fmtPct(vals[k + 1])}</span>`).join("") +
      `<span class="bc-vol">${compact(S[0].vols[i])} · ${S[0].trades[i]} trades</span>`;
    label.classList.toggle("left", px > r.width * 0.7);
    dots.innerHTML = vals.map((v, k) => (v == null ? "" : `<i style="left:${px}px;top:${(y(v) / H) * r.height}px;--c:${colorOf(k)}"></i>`)).join("");
    el.dispatchEvent(new CustomEvent("bc:point", { detail: { i } }));
  }
  const last = (() => { for (let i = n - 1; i >= 0; i--) if (S[0].prices[i] != null) return i; return n - 1; })();
  el.onpointermove = (e) => { const r = el.getBoundingClientRect(); show(Math.floor(((e.clientX - r.left) / r.width) * n)); };
  el.onpointerleave = () => show(last);
  el.tabIndex = 0;
  el.onkeydown = (e) => { if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return; e.preventDefault(); el._i = Math.max(0, Math.min(n - 1, (el._i ?? last) + (e.key === "ArrowRight" ? 1 : -1))); show(el._i); };
  requestAnimationFrame(() => show(last));
  return { rebased, colors: S.map((_, k) => colorOf(k)) };
}

// small helper for KPI tiles above a chart
export function rangeStats(s) {
  const p = s.prices.filter((v) => v != null);
  return { last: p.at(-1) ?? null, change: p.length > 1 ? (p.at(-1) / p[0] - 1) * 100 : null, volume: s.vols.reduce((a, b) => a + b, 0), trades: s.trades.reduce((a, b) => a + b, 0), hi: p.length ? Math.max(...p) : null, lo: p.length ? Math.min(...p) : null };
}
export { fmtUsd, fmtPct, compact };
