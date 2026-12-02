// 1200x630 SVG result card (OG image / X post). Plain shapes and system fonts so it renders anywhere.
import { config } from "./config.mjs";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtPct = (x) => (x == null ? "—" : `${x > 0 ? "+" : ""}${x.toFixed(2)}%`);

export function resultCard(res) {
  const W = 1200, H = 630, red = "#E5262A", ink = "#F4F4F2", dim = "#8A8A88";
  const rows = (res?.stocks || []).filter((s) => s.chainGapPct != null).slice(0, 6);
  const s = res?.summary || {};
  const head = res ? `Monday open · ${res.cycle?.id ?? ""}` : "No settled cycle yet";
  const lines = rows.map((r, i) => {
    const y = 250 + i * 56;
    const mark = r.directionHit ? `<text x="1080" y="${y}" fill="${red}" font-size="30" font-weight="700">✓</text>`
      : `<text x="1080" y="${y}" fill="${dim}" font-size="30">✕</text>`;
    return `<text x="80" y="${y}" fill="${ink}" font-size="32" font-weight="700">${esc(r.symbol)}</text>
      <text x="420" y="${y}" fill="${ink}" font-size="30" text-anchor="end">${fmtPct(r.chainGapPct)}</text>
      <text x="760" y="${y}" fill="${ink}" font-size="30" text-anchor="end">${fmtPct(r.actualGapPct)}</text>
      <text x="1000" y="${y}" fill="${dim}" font-size="26" text-anchor="end">${r.errorPp == null ? "" : `${Math.abs(r.errorPp).toFixed(2)} pp`}</text>${mark}`;
  }).join("");
  const acc = s.directionAccuracyPct == null ? "" : `${s.directionHits}/${s.called} calls right · ${s.directionAccuracyPct}%`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Inter, Helvetica, Arial, sans-serif">
  <rect width="${W}" height="${H}" fill="#0A0A0A"/>
  <circle cx="1120" cy="70" r="10" fill="${red}"/>
  <text x="80" y="92" fill="${ink}" font-size="44" font-weight="800" letter-spacing="-1">${esc(config.siteName.toUpperCase())}</text>
  <text x="80" y="140" fill="${red}" font-size="30" font-weight="700">${esc(head)}</text>
  <text x="80" y="200" fill="${dim}" font-size="22">STOCK</text>
  <text x="420" y="200" fill="${dim}" font-size="22" text-anchor="end">CHAIN CALLED</text>
  <text x="760" y="200" fill="${dim}" font-size="22" text-anchor="end">ACTUAL</text>
  <text x="1000" y="200" fill="${dim}" font-size="22" text-anchor="end">MISS</text>
  ${lines}
  <text x="80" y="${H - 48}" fill="${ink}" font-size="26" font-weight="700">${esc(acc)}</text>
  <text x="${W - 80}" y="${H - 48}" fill="${dim}" font-size="20" text-anchor="end">Gap vs Friday close. Not investment advice.</text>
</svg>`;
}
