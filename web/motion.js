// Motion layer: everything here is decoration on top of working UI, and all of it is off under prefers-reduced-motion.
//  - split-flap headings, chain heartbeat line, value-change flashes, card spotlight, magnetic buttons,
//    scroll-reactive ticker, paper sections that open up on entry.

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const finePointer = matchMedia("(pointer: fine)").matches;
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

export function initMotion() {
  if (reduced) return;
  splitFlap();
  heartbeat();
  valueFlashes();
  if (finePointer) { spotlight(); magnetic(); }
  reactiveTicker();
  paperOpen();
}

/* ---------- 1. split-flap headings ---------- */
const FLAP = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789$%+";
function splitFlap() {
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { io.unobserve(e.target); flap(e.target); } }), { threshold: 0.6 });
  $$(".sec-head h2, .statement").forEach((h) => { if (!h.hasAttribute("aria-label")) h.setAttribute("aria-label", h.textContent.replace(/\s+/g, " ").trim()); io.observe(h); });
}
function flap(el) {
  const nodes = [];
  const walk = (n) => { for (const c of n.childNodes) { if (c.nodeType === 3 && c.textContent.trim()) nodes.push({ node: c, text: c.textContent }); else if (c.nodeType === 1) walk(c); } };
  walk(el);
  const total = nodes.reduce((a, n) => a + n.text.length, 0);
  const dur = Math.min(900, 300 + total * 12), t0 = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - t0) / dur);
    let seen = 0;
    for (const n of nodes) {
      let s = "";
      for (let i = 0; i < n.text.length; i++, seen++) {
        const ch = n.text[i];
        s += seen / total < k || ch === " " || ch === "\n" ? ch : FLAP[(Math.random() * FLAP.length) | 0];
      }
      n.node.textContent = s;
    }
    if (k < 1) requestAnimationFrame(step); else nodes.forEach((n) => (n.node.textContent = n.text));
  };
  requestAnimationFrame(step);
}

/* ---------- 2. chain heartbeat: a live line that spikes on every on-chain trade ---------- */
function heartbeat() {
  const host = document.querySelector(".counters");
  if (!host) return;
  const wrap = document.createElement("div");
  wrap.className = "pulse";
  wrap.setAttribute("aria-hidden", "true");
  wrap.innerHTML = `<canvas></canvas><span class="pulse-l">CHAIN PULSE</span><span class="pulse-r mono"></span>`;
  host.after(wrap);
  const cv = wrap.querySelector("canvas"), ctx = cv.getContext("2d"), label = wrap.querySelector(".pulse-r");
  const pts = new Array(240).fill(0);
  let pending = [], lastMinute = [], dpr = 1;
  const size = () => { dpr = Math.min(2, devicePixelRatio || 1); cv.width = cv.clientWidth * dpr; cv.height = cv.clientHeight * dpr; };
  size(); new ResizeObserver(size).observe(cv);
  addEventListener("gap:trade", (e) => {
    const usd = e.detail?.usd || 0;
    const h = Math.min(1, Math.log10(Math.max(10, usd)) / 3.6) * (e.detail?.side === "sell" ? -1 : 1);
    // ECG-like beat: small lead-in, the spike, an undershoot, settle
    pending.push(h * 0.25, h, -h * 0.45, h * 0.12, 0);
    lastMinute.push(Date.now());
  });
  let visible = true;
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(wrap);
  let last = 0, phase = 0;
  const tick = (now) => {
    requestAnimationFrame(tick);
    if (!visible || now - last < 40) return;
    last = now; phase += 0.18;
    // shift left; new sample = idle wobble, or a trade spike (with a little ECG-like dip after)
    pts.shift();
    const t = pending.length ? pending.shift() : null;
    if (pending.length > 400) pending = pending.slice(-200); // tab was hidden: don't replay a backlog
    pts.push(t != null ? t : Math.sin(phase) * 0.03 + (Math.random() - 0.5) * 0.02);
    const w = cv.width, h = cv.height, mid = h / 2;
    ctx.clearRect(0, 0, w, h);
    ctx.lineWidth = 1.6 * dpr; ctx.lineJoin = "round";
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, "rgba(229,38,42,0)"); grad.addColorStop(0.65, "rgba(229,38,42,.75)"); grad.addColorStop(1, "#ff4a3d");
    ctx.strokeStyle = grad; ctx.beginPath();
    pts.forEach((v, i) => { const x = (i / (pts.length - 1)) * w, y = mid - v * (h * 0.44); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.stroke();
    const y = mid - pts.at(-1) * (h * 0.44);
    ctx.fillStyle = "#ff4a3d"; ctx.beginPath(); ctx.arc(w - 3 * dpr, y, 3.2 * dpr, 0, 6.283); ctx.fill();
    const cut = Date.now() - 60_000;
    lastMinute = lastMinute.filter((x) => x > cut);
    label.textContent = `${lastMinute.length} trades / min`;
  };
  requestAnimationFrame(tick);
}

/* ---------- 3. value flashes: numbers blink up/down when they change ---------- */
function valueFlashes() {
  const prev = new Map();
  const num = (s) => { const m = String(s).replace(/[−–]/g, "-").replace(/[^0-9.\-]/g, ""); const v = parseFloat(m); return Number.isFinite(v) ? v : null; };
  const scan = (root, rowSel, cellSel, keyOf) => {
    for (const row of root.querySelectorAll(rowSel)) {
      const key = keyOf(row); if (!key) continue;
      row.querySelectorAll(cellSel).forEach((cell, i) => {
        const k = `${key}:${i}`, v = num(cell.textContent), p = prev.get(k);
        prev.set(k, v);
        if (p == null || v == null || p === v) return;
        cell.classList.remove("tick-up", "tick-down"); void cell.offsetWidth;
        cell.classList.add(v > p ? "tick-up" : "tick-down");
      });
    }
  };
  const watch = (id, rowSel, cellSel, keyOf) => {
    const root = document.getElementById(id); if (!root) return;
    let queued = false;
    new MutationObserver(() => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; scan(root, rowSel, cellSel, keyOf); }); })
      .observe(root, { childList: true, subtree: true, characterData: true });
  };
  watch("board-body", "tr[data-sym]", "td.r", (r) => r.dataset.sym);
  watch("watch", ".wchip", ".mono", (r) => r.dataset.sym);
  watch("cp-kpis", ".cp-kpi", "b", (r) => r.querySelector("p")?.textContent);
}

/* ---------- 4. card spotlight that follows the cursor ---------- */
function spotlight() {
  const SEL = ".fcard, .stat, .spy-card, .tape-card, .sig, .cat-day, .call-card, .heat-focus, .cp-kpi";
  document.addEventListener("pointermove", (e) => {
    const card = e.target.closest?.(SEL); if (!card) return;
    const r = card.getBoundingClientRect();
    card.style.setProperty("--mx", `${e.clientX - r.left}px`);
    card.style.setProperty("--my", `${e.clientY - r.top}px`);
    card.classList.add("lit");
  }, { passive: true });
  document.addEventListener("pointerout", (e) => { const card = e.target.closest?.(SEL); if (card && !card.contains(e.relatedTarget)) card.classList.remove("lit"); });
}

/* ---------- 5. magnetic primary buttons ---------- */
function magnetic() {
  for (const b of $$(".btn-big, .pill-light, .play, .btn-ghost")) {
    b.addEventListener("pointermove", (e) => {
      const r = b.getBoundingClientRect();
      const x = (e.clientX - r.left - r.width / 2) * 0.18, y = (e.clientY - r.top - r.height / 2) * 0.3;
      b.style.transform = `translate(${x}px, ${y}px)`;
    });
    b.addEventListener("pointerleave", () => { b.style.transform = ""; });
  }
}

/* ---------- 6. ticker speeds up with scroll velocity ---------- */
// Driven by our own rAF loop (translate3d on the GPU), not by changing a CSS animation's playbackRate:
// re-timing a running CSS animation every frame makes Chrome re-sync it and the ticker visibly stalls while scrolling.
function reactiveTicker() {
  const box = document.querySelector(".marquee"), track = document.querySelector(".marquee-track");
  if (!box || !track) return;
  track.classList.add("js-driven");
  const BASE = 40; // px per second
  let x = 0, half = 0, boost = 0, lastY = scrollY, lastT = performance.now(), visible = true, hover = false;
  const measure = () => { half = track.scrollWidth / 2; };
  new ResizeObserver(measure).observe(track);
  new MutationObserver(measure).observe(track, { childList: true });
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(box);
  box.addEventListener("pointerenter", () => { hover = true; });
  box.addEventListener("pointerleave", () => { hover = false; });
  addEventListener("scroll", () => {
    const now = performance.now(), v = Math.abs(scrollY - lastY) / Math.max(16, now - lastT); // px per ms
    lastY = scrollY; lastT = now;
    boost = Math.min(5, Math.max(boost, v * 3));
  }, { passive: true });
  let prev = performance.now();
  const frame = (now) => {
    const dt = Math.min(0.05, (now - prev) / 1000); // clamp: a hidden tab must not jump on return
    prev = now;
    if (visible && half > 0) {
      const target = hover ? 0 : 1 + boost;
      frame.speed = (frame.speed ?? 1) + (target - (frame.speed ?? 1)) * Math.min(1, dt * 6);
      x -= BASE * frame.speed * dt;
      if (-x >= half) x += half;
      track.style.transform = `translate3d(${x.toFixed(2)}px,0,0)`;
      boost *= Math.pow(0.15, dt); // settle back to normal speed within ~1 s
    }
    requestAnimationFrame(frame);
  };
  measure();
  requestAnimationFrame(frame);
}

/* ---------- 7. paper sections open up as they enter ---------- */
function paperOpen() {
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("opened"); io.unobserve(e.target); } }), { threshold: 0.08 });
  $$(".paper, .cpanel").forEach((p) => { p.classList.add("closed"); io.observe(p); });
}
