// GAPDAY charts on TradingView Lightweight Charts™ (Apache-2.0, https://www.tradingview.com/).
// One stock: candles (or a line) + volume, hours when Wall Street is closed shaded, close/lock/open markers.
// Several stocks: lines rebased to % so they share one axis.
// Touch: drag sideways to move in time, pinch to zoom, tap or hold to read a point. Vertical swipes still scroll the page.
import { createChart, CandlestickSeries, LineSeries, HistogramSeries, ColorType, CrosshairMode, LineStyle, TrackingModeExitMode, createSeriesMarkers }
  from "./vendor/lightweight-charts.js?v=1";

const escB = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const fmtUsd = (x, d) => { if (x == null || !Number.isFinite(x)) return "—"; d ??= Math.abs(x) < 1 ? 4 : 2; return `$${Number(x).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`; };
export const fmtPct = (x) => { if (x == null || !Number.isFinite(x)) return "—"; const r = Number(x.toFixed(2)); return `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r).toFixed(2)}%`; };
export const compact = (x) => `$${Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(x || 0)}`;

export function rangeStats(s) {
  const p = s.prices.filter((v) => v != null);
  const hs = (s.ohlc || []).filter(Boolean);
  return {
    last: p.at(-1) ?? null, change: p.length > 1 ? (p.at(-1) / p[0] - 1) * 100 : null,
    volume: s.vols.reduce((a, b) => a + b, 0), trades: s.trades.reduce((a, b) => a + b, 0),
    hi: hs.length ? Math.max(...hs.map((c) => c.h)) : p.length ? Math.max(...p) : null,
    lo: hs.length ? Math.min(...hs.map((c) => c.l)) : p.length ? Math.min(...p) : null,
  };
}

// Show New York wall-clock time on the axis: shift each UTC timestamp by its ET offset, then format as UTC.
const ET_PARTS = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
function etOffsetMs(ms) {
  const p = Object.fromEntries(ET_PARTS.formatToParts(ms).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}
const toChartTime = (ms) => Math.floor((ms + etOffsetMs(ms)) / 1000);
const UTC = (o) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...o });
const F_TIME = UTC({ hour: "numeric", minute: "2-digit" }), F_DAY = UTC({ weekday: "short", day: "numeric" }), F_MON = UTC({ month: "short" });
const F_FULL = UTC({ weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const tick = (t, type) => { const d = t * 1000; return type === 3 || type === 4 ? F_TIME.format(d) : type === 2 ? F_DAY.format(d) : type === 1 ? F_MON.format(d) : String(new Date(d).getUTCFullYear()); };
const fullTime = (t) => `${F_FULL.format(t * 1000)} ET`;

const THEMES = {
  red: {
    text: "rgba(255,255,255,.86)", grid: "rgba(0,0,0,.07)", border: "rgba(255,255,255,.25)", cross: "rgba(255,255,255,.75)", labelBg: "#111111",
    up: "#ffffff", down: "#2a0405", volUp: "rgba(255,255,255,.38)", volDown: "rgba(42,4,5,.38)", closed: "rgba(0,0,0,.09)",
    lines: ["#ffffff", "#ffb020", "#111111", "#ffd2cc"], marker: "#ffffff",
  },
  dark: {
    text: "rgba(244,244,241,.78)", grid: "rgba(255,255,255,.045)", border: "rgba(255,255,255,.14)", cross: "rgba(244,244,241,.6)", labelBg: "#e5262a",
    up: "#f4f4f1", down: "#e5262a", volUp: "rgba(244,244,241,.22)", volDown: "rgba(229,38,42,.4)", closed: "rgba(229,38,42,.075)",
    lines: ["#f4f4f1", "#ffb020", "#e5262a", "#8c8c88"], marker: "#f4f4f1",
  },
};

export const lineColors = (variant = "red") => THEMES[variant].lines;

/**
 * Draws (or refreshes) a chart in `el`.
 * data: /api/series response. opts: { variant: "red"|"dark", mode: "candles"|"line", events: [{ at, label }] }
 * Returns { chart, screenshot(), fit() }.
 */
export function gapChart(el, data, { variant = "red", mode = "candles", events = [] } = {}) {
  const th = THEMES[variant];
  const S = data.series, multi = S.length > 1;
  const kind = multi ? "compare" : mode;
  const key = `${S.map((s) => s.symbol).join(",")}|${data.range}|${kind}|${variant}`;
  const times = Array.from({ length: data.points }, (_, i) => toChartTime(data.start + i * data.stepMs));

  let g = el._gc;
  const same = g && g.key === key;
  const keepRange = same && g.touched ? g.chart.timeScale().getVisibleLogicalRange() : null;
  if (!same) {
    if (g) { g.ro?.disconnect(); g.chart.remove(); }
    el.innerHTML = `<div class="tv-host"></div><div class="tv-legend" aria-live="off"></div>
      <button class="tv-reset" type="button" hidden aria-label="Reset zoom">Reset</button>`;
    const host = el.querySelector(".tv-host");
    const chart = createChart(host, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: th.text, fontFamily: "'JetBrains Mono', ui-monospace, monospace", fontSize: 11, attributionLogo: true },
      grid: { vertLines: { color: th.grid }, horzLines: { color: th.grid } },
      rightPriceScale: { borderColor: th.border, scaleMargins: { top: 0.2, bottom: 0.24 } },
      timeScale: { borderColor: th.border, timeVisible: true, secondsVisible: false, rightOffset: 3, tickMarkFormatter: tick, fixLeftEdge: true, fixRightEdge: true, lockVisibleTimeRangeOnResize: true },
      localization: { timeFormatter: fullTime },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: th.cross, style: LineStyle.Dashed, labelBackgroundColor: th.labelBg },
        horzLine: { color: th.cross, style: LineStyle.Dashed, labelBackgroundColor: th.labelBg },
      },
      // page scroll stays with the page: no wheel zoom, no vertical drag; pinch and sideways drag belong to the chart
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { mouseWheel: false, pinch: true, axisPressedMouseMove: { time: true, price: false }, axisDoubleClickReset: true },
      kineticScroll: { touch: true, mouse: false },
      trackingMode: { exitMode: TrackingModeExitMode.OnTouchEnd },
    });
    g = el._gc = { key, chart, el, touched: false };
    // hours when only the chain trades: full-height pale columns on their own hidden scale
    g.session = chart.addSeries(HistogramSeries, { priceScaleId: "session", color: th.closed, priceLineVisible: false, lastValueVisible: false, base: 0 });
    chart.priceScale("session").applyOptions({ scaleMargins: { top: 0, bottom: 0 }, visible: false });
    g.vol = chart.addSeries(HistogramSeries, { priceScaleId: "vol", priceFormat: { type: "custom", formatter: compact }, priceLineVisible: false, lastValueVisible: false });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.8, bottom: 0 }, visible: false });
    const usdFmt = { type: "custom", formatter: (p) => fmtUsd(p), minMove: 0.0001 };
    const pctFmt = { type: "custom", formatter: (p) => fmtPct(p), minMove: 0.01 };
    if (kind === "candles") {
      g.main = chart.addSeries(CandlestickSeries, { upColor: th.up, downColor: th.down, borderUpColor: th.up, borderDownColor: th.down, wickUpColor: th.up, wickDownColor: th.down, priceFormat: usdFmt });
      g.lines = [g.main];
    } else {
      g.lines = S.map((_, k) => chart.addSeries(LineSeries, {
        color: th.lines[k], lineWidth: k ? 2 : 3, priceFormat: multi ? pctFmt : usdFmt, crosshairMarkerRadius: 5,
        crosshairMarkerBorderColor: variant === "red" ? "#d42127" : "#0b0b0b", lastValueVisible: true, priceLineVisible: k === 0,
      }));
      g.main = g.lines[0];
    }
    if (multi) g.zero = g.main.createPriceLine({ price: 0, color: th.border, lineStyle: LineStyle.Dotted, lineWidth: 1, axisLabelVisible: false });
    g.markers = createSeriesMarkers(g.main, []);
    const reset = el.querySelector(".tv-reset");
    const touched = () => { if (!g.touched) { g.touched = true; reset.hidden = false; } };
    host.addEventListener("pointerdown", touched, { passive: true });
    host.addEventListener("touchstart", touched, { passive: true });
    reset.addEventListener("click", () => { g.touched = false; reset.hidden = true; fitView(g); });
    chart.subscribeCrosshairMove((p) => legend(g, p?.logical));
    g.legendEl = el.querySelector(".tv-legend");
  }
  g.data = data; g.times = times; g.kind = kind; g.th = th;

  // series data
  const closed = data.session || [];
  g.session.setData(times.map((t, i) => (closed[i] === false ? { time: t, value: 1 } : { time: t })));
  const s0 = S[0];
  g.vol.setData(times.map((t, i) => {
    const v = s0.vols[i]; if (!v) return { time: t };
    const c = s0.ohlc?.[i], up = c ? c.c >= c.o : true;
    return { time: t, value: v, color: up ? th.volUp : th.volDown };
  }));
  if (kind === "candles") {
    g.main.setData(times.map((t, i) => { const c = s0.ohlc?.[i]; return c ? { time: t, open: c.o, high: c.h, low: c.l, close: c.c } : { time: t }; }));
  } else if (!multi) {
    g.main.setData(times.map((t, i) => (s0.prices[i] != null ? { time: t, value: s0.prices[i] } : { time: t })));
  } else {
    g.rebased = S.map((s) => { const b = s.prices.find((p) => p != null); return s.prices.map((p) => (p == null || !b ? null : (p / b - 1) * 100)); });
    g.lines.forEach((ser, k) => ser.setData(times.map((t, i) => (g.rebased[k][i] != null ? { time: t, value: g.rebased[k][i] } : { time: t }))));
  }

  // close / lock / open markers that fall inside the range
  const start = data.start, end = data.start + data.points * data.stepMs;
  const marks = events.filter((e) => e.at >= start && e.at < end).map((e) => {
    const i = Math.min(data.points - 1, Math.floor((e.at - start) / data.stepMs));
    const open = /open/i.test(e.label);
    return { time: times[i], position: open ? "belowBar" : "aboveBar", shape: open ? "arrowUp" : /lock/i.test(e.label) ? "circle" : "arrowDown", color: th.marker, text: e.label, size: 1 };
  }).sort((a, b) => a.time - b.time);
  g.markers.setMarkers(marks);

  if (keepRange) g.chart.timeScale().setVisibleLogicalRange(keepRange);
  else fitView(g);
  legend(g, null);

  return {
    chart: g.chart,
    fit: () => fitView(g),
    screenshot: () => g.chart.takeScreenshot(),
  };
}

// Whole range on wide screens; on a phone only the latest 48 bars, the rest is a swipe (or pinch) away.
function fitView(g) {
  const n = g.data.points;
  if (g.el.clientWidth < 600 && n > 48) g.chart.timeScale().setVisibleLogicalRange({ from: n - 48, to: n + 2 });
  else g.chart.timeScale().fitContent();
}

// The reading in the top-left: whatever the crosshair is on, or the latest bar.
function legend(g, logical) {
  const { data, times, th } = g, S = data.series, n = data.points;
  let i = logical == null ? -1 : Math.round(logical);
  if (i < 0 || i >= n) { i = n - 1; while (i > 0 && S[0].prices[i] == null && !S[0].ohlc?.[i]) i--; }
  const s0 = S[0], c = s0.ohlc?.[i], closedNow = data.session?.[i] === false;
  const when = `<span class="tv-when">${escB(fullTime(times[i]))}${closedNow ? ` · <b>Wall St. closed</b>` : ""}</span>`;
  let body;
  if (g.kind === "compare") {
    body = S.map((s, k) => `<span class="tv-sym" style="--c:${th.lines[k]}"><i></i>${escB(s.symbol)} ${fmtPct(g.rebased[k][i])}</span>`).join("");
  } else if (c && g.kind === "candles") {
    const ch = (c.c / c.o - 1) * 100;
    body = `<span class="tv-sym"><b>${escB(s0.symbol)}</b></span><span class="tv-ohlc"><span class="tv-ohl">O <b>${fmtUsd(c.o)}</b> H <b>${fmtUsd(c.h)}</b> L <b>${fmtUsd(c.l)}</b> </span>C <b>${fmtUsd(c.c)}</b> <em class="${ch >= 0 ? "up" : "dn"}">${fmtPct(ch)}</em></span>`;
  } else {
    body = `<span class="tv-sym"><b>${escB(s0.symbol)}</b> ${s0.prices[i] != null ? fmtUsd(s0.prices[i]) : "no trades"}</span>`;
  }
  const vol = s0.vols[i] ? `<span class="tv-vol">Vol ${compact(s0.vols[i])} · ${s0.trades[i]} trades</span>` : `<span class="tv-vol">no trades in this bar</span>`;
  g.legendEl.innerHTML = `${body}${vol}${when}`;
}
