// "The gap": Wall Street's hand (white halftone) reaches down, the chain's hand (red wireframe) reaches up.
// Their fingertips never quite touch; the space between them shows the live gap.
// Built from one free-license photo (assets/hand.jpg) processed on a canvas, so the art is our own.

const TIP = { x: 740, y: 1390 }; // middle fingertip in the 1000x1500 source photo

export function mountHands(canvas, { reduced = false } = {}) {
  const ctx = canvas.getContext("2d");
  const img = new Image();
  img.src = "/assets/hand.jpg";
  const st = { w: 0, h: 0, dpr: 1, dots: [], mesh: null, mouse: { x: -999, y: -999 }, label: "GAP", value: "—", sub: "", t0: performance.now(), running: true, ready: false };

  function build() {
    const r = canvas.getBoundingClientRect();
    st.dpr = Math.min(2, devicePixelRatio || 1);
    st.w = r.width; st.h = r.height;
    canvas.width = Math.round(r.width * st.dpr); canvas.height = Math.round(r.height * st.dpr);
    if (!img.complete || !img.naturalWidth || !st.w) return;
    const scale = (st.h * 0.52) / TIP.y;
    st.scale = scale;
    const hw = Math.round(img.naturalWidth * scale * (1000 / img.naturalWidth)), hh = Math.round(img.naturalHeight * scale * (1000 / img.naturalWidth));
    const off = document.createElement("canvas");
    off.width = hw; off.height = hh;
    const o = off.getContext("2d", { willReadFrequently: true });
    o.drawImage(img, 0, 0, hw, hh);
    const data = o.getImageData(0, 0, hw, hh).data;
    let max = 0;
    const lumAt = (x, y) => { const i = (Math.min(hh - 1, Math.max(0, y | 0)) * hw + Math.min(hw - 1, Math.max(0, x | 0))) * 4; return (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255; };
    for (let y = 0; y < hh; y += 4) for (let x = 0; x < hw; x += 4) max = Math.max(max, lumAt(x, y));
    const norm = (v) => Math.min(1, v / (max || 1));
    // halftone (top hand, photo orientation): dots on a rotated grid feel more printed
    const s = Math.max(5, Math.round(st.h / 120));
    st.dots = [];
    for (let y = 0; y < hh; y += s) for (let x = (y / s) % 2 ? s / 2 : 0; x < hw; x += s) {
      const l = norm(lumAt(x, y));
      if (l < 0.07) continue;
      st.dots.push({ x, y, r: (s * 0.56) * Math.pow(l, 0.75) });
    }
    // wireframe (bottom hand, rotated 180 degrees): a grid draped over the brightness, like a 3D scan
    const g = Math.max(5, Math.round(st.h / 115));
    const cols = Math.ceil(hw / g) + 1, rows = Math.ceil(hh / g) + 1;
    const z = new Float32Array(cols * rows);
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) z[j * cols + i] = norm(lumAt(hw - i * g, hh - j * g)); // 180° rotation
    // two box-blur passes smooth the brightness so the draped grid curves instead of stepping
    for (let pass = 0; pass < 2; pass++) {
      const src = z.slice();
      for (let j = 1; j < rows - 1; j++) for (let i = 1; i < cols - 1; i++) {
        let s = 0;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) s += src[(j + dj) * cols + i + di];
        z[j * cols + i] = s / 9;
      }
    }
    st.mesh = { g, cols, rows, z };
    st.hw = hw; st.hh = hh;
    st.ready = true;
  }

  const ease = (k) => 1 - Math.pow(1 - k, 3);

  // exactly one animation loop at a time, even if the canvas leaves and re-enters the viewport quickly
  let scheduled = false;
  function loop() { if (!scheduled && !reduced) { scheduled = true; requestAnimationFrame(frame); } }
  function frame(now) {
    scheduled = false;
    if (!st.running) return;
    draw(now);
    loop();
  }

  function draw(now) {
    const { w, h, dpr } = st;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!st.ready) return;
    const t = (now - st.t0) / 1000;
    const intro = reduced ? 1 : ease(Math.min(1, t / 2.2));
    const breathe = reduced ? 0 : Math.sin(t * 1.3) * 6;
    const gap = 34 + breathe + (1 - intro) * h * 0.5;
    const cx = w * 0.5, cy = h * 0.5;
    const sc = st.scale;
    const tipX = TIP.x * sc, tipY = TIP.y * sc;

    // backdrop: concentric circles + crosshair, centered on the gap
    ctx.lineWidth = 1;
    for (let k = 1; k <= 4; k++) {
      ctx.strokeStyle = `rgba(244,244,241,${0.07 - k * 0.012})`;
      ctx.beginPath(); ctx.arc(cx, cy, k * h * 0.13, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.strokeStyle = "rgba(244,244,241,0.08)";
    ctx.beginPath(); ctx.moveTo(0, cy); ctx.lineTo(w, cy); ctx.moveTo(cx, 0); ctx.lineTo(cx, h); ctx.stroke();

    // top hand: halftone, fingertip parked just above the gap
    const ox = cx - tipX, oy = cy - gap / 2 - tipY;
    ctx.fillStyle = "#efeee9";
    const m = st.mouse;
    for (const d of st.dots) {
      let x = ox + d.x, y = oy + d.y;
      const dx = x - m.x, dy = y - m.y, dist2 = dx * dx + dy * dy;
      let r = d.r;
      if (dist2 < 6400) { const f = 1 - Math.sqrt(dist2) / 80; x += dx * f * 0.35; y += dy * f * 0.35; r *= 1 - f * 0.5; }
      if (y < -10 || y > h + 10) continue;
      ctx.beginPath(); ctx.arc(x, y, r, 0, 6.2832); ctx.fill();
    }

    // bottom hand: red wireframe, rotated 180°, fingertip just below the gap
    const { g, cols, rows, z } = st.mesh;
    const bx = cx - (st.hw - tipX), by = cy + gap / 2 - (st.hh - tipY);
    const wave = reduced ? 0 : t * 2;
    const P = (i, j) => {
      const v = z[j * cols + i];
      let x = bx + i * g, y = by + j * g - v * g * 0.45 + Math.sin(wave + j * 0.35) * v * 1.5;
      const dx = x - m.x, dy = y - m.y, d2 = dx * dx + dy * dy;
      if (d2 < 6400) y -= (1 - Math.sqrt(d2) / 80) * 10 * v;
      return [x, y, v];
    };
    // segments are bucketed by brightness so the mesh fades out at the edges instead of ending in steps
    const TH = 0.05, B = 5;
    const pts = new Array(cols * rows);
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) pts[j * cols + i] = P(i, j);
    const buckets = Array.from({ length: B }, () => new Path2D());
    const seg = (a, b, weight) => {
      const v = (a[2] + b[2]) / 2;
      if (a[2] < TH || b[2] < TH) return;
      const k = Math.min(B - 1, Math.floor(v * weight * B));
      buckets[k].moveTo(a[0], a[1]); buckets[k].lineTo(b[0], b[1]);
    };
    for (let j = 0; j < rows; j++) for (let i = 0; i + 1 < cols; i++) seg(pts[j * cols + i], pts[j * cols + i + 1], 1.15);
    for (let i = 0; i < cols; i += 2) for (let j = 0; j + 1 < rows; j++) seg(pts[j * cols + i], pts[(j + 1) * cols + i], 0.8);
    ctx.lineWidth = 1;
    buckets.forEach((p, k) => { ctx.strokeStyle = `rgba(239,48,44,${0.12 + (k / (B - 1)) * 0.85})`; ctx.stroke(p); });

    // the gap itself: a pulsing node and the live number
    const pulse = reduced ? 0.5 : (Math.sin(t * 3) + 1) / 2;
    ctx.fillStyle = `rgba(229,38,42,${0.18 + pulse * 0.2})`;
    ctx.beginPath(); ctx.arc(cx, cy, 14 + pulse * 8, 0, 6.2832); ctx.fill();
    ctx.fillStyle = "#e5262a"; ctx.beginPath(); ctx.arc(cx, cy, 5, 0, 6.2832); ctx.fill();
    if (intro > 0.9) {
      const a = Math.min(1, (intro - 0.9) * 10);
      ctx.globalAlpha = a;
      ctx.strokeStyle = "rgba(244,244,241,0.5)";
      ctx.beginPath(); ctx.moveTo(cx + 12, cy); ctx.lineTo(cx + 70, cy - 46); ctx.lineTo(w - 12, cy - 46); ctx.stroke();
      ctx.fillStyle = "#f4f4f1"; ctx.font = "700 12px 'JetBrains Mono', monospace"; ctx.textAlign = "right";
      ctx.fillText(st.label, w - 12, cy - 54);
      ctx.font = "700 26px 'JetBrains Mono', monospace"; ctx.fillStyle = st.value.startsWith("−") ? "#ff4a3d" : "#f4f4f1";
      ctx.fillText(st.value, w - 12, cy - 18);
      ctx.font = "500 11px 'JetBrains Mono', monospace"; ctx.fillStyle = "#8c8c88";
      ctx.fillText(st.sub, w - 12, cy - 2);
      ctx.textAlign = "left"; ctx.fillStyle = "#8c8c88"; ctx.font = "500 11px 'JetBrains Mono', monospace";
      ctx.fillText("WALL ST · real", 12, 22);
      ctx.fillStyle = "#ff4a3d";
      ctx.fillText("CHAIN · 24/7", 12, h - 14);
      ctx.globalAlpha = 1;
    }
  }

  img.onload = () => { build(); if (reduced) draw(performance.now()); else loop(); };
  new ResizeObserver(() => { build(); if (reduced) draw(performance.now()); }).observe(canvas);
  canvas.addEventListener("pointermove", (e) => { const r = canvas.getBoundingClientRect(); st.mouse = { x: e.clientX - r.left, y: e.clientY - r.top }; });
  canvas.addEventListener("pointerleave", () => { st.mouse = { x: -999, y: -999 }; });
  new IntersectionObserver(([e]) => {
    const was = st.running; st.running = e.isIntersecting;
    if (st.running && !was) loop();
  }).observe(canvas);

  return {
    setGap(label, value, sub) { st.label = label; st.value = value; st.sub = sub || ""; if (reduced) draw(performance.now()); },
  };
}
