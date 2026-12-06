import test from 'node:test';
import assert from 'node:assert/strict';
import { createRenderer } from '../src/render.js';
import { buildTrack, STARTER_TRACK } from '../src/track.js';
import { createPark } from '../src/park.js';

function makeCanvas() {
  const ctx = {
    save() {}, restore() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
    closePath() {}, fill() {}, stroke() {}, clip() {}, ellipse() {}, arc() {},
    fillRect() {}, drawImage() {}, rect() {},
    globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1,
  };
  const canvas = {
    width: 0, height: 0,
    getBoundingClientRect() { return { width: 800, height: 600, top: 0, left: 0 }; },
    getContext() { return ctx; },
  };
  ctx.canvas = canvas;
  return { canvas, ctx };
}

test('corridor track keeps scenery bases and pond inside ground extents', () => {
  const { canvas } = makeCanvas();
  const renderer = createRenderer(canvas);
  const samples = [];
  for (let i = 0; i <= 20; i++) samples.push({ x: i * 5, z: i % 3, y: 0 });
  const result = renderer.draw({ samples, park: { facilities: [] } });
  assert.ok(result && result.bounds, 'draw returns bounds');
  const { minX, maxX, minZ, maxZ } = result.bounds;
  const scenery = result.scenery || renderer.scenery;
  assert.ok(scenery, 'scenery is available');
  for (const tree of scenery.trees) {
    assert.ok(tree.x >= minX - 1e-9 && tree.x <= maxX + 1e-9,
      `tree base x ${tree.x} outside [${minX}, ${maxX}]`);
    assert.ok(tree.z >= minZ - 1e-9 && tree.z <= maxZ + 1e-9,
      `tree base z ${tree.z} outside [${minZ}, ${maxZ}]`);
  }
  const pond = scenery.pond;
  assert.ok(pond.cx - pond.rx >= minX - 1e-9, 'pond left edge outside ground');
  assert.ok(pond.cx + pond.rx <= maxX + 1e-9, 'pond right edge outside ground');
  assert.ok(pond.cz - pond.rz >= minZ - 1e-9, 'pond near edge outside ground');
  assert.ok(pond.cz + pond.rz <= maxZ + 1e-9, 'pond far edge outside ground');
  renderer.destroy();
});

// Shoreline contract: the pond's sandy bank is the outermost drawn edge, built
// from the same wobble the renderer uses. The whole bank (and therefore the
// water inside it) must keep a clear gap from track samples and facility
// footprints, and stay on the grass slab.
const SHORE_STEPS = 72;
function shorePoint(pond, a, extraR = 0, extraZ = 0) {
  const wob = 1
    + Math.sin(a * 2.2) * 0.08
    + Math.sin(a * 5.1 + 0.7) * 0.035
    + Math.cos(a * 3.4 + 1.1) * 0.04;
  return {
    x: pond.cx + Math.cos(a) * (pond.rx + extraR) * wob,
    z: pond.cz + Math.sin(a) * (pond.rz + extraR * 0.55) * wob + extraZ,
  };
}

function sandPolygon(pond) {
  const pts = [];
  for (let i = 0; i < SHORE_STEPS; i++) {
    pts.push(shorePoint(pond, (i / SHORE_STEPS) * Math.PI * 2, 1.1, 0.15));
  }
  return pts;
}

function pointInPoly(x, z, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if ((a.z > z) !== (b.z > z)
      && x < (b.x - a.x) * (z - a.z) / (b.z - a.z) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

function distToSeg(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((px - ax) * dx + (pz - az) * dz) / len2));
  const qx = ax + t * dx;
  const qz = az + t * dz;
  return Math.hypot(px - qx, pz - qz);
}

// Distance from a point to the pond's sandy shoreline; 0 when inside the bank.
function distanceToPond(px, pz, pond, poly) {
  if (pointInPoly(px, pz, poly)) return 0;
  let min = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    min = Math.min(min, distToSeg(px, pz, a.x, a.z, b.x, b.z));
  }
  return min;
}

const TRACK_SHORE_GAP = 1.5;
const FACILITY_SHORE_GAP = { path: 1.5, snack: 2.0, thrill: 2.2 };

function assertPondClearsPark(result, samples, facilities) {
  const { bounds, scenery } = result;
  assert.ok(scenery && scenery.pond, 'pond should be placed for this route');
  const pond = scenery.pond;
  const { minX, maxX, minZ, maxZ } = bounds;
  assert.ok(pond.cx - pond.rx >= minX - 1e-9, 'pond left edge outside ground');
  assert.ok(pond.cx + pond.rx <= maxX + 1e-9, 'pond right edge outside ground');
  assert.ok(pond.cz - pond.rz >= minZ - 1e-9, 'pond near edge outside ground');
  assert.ok(pond.cz + pond.rz <= maxZ + 1e-9, 'pond far edge outside ground');

  const poly = sandPolygon(pond);
  // Sand padding must still sit on the grass slab (which extends 2m past bounds).
  for (const p of poly) {
    assert.ok(p.x >= minX - 2 - 1e-9 && p.x <= maxX + 2 + 1e-9,
      `pond bank x ${p.x.toFixed(1)} off grass slab`);
    assert.ok(p.z >= minZ - 2 - 1e-9 && p.z <= maxZ + 2 + 1e-9,
      `pond bank z ${p.z.toFixed(1)} off grass slab`);
  }

  for (const s of samples) {
    const d = distanceToPond(s.x, s.z, pond, poly);
    assert.ok(d >= TRACK_SHORE_GAP,
      `track sample (${s.x.toFixed(1)}, ${s.z.toFixed(1)}) is ${d.toFixed(2)}m from pond shore, need ${TRACK_SHORE_GAP}`);
  }
  for (const f of facilities) {
    const gap = FACILITY_SHORE_GAP[f.type] ?? 1.5;
    const d = distanceToPond(f.x, f.z, pond, poly);
    assert.ok(d >= gap,
      `${f.type} at (${f.x}, ${f.z}) is ${d.toFixed(2)}m from pond shore, need ${gap}`);
  }
}

function drawParkRoute(trackIds, facilities) {
  const { canvas } = makeCanvas();
  const renderer = createRenderer(canvas);
  const samples = buildTrack(trackIds);
  const result = renderer.draw({ samples, park: { facilities } });
  return { renderer, result, samples, facilities };
}

test('pond shoreline clears track and facilities on the broad starter route', () => {
  const facilities = createPark().facilities;
  const { renderer, result, samples } = drawParkRoute(STARTER_TRACK, facilities);
  assertPondClearsPark(result, samples, facilities);
  renderer.destroy();
});

test('pond shoreline clears track on a short launch route', () => {
  const facilities = createPark().facilities;
  const { renderer, result, samples } = drawParkRoute(
    ['station', 'launch', 'hill', 'brake', 'station'], facilities);
  assertPondClearsPark(result, samples, facilities);
  renderer.destroy();
});

function routeAlongOneSide(sampleCount) {
  return Array.from({ length: sampleCount }, (_, i) => ({
    x: i * 0.5,
    y: 0,
    z: i === sampleCount - 1 ? 20 : -20,
  }));
}

test('rebuilding a route with the same size and bounds moves an obstructed pond', () => {
  const { canvas } = makeCanvas();
  const renderer = createRenderer(canvas);
  const samples = routeAlongOneSide(201);
  const before = renderer.draw({ samples });
  const pond = before.scenery.pond;
  const edited = samples.slice();
  const index = Math.round(pond.cx / 0.5);
  edited[index] = { ...edited[index], z: pond.cz };
  const after = renderer.draw({ samples: edited });
  assert.deepEqual(after.bounds, before.bounds);
  assertPondClearsPark(after, edited, []);
  renderer.destroy();
});

test('a narrow bank intrusion between coarse obstacle samples moves the pond', () => {
  const samples = routeAlongOneSide(513);
  const original = createRenderer(makeCanvas().canvas);
  const before = original.draw({ samples });
  const pond = before.scenery.pond;
  const oddIndex = 2 * Math.round((pond.cx / 0.5 - 1) / 2) + 1;
  samples[oddIndex] = { ...samples[oddIndex], z: pond.cz };
  original.destroy();
  const renderer = createRenderer(makeCanvas().canvas);
  const after = renderer.draw({ samples });
  assertPondClearsPark(after, samples, []);
  renderer.destroy();
});

test('draw calls clipping for ground washes without cropping tree tops', () => {
  const { canvas, ctx } = makeCanvas();
  const calls = [];
  const origClip = ctx.clip.bind(ctx);
  ctx.clip = () => { calls.push('clip'); origClip(); };
  const renderer = createRenderer(canvas);
  const samples = [];
  for (let i = 0; i <= 20; i++) samples.push({ x: i * 5, z: i % 3, y: 0 });
  renderer.draw({ samples, park: { facilities: [] } });
  assert.ok(calls.length >= 1, 'ground washes should be clipped to grass');
  renderer.destroy();
});

test('1-agent crowd remains visible after ride draw with existing draw truth', () => {
  const { canvas, ctx } = makeCanvas();
  const ops = [];
  ctx.fillRect = (...args) => {
    ops.push({ kind: 'fillRect', fillStyle: ctx.fillStyle, globalAlpha: ctx.globalAlpha, args: [...args] });
  };
  const renderer = createRenderer(canvas);
  const samples = [{ x: 0, z: 0, y: 0 }, { x: 10, z: 0, y: 0 }, { x: 10, z: 10, y: 0 }];
  const crowd = {
    count: 1,
    x: new Float32Array([0]),
    z: new Float32Array([0]),
    cohort: new Uint8Array([1]),
    state: new Uint8Array([0]),
  };
  const result = renderer.draw({
    samples,
    park: { facilities: [] },
    crowd,
    stepCrowd: false,
    rideSamples: samples,
    progress: 1,
  });

  // Existing draw truth: density pass counts the single visible agent once.
  assert.equal(result.simulatedAgents, 1);
  assert.equal(result.processedAgents, 1);
  assert.equal(result.projectedAgents, 1);
  assert.equal(result.renderedAgents, 1);
  assert.equal(result.occupiedCells, 1);
  assert.equal(result.paintedCells, 1);
  assert.equal(result.heroAgents, 0);

  // Presence mark is drawn after the ride (cars draw last in drawRide).
  const carIndex = ops.findIndex((op) => op.kind === 'fillRect' && op.args[2] === 8 && op.args[3] === 8);
  assert.ok(carIndex >= 0, 'ride car should be drawn');
  const haloIndex = ops.findIndex((op, i) =>
    i > carIndex && op.kind === 'fillRect'
    && op.fillStyle === '#f4f0e4' && op.args[2] === 4 && op.args[3] === 4);
  assert.ok(haloIndex >= 0, 'paper halo mark should be drawn after ride');
  const coreIndex = ops.findIndex((op, i) =>
    i > haloIndex && op.kind === 'fillRect'
    && op.fillStyle === '#d95938' && op.args[2] === 2 && op.args[3] === 2);
  assert.ok(coreIndex >= 0, 'opaque cohort core mark should be drawn after halo');
  assert.equal(ops[haloIndex].globalAlpha, 1);
  assert.equal(ops[coreIndex].globalAlpha, 1);

  renderer.destroy();
});
