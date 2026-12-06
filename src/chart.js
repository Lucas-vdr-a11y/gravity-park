// src/chart.js - Canvas 2D G-force telemetry chart.
// Exports createChart(canvas) -> { draw(samples, index), pick(clientX), destroy() }
// The HTML owns the legend; this canvas draws scales, traces and the playhead only.

const COLOR = {
  vertical: '#d95938', // lacquer vermilion -> chart rust
  lateral: '#2f7d78',  // teal
  baseline: '#b8ad92',
  grid: '#ddd6c2',
  ink: '#17392d',
  paper: '#f4f0e4',
  empty: '#6d7a68'
};
const SERIES = [['verticalG', COLOR.vertical], ['lateralG', COLOR.lateral]];
const MARGIN = { top: 34, right: 16, bottom: 30, left: 46 };
const FONT = '11px Iowan Old Style, Georgia, serif';

const xOf = (s) => (s.s !== undefined ? s.s : s.time);
const yOf = (s, field) => (Number.isFinite(s[field]) ? s[field] : 0);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function niceStep(range, target) {
  if (!(range > 0)) return 1;
  const raw = range / target;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  return (norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10) * mag;
}

function nextNiceStep(step) {
  const mag = Math.pow(10, Math.floor(Math.log10(step)));
  const norm = step / mag;
  return (norm < 1.5 ? 2 : norm < 3.5 ? 5 : 10) * mag;
}

function fitXStep(x0, x1, target, measure, plotW) {
  let step = niceStep(x1 - x0, target);
  for (let tries = 0; tries < 6; tries++) {
    const decimals = decimalsForStep(step);
    const values = [];
    for (let v = Math.ceil(x0 / step) * step; v <= x1 + step * 1e-6; v += step) values.push(v);
    if (values.length <= 2) return step;
    let maxW = 0;
    for (const v of values) {
      const label = `${formatTick(v, decimals)} m`;
      const labelW = measure(label);
      if (labelW > maxW) maxW = labelW;
    }
    const minGap = maxW + 10;
    const tickSpacing = (step / (x1 - x0)) * plotW;
    if (tickSpacing >= minGap) return step;
    step = nextNiceStep(step);
  }
  return step;
}

function decimalsForStep(step) {
  if (!(step > 0) || step >= 1) return 0;
  return Math.min(3, Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)));
}

function formatTick(v, decimals) {
  const n = Math.abs(v) < (decimals ? 0.5 * Math.pow(10, -decimals) : 1e-9) ? 0 : v;
  const s = n.toFixed(decimals);
  return s === '-0' ? '0' : s;
}

export function createChart(canvas) {
  const ctx = canvas.getContext('2d');
  let samples = [], cursor = -1;
  let w = 0, h = 0, dpr = 0;
  let plot = null, raf = 0, ro = null;

  function resize() {
    const cw = canvas.clientWidth || w || 300;
    const ch = canvas.clientHeight || h || 140;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    if (cw === w && ch === h && ratio === dpr) return;
    w = cw; h = ch; dpr = ratio;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    plot = null;
  }

  // Static layer: rebuilt only when the sample array identity or size changes.
  function build() {
    const g = { left: MARGIN.left, right: w - MARGIN.right, top: MARGIN.top, bottom: h - MARGIN.bottom };
    g.plotW = Math.max(1, g.right - g.left);
    g.plotH = Math.max(1, g.bottom - g.top);

    let x0 = Infinity, x1 = -Infinity, yMin = 0, yMax = 0;
    for (const s of samples) {
      const x = xOf(s);
      if (!Number.isFinite(x)) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      for (const [field] of SERIES) {
        const v = yOf(s, field);
        if (v < yMin) yMin = v;
        if (v > yMax) yMax = v;
      }
    }
    if (!isFinite(x0) || !isFinite(x1) || x0 === x1) { x0 = 0; x1 = 1; }
    const pad = Math.max(0.5, (yMax - yMin) * 0.12) * 0.5;
    yMin = Math.min(yMin, -1) - pad;
    yMax = Math.max(yMax, 1, yMin + 2) + pad;
    const xp = (x1 - x0) * 0.02;
    x0 -= xp; x1 += xp;

    const measure = (text) => {
      if (ctx && typeof ctx.measureText === 'function') {
        ctx.font = FONT;
        const m = ctx.measureText(text);
        if (m && Number.isFinite(m.width)) return m.width;
      }
      return text.length * 6.2;
    };

    const yStep = niceStep(yMax - yMin, 4);
    const yDecimals = decimalsForStep(yStep);
    let yLabelMax = 0;
    for (let v = Math.ceil(yMin / yStep) * yStep; v <= yMax + yStep * 1e-6; v += yStep) {
      const vv = Math.abs(v) < yStep * 1e-6 ? 0 : v;
      const label = formatTick(vv, yDecimals);
      const text = vv > 0 && label !== '0' ? `+${label}` : label;
      const labelW = measure(text);
      if (labelW > yLabelMax) yLabelMax = labelW;
    }
    const left = Math.min(Math.max(MARGIN.left, Math.ceil(yLabelMax + 10)), Math.max(30, w - 56));
    g.left = left;
    g.right = w - MARGIN.right;
    g.plotW = Math.max(1, g.right - g.left);

    // Reserve right edge for the final distance label when it would overflow.
    const xTarget = Math.max(3, Math.floor(g.plotW / 72));
    let xStep = fitXStep(x0, x1, xTarget, (t) => measure(t), g.plotW);
    let xDecimals = decimalsForStep(xStep);
    const xValues = [];
    for (let v = Math.ceil(x0 / xStep) * xStep; v <= x1 + xStep * 1e-6; v += xStep) xValues.push(v);
    if (xValues.length) {
      const last = xValues[xValues.length - 1];
      const lastLabel = `${formatTick(last, xDecimals)} m`;
      const lastW = measure(lastLabel);
      const overflow = (g.left + ((last - x0) / (x1 - x0)) * g.plotW + lastW / 2) - (w - 2);
      if (overflow > 0) {
        g.right = Math.max(g.left + 40, g.right - Math.ceil(overflow));
        g.plotW = Math.max(1, g.right - g.left);
        xStep = fitXStep(x0, x1, xTarget, (t) => measure(t), g.plotW);
        xDecimals = decimalsForStep(xStep);
        xValues.length = 0;
        for (let v = Math.ceil(x0 / xStep) * xStep; v <= x1 + xStep * 1e-6; v += xStep) xValues.push(v);
      }
    }

    const sx = (x) => g.left + ((x - x0) / (x1 - x0)) * g.plotW;
    const sy = (y) => g.top + ((yMax - y) / (yMax - yMin)) * g.plotH;

    const layer = document.createElement('canvas');
    layer.width = canvas.width;
    layer.height = canvas.height;
    const c = layer.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = COLOR.paper;
    c.fillRect(0, 0, w, h);
    c.font = FONT;
    c.textBaseline = 'middle';
    c.lineWidth = 1;

    if (!samples.length) {
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = COLOR.empty;
      c.font = `italic 12px Iowan Old Style, Georgia, serif`;
      c.fillText('Run a test to see vertical and lateral G along the track.', w / 2, h / 2);
      return { layer, g, x0, x1, sx, sy, samples };
    }

    // Signed G grid and labels.
    for (let v = Math.ceil(yMin / yStep) * yStep; v <= yMax + yStep * 1e-6; v += yStep) {
      const vv = Math.abs(v) < yStep * 1e-6 ? 0 : v;
      const y = sy(vv);
      c.beginPath();
      c.moveTo(g.left, y);
      c.lineTo(g.right, y);
      c.strokeStyle = COLOR.grid;
      c.stroke();
      c.fillStyle = COLOR.ink;
      c.textAlign = 'right';
      c.textBaseline = 'middle';
      const label = formatTick(vv, yDecimals);
      c.fillText(vv > 0 && label !== '0' ? `+${label}` : label, g.left - 6, y);
    }

    // Distance grid and labels.
    for (const v of xValues) {
      const x = sx(v);
      if (x < g.left - 1 || x > g.right + 1) continue;
      c.beginPath();
      c.moveTo(x, g.top);
      c.lineTo(x, g.bottom);
      c.strokeStyle = COLOR.grid;
      c.stroke();
      c.fillStyle = COLOR.ink;
      const label = `${formatTick(v, xDecimals)} m`;
      const labelW = measure(label);
      const half = labelW / 2;
      let align = 'center';
      let tx = x;
      if (x - half < 1) { align = 'left'; tx = Math.max(1, g.left); }
      if (x + half > w - 1) { align = 'right'; tx = Math.min(w - 1, g.right); }
      c.textAlign = align;
      c.textBaseline = 'top';
      c.fillText(label, tx, g.bottom + 6);
      c.textBaseline = 'middle';
    }

    // The dashed 1 G baseline is the only dashed guide (zero is a plain grid line).
    const y1 = sy(1);
    c.beginPath();
    c.moveTo(g.left, y1);
    c.lineTo(g.right, y1);
    c.strokeStyle = COLOR.baseline;
    c.setLineDash([6, 5]);
    c.stroke();
    c.setLineDash([]);

    c.lineWidth = 1.6;
    c.lineJoin = 'round';
    for (const [field, color] of SERIES) {
      c.strokeStyle = color;
      c.beginPath();
      let started = false;
      for (const s of samples) {
        const x = xOf(s);
        if (!Number.isFinite(x)) continue;
        const px = sx(x), py = sy(yOf(s, field));
        if (!started) { c.moveTo(px, py); started = true; }
        else c.lineTo(px, py);
      }
      c.stroke();
    }
    return { layer, g, x0, x1, sx, sy, samples };
  }

  function ensurePlot() {
    if (!plot || plot.samples !== samples) plot = build();
    return plot;
  }

  // Per-frame work: blit the cached plot, then a thin, clamped playhead.
  function paint() {
    const p = ensurePlot();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(p.layer, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const s = samples[cursor];
    if (!s || !Number.isFinite(xOf(s))) return;
    const px = clamp(p.sx(xOf(s)), p.g.left, p.g.right);
    ctx.beginPath();
    ctx.moveTo(px, p.g.top);
    ctx.lineTo(px, p.g.bottom);
    ctx.strokeStyle = COLOR.ink;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const [field, color] of SERIES) {
      const py = clamp(p.sy(yOf(s, field)), p.g.top, p.g.bottom);
      ctx.beginPath();
      ctx.arc(px, py, 3.4, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = COLOR.paper;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  function schedule() {
    if (raf) return;
    if (typeof requestAnimationFrame === 'undefined') { paint(); return; }
    raf = requestAnimationFrame(() => { raf = 0; paint(); });
  }

  function draw(nextSamples, nextIndex) {
    samples = Array.isArray(nextSamples) ? nextSamples : [];
    cursor = Number.isInteger(nextIndex) && nextIndex >= 0 ? nextIndex : -1;
    resize();
    ensurePlot(); // keep pick's geometry current even before the RAF paints
    schedule();
  }

  // Map a clientX to the nearest sample index, in CSS pixels along the distance axis.
  function pick(clientX) {
    const p = ensurePlot();
    if (!samples.length) return null;
    const rect = canvas.getBoundingClientRect();
    const px = clientX - rect.left;
    if (px < p.g.left || px > p.g.right) return null;
    const target = p.x0 + ((px - p.g.left) / p.g.plotW) * (p.x1 - p.x0);
    let best = 0, bestD = Infinity;
    for (let i = 0; i < samples.length; i++) {
      const x = xOf(samples[i]);
      if (!Number.isFinite(x)) continue;
      const d = Math.abs(x - target);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  function destroy() {
    if (raf && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(raf);
    raf = 0;
    if (ro) ro.disconnect();
    plot = null;
    samples = [];
  }

  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => { resize(); schedule(); });
    ro.observe(canvas);
  }
  resize();

  return { draw, pick, destroy };
}
