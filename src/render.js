import { stepCrowd } from './guests.js';

// Isometric park renderer. World coordinates: x/z on the ground, y = height.
// World scale: 1 grid unit = 1 metre, matching park.js facility coordinates and
// track.js sample coordinates. fit(), draw() and pick() all use this scale.
const ISO_X = 0.8660254;
const ISO_Y = 0.5;

export function createRenderer(canvas) {
  let ctx = typeof canvas?.getContext === 'function' ? canvas.getContext('2d') : null;
  let renderCtx = ctx;
  let zoomLevel = 1;
  let transform = { cx: 0, cy: 0, scale: 8 };
  let lastView = null;
  let lastSize = '';
  let staticKey = '';
  let staticCanvas = null;
  let staticCtx = null;
  let lastFrameTime = 0;
  // Reused per frame for same viewport to avoid per-frame crowd buffer allocations.
  let crowdCellCounts = null;
  let crowdCohortCounts = null;
  let crowdBufCells = 0;

  const project = (x, z, y = 0) => ({
    x: transform.cx + (x - z) * ISO_X * transform.scale,
    y: transform.cy + ((x + z) * ISO_Y - y) * transform.scale,
  });

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    return { width, height, dpr, size: `${Math.round(rect.width)}x${Math.round(rect.height)}` };
  }

  function fit(samples, facilities, width, height) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, maxY = 0;
    const consider = (p, weight = 1) => {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.z)) return;
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
      if (Number.isFinite(p.y)) maxY = Math.max(maxY, p.y);
      return weight;
    };
    for (const p of samples) consider(p);
    // Facilities matter for framing, but don't let scattered path tiles blow up the world.
    const coreFacilities = facilities.filter((f) => f && f.type !== 'path');
    const points = coreFacilities.length ? coreFacilities : facilities;
    for (const p of points) consider(p);
    if (!Number.isFinite(minX)) { minX = maxX = minZ = maxZ = 0; }

    // Adaptive scenic extent: comfortable acreage around content, grows with large drafts.
    const spanX = Math.max(1, maxX - minX);
    const spanZ = Math.max(1, maxZ - minZ);
    const contentSpan = Math.max(spanX, spanZ);
    const margin = Math.max(14, Math.min(28, contentSpan * 0.45 + 10));
    minX -= margin; maxX += margin;
    minZ -= margin; maxZ += margin;
    // Keep a sane minimum so tiny/empty parks still feel like a park, not a diorama.
    const minHalf = 22;
    const cx0 = (minX + maxX) / 2;
    const cz0 = (minZ + maxZ) / 2;
    minX = Math.min(minX, cx0 - minHalf); maxX = Math.max(maxX, cx0 + minHalf);
    minZ = Math.min(minZ, cz0 - minHalf); maxZ = Math.max(maxZ, cz0 + minHalf);

    let pxMin = Infinity, pxMax = -Infinity, pyMin = Infinity, pyMax = -Infinity;
    for (const x of [minX, maxX]) for (const z of [minZ, maxZ]) {
      const px = (x - z) * ISO_X, py = (x + z) * ISO_Y;
      pxMin = Math.min(pxMin, px); pxMax = Math.max(pxMax, px);
      pyMin = Math.min(pyMin, py); pyMax = Math.max(pyMax, py);
    }
    // Top margin clears the DOM overlay badge ("Park overview") so station remains visible.
    const topSafeWorld = 7;
    pyMin -= topSafeWorld;
    const pad = 1.08;
    const scale = Math.min(
      width / (Math.max(10, (pxMax - pxMin) * pad)),
      height / (Math.max(8, (pyMax - pyMin) * pad)),
    ) * zoomLevel;
    transform = {
      cx: width / 2 - ((pxMin + pxMax) / 2) * scale,
      cy: height / 2 - ((pyMin + pyMax) / 2) * scale + Math.max(10, height * 0.035),
      scale,
    };
    return { minX, maxX, minZ, maxZ, midX: (minX + maxX) / 2, midZ: (minZ + maxZ) / 2, maxY, contentSpan };
  }

  function poly(coords, fill, stroke, lineWidth) {
    renderCtx.beginPath();
    coords.forEach(([x, z, y], i) => {
      const p = project(x, z, y || 0);
      if (i === 0) renderCtx.moveTo(p.x, p.y); else renderCtx.lineTo(p.x, p.y);
    });
    renderCtx.closePath();
    if (fill) { renderCtx.fillStyle = fill; renderCtx.fill(); }
    if (stroke) { renderCtx.strokeStyle = stroke; renderCtx.lineWidth = lineWidth || 1; renderCtx.stroke(); }
  }

  function drawStaticTo(targetCtx, bounds, facilities, dpr) {
    const prev = renderCtx;
    renderCtx = targetCtx;
    drawGround(bounds, dpr);
    drawFacilities(facilities, bounds, dpr);
    renderCtx = prev;
  }

  function drawGround(bounds, dpr) {
    const { minX, maxX, minZ, maxZ, midX, midZ } = bounds;
    const span = Math.max(20, maxX - minX, maxZ - minZ);
    const thickness = 2.4;
    // raised slab side faces first (depth)
    poly([[minX - 2, minZ - 2, -thickness], [maxX + 2, minZ - 2, -thickness], [maxX + 2, minZ - 2, 0], [minX - 2, minZ - 2, 0]], '#5a7f4a');
    poly([[minX - 2, maxZ + 2, -thickness], [maxX + 2, maxZ + 2, -thickness], [maxX + 2, maxZ + 2, 0], [minX - 2, maxZ + 2, 0]], '#4d6f40');
    poly([[minX - 2, minZ - 2, -thickness], [minX - 2, maxZ + 2, -thickness], [minX - 2, maxZ + 2, 0], [minX - 2, minZ - 2, 0]], '#46633a');
    // top grass
    poly([[minX - 2, minZ - 2, 0], [maxX + 2, minZ - 2, 0], [maxX + 2, maxZ + 2, 0], [minX - 2, maxZ + 2, 0]], '#7a9f5c');

    // Warm grass patches and a soft sunlight wash to break up the field.
    const patch = (cx, cz, rx, rz, color, alpha = 0.32) => {
      renderCtx.save();
      renderCtx.globalAlpha = alpha;
      renderCtx.beginPath();
      for (let i = 0; i <= 36; i++) {
        const a = (i / 36) * Math.PI * 2;
        const wob = 1 + Math.sin(a * 3 + cx * 0.2) * 0.08 + Math.cos(a * 2 + cz * 0.2) * 0.05;
        const p = project(cx + Math.cos(a) * rx * wob, cz + Math.sin(a) * rz * wob, 0.03);
        if (i === 0) renderCtx.moveTo(p.x, p.y); else renderCtx.lineTo(p.x, p.y);
      }
      renderCtx.closePath();
      renderCtx.fillStyle = color;
      renderCtx.fill();
      renderCtx.restore();
    };
    patch(midX - span * 0.18, midZ - span * 0.08, span * 0.22, span * 0.16, '#d9c57a', 0.16); // sunlight
    patch(midX + span * 0.16, midZ + span * 0.12, span * 0.18, span * 0.13, '#91b06a', 0.22);
    patch(midX - span * 0.24, midZ + span * 0.18, span * 0.14, span * 0.1, '#6f9452', 0.18);
    patch(midX + span * 0.05, midZ - span * 0.24, span * 0.16, span * 0.1, '#a8bf72', 0.14);

    // subtle grid (kept light so the acreage reads as space, not a blueprint)
    renderCtx.strokeStyle = 'rgba(23,57,45,0.05)';
    renderCtx.lineWidth = Math.max(1, dpr * 0.7);
    const gridStep = span > 70 ? 8 : 4;
    for (let g = Math.floor(minX / gridStep) * gridStep; g <= maxX; g += gridStep) {
      const a = project(g, minZ, 0.01), b = project(g, maxZ, 0.01);
      renderCtx.beginPath(); renderCtx.moveTo(a.x, a.y); renderCtx.lineTo(b.x, b.y); renderCtx.stroke();
    }
    for (let g = Math.floor(minZ / gridStep) * gridStep; g <= maxZ; g += gridStep) {
      const a = project(minX, g, 0.01), b = project(maxX, g, 0.01);
      renderCtx.beginPath(); renderCtx.moveTo(a.x, a.y); renderCtx.lineTo(b.x, b.y); renderCtx.stroke();
    }

    // Adaptive pond near-left, away from rails/operational entrance (track origin is near center).
    // Long axis scales with world but is capped to ~45m for readability.
    const pondCx = minX + span * 0.28;
    const pondCz = midZ + span * 0.06;
    const rx = Math.min(22.5, Math.max(7, span * 0.22)); // length up to ~45m
    const rz = Math.max(4.2, rx * 0.48);
    const shore = (a, extraR = 0, extraZ = 0) => {
      const wob = 1
        + Math.sin(a * 2.2) * 0.08
        + Math.sin(a * 5.1 + 0.7) * 0.035
        + Math.cos(a * 3.4 + 1.1) * 0.04;
      return {
        x: pondCx + Math.cos(a) * (rx + extraR) * wob,
        z: pondCz + Math.sin(a) * (rz + extraR * 0.55) * wob + extraZ,
      };
    };
    // sandy bank underlay
    renderCtx.beginPath();
    for (let i = 0; i <= 72; i++) {
      const a = (i / 72) * Math.PI * 2;
      const w = shore(a, 1.1, 0.15);
      const p = project(w.x, w.z, 0.04);
      if (i === 0) renderCtx.moveTo(p.x, p.y); else renderCtx.lineTo(p.x, p.y);
    }
    renderCtx.closePath();
    renderCtx.fillStyle = '#d8caa0';
    renderCtx.fill();
    // water
    renderCtx.beginPath();
    for (let i = 0; i <= 72; i++) {
      const a = (i / 72) * Math.PI * 2;
      const w = shore(a, 0, 0);
      const p = project(w.x, w.z, 0.08);
      if (i === 0) renderCtx.moveTo(p.x, p.y); else renderCtx.lineTo(p.x, p.y);
    }
    renderCtx.closePath();
    renderCtx.fillStyle = '#3f86a6';
    renderCtx.fill();
    renderCtx.strokeStyle = '#2d6f8d';
    renderCtx.lineWidth = Math.max(1, 1.2 * dpr);
    renderCtx.stroke();
    // shoreline highlight on near side
    renderCtx.beginPath();
    for (let i = 32; i <= 72; i++) {
      const a = (i / 72) * Math.PI * 2;
      const w = shore(a, 0.45, 0.1);
      const p = project(w.x, w.z, 0.06);
      if (i === 32) renderCtx.moveTo(p.x, p.y); else renderCtx.lineTo(p.x, p.y);
    }
    renderCtx.strokeStyle = 'rgba(246,236,210,0.9)';
    renderCtx.lineWidth = Math.max(1.5, 2.2 * dpr);
    renderCtx.stroke();
    // ripples
    renderCtx.strokeStyle = 'rgba(244,247,248,0.22)';
    renderCtx.lineWidth = Math.max(1, dpr);
    for (let r = 1; r <= 3; r++) {
      renderCtx.beginPath();
      for (let i = 0; i <= 36; i++) {
        const a = (i / 36) * Math.PI * 2;
        const w = shore(a, -(rx * (0.22 * r)), 0);
        const p = project(w.x, w.z, 0.09);
        if (i === 0) renderCtx.moveTo(p.x, p.y); else renderCtx.lineTo(p.x, p.y);
      }
      renderCtx.closePath();
      renderCtx.stroke();
    }

    // Planted copses scattered across acreage (spaced, varied 5–12m silhouettes).
    const copses = [
      [minX + span * 0.12, minZ + span * 0.18],
      [minX + span * 0.44, minZ + span * 0.14],
      [maxX - span * 0.16, minZ + span * 0.26],
      [maxX - span * 0.12, midZ + span * 0.05],
      [minX + span * 0.16, maxZ - span * 0.18],
      [midX + span * 0.18, maxZ - span * 0.14],
      [midX - span * 0.05, minZ + span * 0.38],
      [maxX - span * 0.34, maxZ - span * 0.28],
    ];
    let ti = 0;
    for (let ci = 0; ci < copses.length; ci++) {
      const [gx, gz] = copses[ci];
      const count = 3 + (ci % 3); // 3-5 trees per copse, spaced out
      for (let t = 0; t < count; t++) {
        const a = (t / count) * Math.PI * 2 + ci * 1.1;
        const r = 2.2 + (t % 3) * 1.8;
        const wx = gx + Math.cos(a) * r;
        const wz = gz + Math.sin(a) * r * 0.72;
        // keep clear of pond center area
        const dx = wx - pondCx;
        const dz = wz - pondCz;
        if ((dx * dx) / ((rx + 3) * (rx + 3)) + (dz * dz) / ((rz + 2.5) * (rz + 2.5)) < 1) continue;
        // keep a loose clearing around ride core
        if (Math.abs(wx - midX) < span * 0.16 && Math.abs(wz - midZ) < span * 0.16) continue;
        const heightM = 5 + ((ti * 1.7 + ci * 2.3) % 7); // 5..12m
        drawTree(wx, wz, heightM, dpr, ti);
        ti++;
      }
    }
  }

  function drawTree(wx, wz, heightM, dpr, seed = 0) {
    const h = Math.max(5, Math.min(12, heightM));
    const canopyR = 1.1 + h * 0.11 + (seed % 2) * 0.2;
    const base = project(wx, wz, 0);
    const crownBaseY = h * 0.34;
    const top = project(wx, wz, h);
    const mid = project(wx, wz, h * 0.62);
    const left = project(wx - canopyR, wz, crownBaseY);
    const right = project(wx + canopyR, wz, crownBaseY);
    const leftMid = project(wx - canopyR * 0.72, wz - canopyR * 0.18, h * 0.48);
    const rightMid = project(wx + canopyR * 0.72, wz + canopyR * 0.18, h * 0.48);
    // sunlight shadow (cast away from light)
    renderCtx.fillStyle = 'rgba(28, 35, 18, 0.16)';
    renderCtx.beginPath();
    renderCtx.ellipse(base.x + 4 * dpr, base.y + 2.5 * dpr, Math.max(4, canopyR * 3.2 * dpr), Math.max(2, canopyR * 1.5 * dpr), -0.2, 0, Math.PI * 2);
    renderCtx.fill();
    // trunk
    renderCtx.strokeStyle = '#6a5036';
    renderCtx.lineWidth = Math.max(1.2, 1.8 * dpr);
    renderCtx.beginPath();
    renderCtx.moveTo(base.x, base.y);
    renderCtx.lineTo(project(wx, wz, crownBaseY + 0.2).x, project(wx, wz, crownBaseY + 0.2).y);
    renderCtx.stroke();
    // canopy (layered for legible silhouette)
    const greens = ['#3f7a52', '#4f8e5d', '#5a9a63'];
    renderCtx.fillStyle = greens[seed % greens.length];
    renderCtx.beginPath();
    renderCtx.moveTo(top.x, top.y);
    renderCtx.lineTo(leftMid.x, leftMid.y);
    renderCtx.lineTo(left.x, left.y);
    renderCtx.lineTo(right.x, right.y);
    renderCtx.lineTo(rightMid.x, rightMid.y);
    renderCtx.closePath();
    renderCtx.fill();
    // inner highlight
    renderCtx.fillStyle = 'rgba(210,236,170,0.18)';
    renderCtx.beginPath();
    renderCtx.moveTo(top.x, top.y);
    renderCtx.lineTo(mid.x - canopyR * 1.2 * dpr, mid.y + canopyR * 0.2 * dpr);
    renderCtx.lineTo(mid.x + canopyR * 0.2 * dpr, mid.y + canopyR * 0.9 * dpr);
    renderCtx.closePath();
    renderCtx.fill();
    renderCtx.strokeStyle = 'rgba(23,57,45,0.28)';
    renderCtx.lineWidth = Math.max(1, dpr);
    renderCtx.stroke();
  }

  function drawFacilities(facilities, bounds, dpr) {
    // shadows for non-path facilities
    for (const f of facilities) {
      if (!Number.isFinite(f.x) || !Number.isFinite(f.z)) continue;
      if (f.type === 'path') continue;
      const s0 = project(f.x, f.z, 0);
      renderCtx.fillStyle = 'rgba(0,0,0,0.18)';
      renderCtx.beginPath();
      renderCtx.ellipse(s0.x + 2 * dpr, s0.y + 1.5 * dpr, Math.max(5, 7 * dpr), Math.max(2.5, 3.5 * dpr), 0, 0, Math.PI * 2);
      renderCtx.fill();
    }
    // path tiles
    for (const f of facilities) {
      if (!Number.isFinite(f.x) || !Number.isFinite(f.z)) continue;
      if (f.type !== 'path') continue;
      const p0 = project(f.x - 0.45, f.z - 0.45, 0.02);
      const p1 = project(f.x + 0.45, f.z - 0.45, 0.02);
      const p2 = project(f.x + 0.45, f.z + 0.45, 0.02);
      const p3 = project(f.x - 0.45, f.z + 0.45, 0.02);
      renderCtx.beginPath();
      renderCtx.moveTo(p0.x, p0.y); renderCtx.lineTo(p1.x, p1.y); renderCtx.lineTo(p2.x, p2.y); renderCtx.lineTo(p3.x, p3.y);
      renderCtx.closePath();
      renderCtx.fillStyle = '#d8c9a3';
      renderCtx.fill();
      renderCtx.strokeStyle = '#b8a98a';
      renderCtx.lineWidth = Math.max(1, dpr);
      renderCtx.stroke();
    }
    // connect adjacent path tiles
    const pathSet = new Set(facilities.filter((f) => f.type === 'path').map((f) => `${f.x},${f.z}`));
    renderCtx.strokeStyle = '#c9b892';
    renderCtx.lineWidth = Math.max(2, 2.2 * dpr);
    for (const f of facilities) {
      if (f.type !== 'path') continue;
      for (const [dx, dz] of [[1, 0], [0, 1]]) {
        if (pathSet.has(`${f.x + dx},${f.z + dz}`)) {
          const a = project(f.x, f.z, 0.02);
          const b = project(f.x + dx, f.z + dz, 0.02);
          renderCtx.beginPath();
          renderCtx.moveTo(a.x, a.y);
          renderCtx.lineTo(b.x, b.y);
          renderCtx.stroke();
        }
      }
    }
    // buildings / rides
    for (const f of facilities) {
      if (!Number.isFinite(f.x) || !Number.isFinite(f.z)) continue;
      if (f.type === 'snack') drawSnack(f, dpr);
      else if (f.type === 'thrill') drawThrill(f, dpr);
    }
  }

  function drawSnack(f, dpr) {
    const x = f.x, z = f.z;
    // base
    poly([[x - 1.1, z - 1.1, 0], [x + 1.1, z - 1.1, 0], [x + 1.1, z + 1.1, 0], [x - 1.1, z + 1.1, 0]], '#d95938', '#a83a25', Math.max(1, dpr));
    // walls height
    poly([[x - 1.1, z - 1.1, 0], [x + 1.1, z - 1.1, 0], [x + 1.1, z - 1.1, 1.6], [x - 1.1, z - 1.1, 1.6]], '#b8432a');
    poly([[x + 1.1, z - 1.1, 0], [x + 1.1, z + 1.1, 0], [x + 1.1, z + 1.1, 1.6], [x + 1.1, z - 1.1, 1.6]], '#a83a25');
    // roof
    poly([[x - 1.3, z - 1.3, 1.6], [x + 1.3, z - 1.3, 1.6], [x, z, 2.6]], '#f4f0e4', '#d8c9a3', Math.max(1, dpr));
    // awning
    poly([[x - 1.1, z + 0.2, 1.0], [x + 1.1, z + 0.2, 1.0], [x + 1.1, z + 1.1, 0.7], [x - 1.1, z + 1.1, 0.7]], '#2f7a6e');
    // counter
    poly([[x - 0.9, z - 0.2, 0.6], [x + 0.9, z - 0.2, 0.6], [x + 0.9, z + 0.2, 0.6], [x - 0.9, z + 0.2, 0.6]], '#f4f0e4');
  }

  function drawThrill(f, dpr) {
    const x = f.x, z = f.z;
    // platform
    renderCtx.beginPath();
    for (let i = 0; i <= 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      const wx = x + Math.cos(a) * 1.5;
      const wz = z + Math.sin(a) * 1.5;
      const p = project(wx, wz, 0.15);
      if (i === 0) renderCtx.moveTo(p.x, p.y); else renderCtx.lineTo(p.x, p.y);
    }
    renderCtx.closePath();
    renderCtx.fillStyle = '#2f7a6e';
    renderCtx.fill();
    renderCtx.strokeStyle = '#1f5a50';
    renderCtx.lineWidth = Math.max(1, dpr);
    renderCtx.stroke();
    // arms
    renderCtx.strokeStyle = '#17392d';
    renderCtx.lineWidth = Math.max(1.5, 2 * dpr);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      const wx = x + Math.cos(a) * 1.1;
      const wz = z + Math.sin(a) * 1.1;
      const p = project(wx, wz, 0.15);
      const c = project(x, z, 0.15);
      renderCtx.beginPath();
      renderCtx.moveTo(c.x, c.y);
      renderCtx.lineTo(p.x, p.y);
      renderCtx.stroke();
      renderCtx.fillStyle = '#d95938';
      renderCtx.beginPath();
      renderCtx.arc(p.x, p.y, Math.max(2, 2.6 * dpr), 0, Math.PI * 2);
      renderCtx.fill();
    }
    // center
    const c = project(x, z, 0.6);
    renderCtx.fillStyle = '#f4f0e4';
    renderCtx.beginPath();
    renderCtx.arc(c.x, c.y, Math.max(3, 4 * dpr), 0, Math.PI * 2);
    renderCtx.fill();
  }

  function drawRide(view, samples, dpr) {
    if (samples.length < 2) return;
    // trestles
    renderCtx.strokeStyle = 'rgba(92,70,48,0.55)';
    renderCtx.lineWidth = Math.max(1, 1.4 * dpr);
    for (let i = 0; i < samples.length; i += 8) {
      const s = samples[i];
      const top = project(s.x, s.z, s.y);
      const bottom = project(s.x, s.z, 0);
      renderCtx.beginPath();
      renderCtx.moveTo(top.x, top.y);
      renderCtx.lineTo(bottom.x, bottom.y);
      renderCtx.stroke();
      // base plate
      renderCtx.fillStyle = 'rgba(92,70,48,0.6)';
      renderCtx.fillRect(bottom.x - 2 * dpr, bottom.y - 1 * dpr, 4 * dpr, 2 * dpr);
      // crossbar
      if (i + 4 < samples.length) {
        const s2 = samples[i + 4];
        const midTop = project((s.x + s2.x) / 2, (s.z + s2.z) / 2, (s.y + s2.y) / 2);
        const midBottom = project((s.x + s2.x) / 2, (s.z + s2.z) / 2, 0);
        renderCtx.beginPath();
        renderCtx.moveTo(midTop.x - 3 * dpr, midTop.y);
        renderCtx.lineTo(midTop.x + 3 * dpr, midTop.y);
        renderCtx.moveTo(midBottom.x - 3 * dpr, midBottom.y);
        renderCtx.lineTo(midBottom.x + 3 * dpr, midBottom.y);
        renderCtx.stroke();
      }
    }
    // ties
    renderCtx.strokeStyle = 'rgba(120,90,60,0.35)';
    renderCtx.lineWidth = Math.max(1, dpr);
    for (let i = 0; i < samples.length; i += 4) {
      const s = samples[i];
      const p = project(s.x, s.z, s.y);
      renderCtx.beginPath();
      renderCtx.moveTo(p.x - 3 * dpr, p.y);
      renderCtx.lineTo(p.x + 3 * dpr, p.y);
      renderCtx.stroke();
    }
    // track rails
    renderCtx.strokeStyle = '#d95938';
    renderCtx.lineWidth = Math.max(2, 3 * dpr);
    renderCtx.beginPath();
    samples.forEach((s, i) => {
      const p = project(s.x, s.z, s.y);
      if (i === 0) renderCtx.moveTo(p.x, p.y); else renderCtx.lineTo(p.x, p.y);
    });
    renderCtx.stroke();
    renderCtx.strokeStyle = 'rgba(244,240,228,0.7)';
    renderCtx.lineWidth = Math.max(1, 1.2 * dpr);
    renderCtx.beginPath();
    samples.forEach((s, i) => {
      const p = project(s.x, s.z, s.y);
      if (i === 0) renderCtx.moveTo(p.x, p.y); else renderCtx.lineTo(p.x, p.y);
    });
    renderCtx.stroke();
    // selected part
    if (Number.isInteger(view.selected)) {
      const sel = samples.filter((s) => s.partIndex === view.selected);
      if (sel.length) {
        renderCtx.strokeStyle = '#f4f0e4';
        renderCtx.lineWidth = Math.max(3, 4 * dpr);
        renderCtx.beginPath();
        sel.forEach((s, i) => {
          const p = project(s.x, s.z, s.y);
          if (i === 0) renderCtx.moveTo(p.x, p.y); else renderCtx.lineTo(p.x, p.y);
        });
        renderCtx.stroke();
      }
    }
    const ride = view.rideSamples;
    if (Array.isArray(ride) && Number.isInteger(view.progress)) {
      for (let i = 0; i < 3 && ride[view.progress + i]; i++) {
        const t = ride[view.progress + i];
        const p = project(t.x, t.z, t.y);
        const w = Math.max(3, 4 * dpr);
        renderCtx.fillStyle = i === 0 ? '#17392d' : '#a83a25';
        renderCtx.fillRect(p.x - w, p.y - w, w * 2, w * 2);
      }
    }
  }

  const COHORT_COLORS = ['#17392d', '#d95938', '#2f7a6e', '#6f9452'];

  function drawCrowd(crowd, width, height, dpr) {
    const crowdCount = crowd && crowd.count > 0 ? (crowd.count | 0) : 0;
    const stats = {
      simulatedAgents: crowdCount,
      processedAgents: 0,
      projectedAgents: 0,
      renderedAgents: 0,
      occupiedCells: 0,
      paintedCells: 0,
      heroAgents: 0,
    };
    if (!crowd || crowdCount <= 0) return stats;

    // Aggregate into fixed screen-space bins (6px cells): one blended cell per
    // occupied bin instead of per-agent shapes, so draw cost scales with visible
    // coverage, not simulated population. Projection uses the existing isometric
    // transform inline to avoid per-agent objects.
    const cellW = 6;
    const cellH = 6;
    const cols = Math.max(1, Math.ceil(width / cellW));
    const rows = Math.max(1, Math.ceil(height / cellH));
    const cells = cols * rows;
    if (!crowdCellCounts || crowdBufCells !== cells) {
      crowdCellCounts = new Uint16Array(cells);
      crowdCohortCounts = new Uint16Array(cells * 4);
      crowdBufCells = cells;
    } else {
      crowdCellCounts.fill(0);
      crowdCohortCounts.fill(0);
    }

    const cx0 = transform.cx;
    const cy0 = transform.cy;
    const sxScale = ISO_X * transform.scale;
    const syScale = ISO_Y * transform.scale;
    const zScale = transform.scale; // world y (height) uses same metre scale

    for (let i = 0; i < crowdCount; i++) {
      stats.processedAgents++;
      const wx = crowd.x[i];
      const wz = crowd.z[i];
      const sx = cx0 + (wx - wz) * sxScale;
      const sy = cy0 + ((wx + wz) * syScale - 0.05 * zScale);
      // Skip actual offscreen centres; do not bin into the ceil gutter past edges.
      if (sx < 0 || sy < 0 || sx >= width || sy >= height) continue;
      stats.projectedAgents++;
      const cx = (sx / cellW) | 0;
      const cy = (sy / cellH) | 0;
      if (cx < 0 || cy < 0 || cx >= cols || cy >= rows) continue;
      const idx = cy * cols + cx;
      crowdCellCounts[idx]++;
      const c = crowd.cohort[i] & 3;
      crowdCohortCounts[idx * 4 + c]++;
      stats.renderedAgents++; // contributed to a visible bin exactly once
    }

    renderCtx.save();
    for (let cell = 0; cell < cells; cell++) {
      const cnt = crowdCellCounts[cell];
      if (cnt === 0) continue;
      stats.occupiedCells++;
      let best = 0;
      let bestN = crowdCohortCounts[cell * 4];
      for (let c = 1; c < 4; c++) {
        const n = crowdCohortCounts[cell * 4 + c];
        if (n > bestN) { bestN = n; best = c; }
      }
      const col = cell % cols;
      const row = (cell / cols) | 0;
      renderCtx.globalAlpha = cnt >= 8 ? 1 : cnt / 8;
      renderCtx.fillStyle = COHORT_COLORS[best];
      renderCtx.fillRect(col * cellW, row * cellH, cellW, cellH);
      stats.paintedCells++;
    }
    renderCtx.globalAlpha = 1;
    renderCtx.restore();

    // Hero tier: up to 40 non-walking agents as small rects (separate from bins).
    renderCtx.fillStyle = '#17392d';
    let hero = 0;
    const heroW = Math.max(1, 2 * dpr);
    for (let i = 0; i < crowdCount && hero < 40; i++) {
      if ((crowd.state[i] | 0) === 0) continue;
      const wx = crowd.x[i];
      const wz = crowd.z[i];
      const sx = cx0 + (wx - wz) * sxScale;
      const sy = cy0 + ((wx + wz) * syScale - 0.05 * zScale);
      if (sx < 0 || sy < 0 || sx >= width || sy >= height) continue;
      renderCtx.fillRect(sx - heroW * 0.5, sy - heroW * 0.5, heroW, heroW);
      hero++;
    }
    stats.heroAgents = hero;
    return stats;
  }

  function draw(view) {
    lastView = view || {};
    if (!ctx) return;
    const { width, height, dpr, size } = resize();
    renderCtx = ctx;
    lastSize = size;
    const samples = Array.isArray(view?.samples) ? view.samples : [];
    const facilities = Array.isArray(view?.park?.facilities) ? view.park.facilities : [];
    const bounds = fit(samples, facilities, width, height);
    const key = `${size}|${transform.scale.toFixed(3)}|${transform.cx.toFixed(1)}|${transform.cy.toFixed(1)}|${facilities.map((f) => f.type + f.x + f.z).join(',')}|${samples.length}`;
    if (key !== staticKey || !staticCanvas || staticCanvas.width !== width || staticCanvas.height !== height) {
      staticKey = key;
      if (!staticCanvas || staticCanvas.width !== width || staticCanvas.height !== height) {
        staticCanvas = (typeof document !== 'undefined') ? document.createElement('canvas') : canvas;
        staticCanvas.width = width; staticCanvas.height = height;
        staticCtx = staticCanvas.getContext('2d');
      }
      if (staticCtx) {
        staticCtx.clearRect(0, 0, width, height);
        drawStaticTo(staticCtx, bounds, facilities, dpr);
      }
    }

    // Step crowd simulation by default; allow an explicit static frame to skip
    // stepping (e.g. reduced-motion / paused snapshot) while still drawing state.
    let agentsAdvanced = 0;
    let guestStepMs = 0;
    const crowd = view?.crowd || null;
    const stepCrowdSim = view?.stepCrowd !== false;
    if (crowd) {
      if (stepCrowdSim) {
        const now = (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now();
        if (!lastFrameTime) lastFrameTime = now;
        const dtMs = Math.min(50, Math.max(0, now - lastFrameTime));
        lastFrameTime = now;
        const res = stepCrowd(crowd, dtMs / 1000);
        agentsAdvanced = res?.advanced ?? 0;
        guestStepMs = crowd.stepMs || 0;
      } else {
        lastFrameTime = 0;
        agentsAdvanced = 0;
        guestStepMs = 0;
      }
    } else {
      lastFrameTime = 0;
    }

    renderCtx.clearRect(0, 0, width, height);
    if (staticCanvas && staticCtx) renderCtx.drawImage(staticCanvas, 0, 0);
    const crowdStats = drawCrowd(crowd, width, height, dpr);
    drawRide(view || {}, samples, dpr);

    // Report agents actually contributed to visible bins (not the full population).
    const renderedAgents = crowdStats.renderedAgents | 0;
    renderer.renderedAgents = renderedAgents;
    renderer.projectedAgents = crowdStats.projectedAgents | 0;
    renderer.simulatedAgents = crowdStats.simulatedAgents | 0;
    renderer.processedAgents = crowdStats.processedAgents | 0;
    renderer.agentsAdvanced = agentsAdvanced | 0;
    renderer.guestStepMs = guestStepMs;
    renderer.paintedCells = crowdStats.paintedCells | 0;
    renderer.occupiedCells = crowdStats.occupiedCells | 0;
    renderer.heroAgents = crowdStats.heroAgents | 0;
    return {
      renderedAgents,
      projectedAgents: crowdStats.projectedAgents | 0,
      simulatedAgents: crowdStats.simulatedAgents | 0,
      processedAgents: crowdStats.processedAgents | 0,
      agentsAdvanced: agentsAdvanced | 0,
      guestStepMs,
      paintedCells: crowdStats.paintedCells | 0,
      occupiedCells: crowdStats.occupiedCells | 0,
      heroAgents: crowdStats.heroAgents | 0,
    };
  }

  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    const rect = canvas.getBoundingClientRect();
    const size = `${Math.round(rect.width)}x${Math.round(rect.height)}`;
    if (lastView && size !== lastSize) draw(lastView);
  }) : null;
  ro?.observe(canvas);

  const renderer = {
    renderedAgents: 0,
    projectedAgents: 0,
    simulatedAgents: 0,
    processedAgents: 0,
    agentsAdvanced: 0,
    guestStepMs: 0,
    paintedCells: 0,
    occupiedCells: 0,
    heroAgents: 0,
    draw,
    zoom(delta) { zoomLevel = Math.max(0.45, Math.min(3.5, zoomLevel * (delta > 0 ? 1.2 : 1 / 1.2))); },
    reset() { zoomLevel = 1; },
    pick(clientX, clientY) {
      const rect = canvas.getBoundingClientRect();
      const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
      const sx = (clientX - rect.left) * dpr;
      const sy = (clientY - rect.top) * dpr;
      const dx = (sx - transform.cx) / (ISO_X * transform.scale);
      const dz = (sy - transform.cy) / (ISO_Y * transform.scale);
      return { x: (dx + dz) / 2, z: (dz - dx) / 2 };
    },
    destroy() { ro?.disconnect(); lastView = null; },
  };
  return renderer;
}
