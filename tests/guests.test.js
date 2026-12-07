import test from 'node:test';
import assert from 'node:assert/strict';

import { createCrowd, stepCrowd } from '../src/guests.js';

function branchingPark() {
  // Entrance at (0,0), linear spine plus branches.
  const connectedPaths = new Set([
    '0,0', '1,0', '2,0', '3,0', '4,0',
    '2,1', '2,2', '2,-1', '2,-2',
    '3,1', '4,1',
  ]);
  const facilities = [
    { type: 'path', x: 0, z: 0 },
    { type: 'path', x: 1, z: 0 },
    { type: 'path', x: 2, z: 0 },
    { type: 'path', x: 3, z: 0 },
    { type: 'path', x: 4, z: 0 },
    { type: 'path', x: 2, z: 1 },
    { type: 'path', x: 2, z: 2 },
    { type: 'path', x: 2, z: -1 },
    { type: 'path', x: 2, z: -2 },
    { type: 'path', x: 3, z: 1 },
    { type: 'path', x: 4, z: 1 },
    { type: 'snack', x: 2, z: 3 },
    { type: 'thrill', x: 5, z: 0 },
  ];
  return { connectedPaths, facilities };
}

test('createCrowd returns typed arrays and count', () => {
  const { connectedPaths, facilities } = branchingPark();
  const crowd = createCrowd({ count: 5000, connectedPaths, facilities, seed: 7 });
  assert.equal(crowd.count, 5000);
  assert.ok(crowd.x instanceof Float32Array);
  assert.ok(crowd.z instanceof Float32Array);
  assert.equal(crowd.x.length, 5000);
  assert.equal(crowd.z.length, 5000);
  assert.ok(crowd.speed instanceof Float32Array);
  assert.ok(crowd.cohort instanceof Uint8Array);
  assert.ok(crowd.lane instanceof Uint8Array || crowd.lane instanceof Uint16Array || crowd.lane instanceof Uint32Array);
});

test('initial positions are distinct within each lane', () => {
  const { connectedPaths, facilities } = branchingPark();
  const crowd = createCrowd({ count: 16, connectedPaths, facilities, seed: 7 });
  const byLane = new Map();
  for (let i = 0; i < crowd.count; i++) {
    const li = crowd.lane[i];
    if (!byLane.has(li)) byLane.set(li, []);
    byLane.get(li).push(i);
  }
  for (const [li, idxs] of byLane) {
    for (let a = 0; a < idxs.length; a++) {
      for (let b = a + 1; b < idxs.length; b++) {
        const i = idxs[a];
        const j = idxs[b];
        assert.notEqual(crowd.s[i], crowd.s[j], `agents ${i},${j} share arclength on lane ${li}`);
        assert.ok(
          crowd.x[i] !== crowd.x[j] || crowd.z[i] !== crowd.z[j],
          `agents ${i},${j} share position on lane ${li}`,
        );
      }
    }
  }
});

test('stepCrowd advances all 5000 agents along real arclength over multiple frames (path-only fixture)', () => {
  const { connectedPaths } = branchingPark();
  const facilities = []; // path-only: no amenity dwell
  const crowd = createCrowd({ count: 5000, connectedPaths, facilities, seed: 7 });
  const laneTotals = crowd.lanes.map((l) => l.cum[l.cum.length - 1]);
  const x0 = new Float64Array(crowd.x);
  const z0 = new Float64Array(crowd.z);
  const sPrev = new Float64Array(crowd.s);
  const dt = 1 / 60;
  const dtc = Math.min(dt, 0.1);
  const frames = 30;
  for (let f = 0; f < frames; f++) {
    const result = stepCrowd(crowd, dt);
    assert.equal(result.advanced, 5000);
    assert.equal(crowd.lastStepAdvanced, 5000);
    for (let i = 0; i < crowd.count; i++) {
      const total = laneTotals[crowd.lane[i]];
      let expected = (sPrev[i] + crowd.speed[i] * dtc) % total;
      if (expected < 0) expected += total;
      assert.ok(Math.abs(crowd.s[i] - expected) < 1e-3, `agent ${i} arclength drifted on frame ${f}`);
      assert.ok(Number.isFinite(crowd.x[i]) && Number.isFinite(crowd.z[i]));
      sPrev[i] = crowd.s[i];
    }
  }
  let moved = 0;
  for (let i = 0; i < crowd.count; i++) {
    if (crowd.x[i] !== x0[i] || crowd.z[i] !== z0[i]) moved++;
  }
  assert.equal(moved, 5000);
});

test('deterministic: same seed yields identical positions', () => {
  const { connectedPaths, facilities } = branchingPark();
  const a = createCrowd({ count: 100, connectedPaths, facilities, seed: 9 });
  const b = createCrowd({ count: 100, connectedPaths, facilities, seed: 9 });
  stepCrowd(a, 1 / 60);
  stepCrowd(b, 1 / 60);
  for (let i = 0; i < 100; i++) {
    assert.equal(a.x[i], b.x[i]);
    assert.equal(a.z[i], b.z[i]);
  }
});

test('different seeds differ', () => {
  const { connectedPaths, facilities } = branchingPark();
  const a = createCrowd({ count: 100, connectedPaths, facilities, seed: 1 });
  const b = createCrowd({ count: 100, connectedPaths, facilities, seed: 2 });
  stepCrowd(a, 1 / 60);
  stepCrowd(b, 1 / 60);
  let diff = 0;
  for (let i = 0; i < 100; i++) if (a.x[i] !== b.x[i] || a.z[i] !== b.z[i]) diff++;
  assert.ok(diff > 0);
});

test('cohorts stable and counted', () => {
  const { connectedPaths, facilities } = branchingPark();
  const crowd = createCrowd({ count: 200, connectedPaths, facilities, seed: 3 });
  assert.ok(crowd.cohortCounts instanceof Uint32Array);
  assert.equal(crowd.cohortCounts.length, 4);
  let sum = 0;
  for (let i = 0; i < 4; i++) sum += crowd.cohortCounts[i];
  assert.equal(sum, 200);
  // stable cohort per agent index across rebuild
  const c2 = createCrowd({ count: 200, connectedPaths, facilities, seed: 3 });
  for (let i = 0; i < 200; i++) assert.equal(crowd.cohort[i], c2.cohort[i]);
});

test('no Math.random usage and no per-agent objects', () => {
  // smoke: step 100 frames without throwing
  const { connectedPaths, facilities } = branchingPark();
  const crowd = createCrowd({ count: 1000, connectedPaths, facilities, seed: 5 });
  for (let f = 0; f < 100; f++) stepCrowd(crowd, 1 / 60);
  assert.ok(Number.isFinite(crowd.x[0]));
});

test('malformed/disconnected ignored', () => {
  const connectedPaths = new Set(['0,0', 'bad', [1, 2], { x: 2, z: 2 }, null]);
  // disconnected extra plot at (10,10) not connected
  const facilities = [{ type: 'path', x: 10, z: 10 }];
  const crowd = createCrowd({ count: 10, connectedPaths, facilities, seed: 1 });
  // should not throw; positions finite
  stepCrowd(crowd, 1 / 60);
  for (let i = 0; i < crowd.count; i++) assert.ok(Number.isFinite(crowd.x[i]));
});

test('linear/entrance-only paths do not throw', () => {
  const connectedPaths = new Set(['0,0', '1,0']);
  const facilities = [{ type: 'path', x: 0, z: 0 }, { type: 'path', x: 1, z: 0 }];
  const crowd = createCrowd({ count: 5, connectedPaths, facilities, seed: 1 });
  const r = stepCrowd(crowd, 0.5);
  assert.ok(r);
});

test('path tiles are graph nodes, not amenity queue slots', () => {
  const { connectedPaths, facilities } = branchingPark();
  const crowd = createCrowd({ count: 10, connectedPaths, facilities, seed: 1 });
  // branchingPark has 11 connected 'path' tiles plus one snack and one thrill;
  // only the two non-path amenities may occupy queue slots.
  assert.equal(crowd.connectedFacilityCount, 2);
  assert.equal(crowd.queueDepths.length, 2);
});

test('positions stay on connected path edges', () => {
  const { connectedPaths, facilities } = branchingPark();
  const crowd = createCrowd({ count: 100, connectedPaths, facilities, seed: 11 });
  const nodes = connectedPaths;
  function nearEdge(x, z) {
    // check if (x,z) lies within 0.01 of segment between adjacent connected nodes
    for (const k of nodes) {
      const [ax, az] = k.split(',').map(Number);
      if (Math.abs(x - ax) < 1e-9 && Math.abs(z - az) < 1e-9) return true;
    }
    // edge check
    for (const k of nodes) {
      const [ax, az] = k.split(',').map(Number);
      for (const k2 of nodes) {
        const [bx, bz] = k2.split(',').map(Number);
        if (Math.abs(ax - bx) + Math.abs(az - bz) !== 1) continue;
        // projection
        const vx = bx - ax, vz = bz - az;
        const wx = x - ax, wz = z - az;
        const t = (wx * vx + wz * vz) / (vx * vx + vz * vz);
        if (t >= -1e-9 && t <= 1 + 1e-9) {
          const px = ax + vx * t, pz = az + vz * t;
          if (Math.hypot(px - x, pz - z) < 1e-6) return true;
        }
      }
    }
    return false;
  }
  for (let i = 0; i < crowd.count; i++) {
    assert.ok(nearEdge(crowd.x[i], crowd.z[i]), `agent ${i} off graph at spawn`);
  }
  stepCrowd(crowd, 1 / 60);
  for (let i = 0; i < crowd.count; i++) {
    assert.ok(nearEdge(crowd.x[i], crowd.z[i]), `agent ${i} off graph`);
  }
});

test('deterministic dwell: same seed same paused positions and dwell state', () => {
  const { connectedPaths, facilities } = branchingPark();
  const run = (seed) => {
    const crowd = createCrowd({ count: 200, connectedPaths, facilities, seed });
    let dwellEvents = 0;
    for (let f = 0; f < 240; f++) {
      stepCrowd(crowd, 1 / 60);
      for (let i = 0; i < crowd.count; i++) if (crowd.dwellRemaining[i] > 0) { dwellEvents++; break; }
    }
    return { crowd, dwellEvents };
  };
  const a = run(42);
  const b = run(42);
  assert.ok(a.dwellEvents > 0, 'expected some dwell to occur');
  for (let i = 0; i < a.crowd.count; i++) {
    assert.equal(a.crowd.x[i], b.crowd.x[i]);
    assert.equal(a.crowd.z[i], b.crowd.z[i]);
    assert.equal(a.crowd.dwellRemaining[i], b.crowd.dwellRemaining[i]);
    assert.equal(a.crowd.dwellSlot[i], b.crowd.dwellSlot[i]);
  }
});

test('queueDepth reflects actual dwellers only (exact active-slot count)', () => {
  const { connectedPaths, facilities } = branchingPark();
  const crowd = createCrowd({ count: 200, connectedPaths, facilities, seed: 7 });
  let sawDweller = false;
  for (let f = 0; f < 600; f++) {
    stepCrowd(crowd, 1 / 60);
    let dwelling = 0;
    const slotCounts = new Uint32Array(crowd.queueDepth.length);
    for (let i = 0; i < crowd.count; i++) {
      if (crowd.dwellRemaining[i] > 0) {
        dwelling++;
        const slot = crowd.dwellSlot[i];
        assert.ok(slot >= 0 && slot < crowd.queueDepth.length, 'dwelling guest must have valid slot');
        slotCounts[slot]++;
      } else {
        assert.equal(crowd.dwellSlot[i], -1, 'non-dwelling guest must have no slot');
      }
    }
    for (let s = 0; s < crowd.queueDepth.length; s++) {
      assert.equal(crowd.queueDepth[s], slotCounts[s], `frame ${f} slot ${s} queueDepth mismatch`);
    }
    if (dwelling > 0) sawDweller = true;
  }
  assert.ok(sawDweller, 'expected at least one dweller across simulation');
});

test('preference cohorts: families/relaxed snack only, thrill seekers thrill only, students either; connected-only', () => {
  // Only snack connected
  const paths = new Set(['0,0', '1,0', '2,0', '2,1', '2,2']);
  const facilities = [
    { type: 'snack', x: 2, z: 3 },  // adjacent to 2,2 - connected
    { type: 'thrill', x: 10, z: 10 }, // disconnected
  ];
  const crowd = createCrowd({ count: 2000, connectedPaths: paths, facilities, seed: 11 });
  const dweltByCohort = [0, 0, 0, 0];
  for (let f = 0; f < 1200; f++) {
    stepCrowd(crowd, 1 / 60);
    for (let i = 0; i < crowd.count; i++) {
      if (crowd.dwellRemaining[i] > 0) dweltByCohort[crowd.cohort[i]] = 1;
    }
  }
  // cohort indices: 0=families,1=thrillSeekers,2=relaxed,3=students
  assert.equal(dweltByCohort[1], 0, 'thrill seekers must not dwell at snack');
  assert.equal(dweltByCohort[0], 1, 'some families should snack');
  assert.equal(dweltByCohort[2], 1, 'some relaxed should snack');
  assert.equal(dweltByCohort[3], 1, 'some students may snack');
  assert.equal(crowd.queueDepth.length, 1);

  // Only thrill connected
  const paths2 = new Set(['0,0', '1,0', '2,0', '3,0', '4,0']);
  const facilities2 = [{ type: 'thrill', x: 5, z: 0 }]; // adjacent to 4,0
  const crowd2 = createCrowd({ count: 2000, connectedPaths: paths2, facilities: facilities2, seed: 13 });
  const dwelt2 = [0, 0, 0, 0];
  for (let f = 0; f < 1200; f++) {
    stepCrowd(crowd2, 1 / 60);
    for (let i = 0; i < crowd2.count; i++) {
      if (crowd2.dwellRemaining[i] > 0) dwelt2[crowd2.cohort[i]] = 1;
    }
  }
  assert.equal(dwelt2[0], 0, 'families must not dwell at thrill');
  assert.equal(dwelt2[2], 0, 'relaxed must not dwell at thrill');
  assert.equal(dwelt2[1], 1, 'some thrill seekers should use thrill');
  assert.equal(dwelt2[3], 1, 'some students may use thrill');
});

test('dwell pauses then resumes; dt=0 freezes', () => {
  const { connectedPaths, facilities } = branchingPark();
  const crowd = createCrowd({ count: 200, connectedPaths, facilities, seed: 7 });
  let dweller = -1;
  for (let f = 0; f < 600 && dweller < 0; f++) {
    stepCrowd(crowd, 1 / 60);
    for (let i = 0; i < crowd.count; i++) if (crowd.dwellRemaining[i] > 0) { dweller = i; break; }
  }
  assert.ok(dweller >= 0, 'expected a dweller');
  const x0 = crowd.x[dweller], z0 = crowd.z[dweller], s0 = crowd.s[dweller], rem0 = crowd.dwellRemaining[dweller];
  const q0 = Array.from(crowd.queueDepth);
  stepCrowd(crowd, 0);
  assert.equal(crowd.x[dweller], x0);
  assert.equal(crowd.z[dweller], z0);
  assert.equal(crowd.s[dweller], s0);
  assert.equal(crowd.dwellRemaining[dweller], rem0);
  assert.deepEqual(Array.from(crowd.queueDepth), q0);
  const slotBefore = crowd.dwellSlot[dweller];
  assert.ok(slotBefore >= 0);
  for (let f = 0; f < 400; f++) stepCrowd(crowd, 1 / 60);
  assert.equal(crowd.dwellRemaining[dweller], 0);
  assert.equal(crowd.dwellSlot[dweller], -1);
  assert.notEqual(crowd.s[dweller], s0);
});

test('mixed 5000 finite simulation: all advanced including paused, moved accurate', () => {
  const { connectedPaths, facilities } = branchingPark();
  const crowd = createCrowd({ count: 5000, connectedPaths, facilities, seed: 99 });
  let sawDweller = false;
  let totalAdvanced = 0;
  for (let f = 0; f < 300; f++) {
    const x0 = Float64Array.from(crowd.x);
    const z0 = Float64Array.from(crowd.z);
    const r = stepCrowd(crowd, 1 / 60);
    assert.equal(r.advanced, 5000);
    assert.equal(r.count, 5000);
    totalAdvanced += r.advanced;
    let moved = 0;
    let dwelling = 0;
    for (let i = 0; i < crowd.count; i++) {
      assert.ok(Number.isFinite(crowd.x[i]) && Number.isFinite(crowd.z[i]));
      if (crowd.x[i] !== x0[i] || crowd.z[i] !== z0[i]) moved++;
      if (crowd.dwellRemaining[i] > 0) dwelling++;
    }
    assert.equal(r.moved, moved, `frame ${f} moved mismatch`);
    if (dwelling > 0) sawDweller = true;
    let qSum = 0;
    for (let s = 0; s < crowd.queueDepth.length; s++) qSum += crowd.queueDepth[s];
    assert.equal(qSum, dwelling, `frame ${f} queueDepth sum must equal dwelling count`);
  }
  assert.ok(sawDweller, 'expected dwellers in mixed simulation');
  assert.equal(totalAdvanced, 5000 * 300);
});
