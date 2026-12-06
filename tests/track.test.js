import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PARTS,
  STARTER_TRACK,
  MAX_PARTS,
  validateTrack,
  buildTrack,
} from '../src/track.js';

const PART_IDS = ['station', 'lift', 'drop', 'hill', 'curve', 'loop', 'launch', 'brake', 'straight'];

function mulberry32(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), t | 1);
    r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, items) {
  return items[Math.floor(rng() * items.length)];
}

function assertFiniteNumber(value, name) {
  assert.equal(typeof value, 'number', `${name} should be a number`);
  assert.ok(Number.isFinite(value), `${name} should be finite, got ${value}`);
}

function assertSampleShape(sample, index, trackIds) {
  assert.ok(sample && typeof sample === 'object', `sample ${index} should be an object`);
  for (const key of ['s', 'x', 'y', 'z', 'pitch', 'heading', 'bank', 'kVertical', 'kHorizontal']) {
    assertFiniteNumber(sample[key], `sample[${index}].${key}`);
  }
  assert.equal(typeof sample.part, 'string', `sample[${index}].part should be a string`);
  assert.ok(Object.hasOwn(PARTS, sample.part), `sample[${index}].part should be a known part id`);
  assert.equal(typeof sample.partIndex, 'number', `sample[${index}].partIndex should be a number`);
  assert.ok(Number.isInteger(sample.partIndex), `sample[${index}].partIndex should be an integer`);
  assert.ok(sample.partIndex >= 0 && sample.partIndex < trackIds.length,
    `sample[${index}].partIndex in range`);
  assert.equal(sample.part, trackIds[sample.partIndex],
    `sample[${index}].part should match track id at partIndex`);
}

function assertTrackSamples(samples, trackIds, context) {
  assert.ok(Array.isArray(samples), `${context}: buildTrack should return an array`);
  assert.ok(samples.length >= 2, `${context}: track should have at least start and end samples`);
  assert.equal(samples[0].s, 0, `${context}: first sample should start at s=0`);

  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i];
    assertSampleShape(sample, i, trackIds);
    assert.ok(sample.y >= -0.01, `${context}: sample ${i} height should not go meaningfully below ground`);
    if (i > 0) {
      assert.ok(sample.s > samples[i - 1].s, `${context}: s should increase at sample ${i}`);
      assert.ok(sample.partIndex >= samples[i - 1].partIndex,
        `${context}: partIndex should not go backwards at sample ${i}`);
    }
  }

  // The built geometry should cover the requested parts.
  const seen = new Set(samples.map((sample) => sample.partIndex));
  for (let i = 0; i < trackIds.length; i++) {
    assert.ok(seen.has(i), `${context}: partIndex ${i} (${trackIds[i]}) should appear in samples`);
  }

  // Endpoint ownership: the interval ending at a sample belongs to that sample's part.
  // This means when partIndex changes, the new index is the active part at that endpoint.
  for (let i = 1; i < samples.length; i++) {
    assert.ok(samples[i].partIndex === samples[i - 1].partIndex || samples[i].partIndex === samples[i - 1].partIndex + 1,
      `${context}: partIndex should advance by 0 or 1 at sample ${i}`);
  }
}

test('PARTS exposes the required part catalogue', () => {
  assert.ok(PARTS && typeof PARTS === 'object', 'PARTS should be an object');
  assert.deepEqual(Object.keys(PARTS).sort(), [...PART_IDS].sort(), 'PARTS keys should match contract');

  for (const id of PART_IDS) {
    const part = PARTS[id];
    assert.ok(part && typeof part === 'object', `${id} should be an object`);
    assert.equal(typeof part.label, 'string', `${id}.label should be a string`);
    assert.ok(part.label.trim().length > 0, `${id}.label should not be empty`);
    assert.equal(typeof part.cost, 'number', `${id}.cost should be a number`);
    assert.ok(Number.isFinite(part.cost) && part.cost >= 0, `${id}.cost should be finite and non-negative`);
    assert.equal(typeof part.description, 'string', `${id}.description should be a string`);
    assert.ok(part.description.trim().length > 0, `${id}.description should not be empty`);
  }
});

test('STARTER_TRACK and MAX_PARTS match the contract', () => {
  assert.equal(MAX_PARTS, 64);
  assert.ok(Array.isArray(STARTER_TRACK), 'STARTER_TRACK should be an array');
  assert.ok(STARTER_TRACK.length >= 2, 'STARTER_TRACK should contain a route');
  assert.ok(STARTER_TRACK.length <= MAX_PARTS, 'STARTER_TRACK should fit MAX_PARTS');
  assert.equal(STARTER_TRACK[0], 'station', 'STARTER_TRACK should begin with station');
  for (const id of STARTER_TRACK) {
    assert.ok(Object.hasOwn(PARTS, id), `STARTER_TRACK id ${id} should exist in PARTS`);
  }
  const last = STARTER_TRACK[STARTER_TRACK.length - 1];
  assert.ok(last === 'station' || last === 'brake',
    'Default playable line should end with brakes or a station');
  for (let i = 1; i < STARTER_TRACK.length - 1; i++) {
    assert.notEqual(STARTER_TRACK[i], 'station', 'station may only appear first or last');
  }

  // Default playable line has a lift, drop, hills, some banked turns, and final brakes or a station.
  const kinds = new Set(STARTER_TRACK);
  for (const required of ['lift', 'drop', 'hill', 'curve']) {
    assert.ok(kinds.has(required), `STARTER_TRACK should include a ${required}`);
  }
});

test('validateTrack enforces structural track rules', () => {
  assert.equal(typeof validateTrack(STARTER_TRACK), 'boolean');
  assert.equal(validateTrack(STARTER_TRACK), true, 'STARTER_TRACK should be valid');

  assert.equal(validateTrack([]), false, 'empty track is invalid');
  assert.equal(validateTrack(['lift', 'drop']), false, 'track must begin with station');
  assert.equal(validateTrack(['station', 'drop', 'station', 'curve']), false, 'station only first or last');
  assert.equal(validateTrack(['station', 'unknown']), false, 'unknown part ids are invalid');
  assert.equal(validateTrack('station'), false, 'non-array is invalid');
  assert.equal(validateTrack(null), false, 'null is invalid');

  // Evolving drafts with at least the initial station are accepted by the editor.
  // validateTrack may accept these drafts; if it does, buildTrack must also handle them.
  const evolvingDraft = ['station', 'lift', 'drop'];
  const evolvingValid = validateTrack(evolvingDraft);
  assert.equal(typeof evolvingValid, 'boolean');
  if (evolvingValid) {
    const samples = buildTrack(evolvingDraft);
    assertTrackSamples(samples, evolvingDraft, 'evolving draft');
  }

  // A single station is the minimal evolving draft.
  const minimalDraft = ['station'];
  const minimalValid = validateTrack(minimalDraft);
  assert.equal(typeof minimalValid, 'boolean');
  if (minimalValid) {
    const samples = buildTrack(minimalDraft);
    assertTrackSamples(samples, minimalDraft, 'minimal station draft');
  }

  // Closed route ending with station is valid.
  assert.equal(validateTrack(['station', 'lift', 'drop', 'brake', 'station']), true);

  // Too many parts.
  const tooLong = ['station', ...Array(MAX_PARTS).fill('straight')];
  assert.equal(validateTrack(tooLong), false, `tracks longer than ${MAX_PARTS} should be invalid`);
});

test('buildTrack builds STARTER_TRACK with finite, grounded geometry', () => {
  const samples = buildTrack(STARTER_TRACK);
  assertTrackSamples(samples, STARTER_TRACK, 'STARTER_TRACK');

  // Reasonable scale: a real coaster is longer than a few metres and shorter than a continent.
  const totalLength = samples[samples.length - 1].s;
  assert.ok(totalLength > 20, `starter track should have real length, got ${totalLength}m`);
  assert.ok(totalLength < 5000, `starter track length should be plausible, got ${totalLength}m`);

  // Geometry should actually move in space.
  const xs = samples.map((s) => s.x);
  const zs = samples.map((s) => s.z);
  const ys = samples.map((s) => s.y);
  const range = (values) => Math.max(...values) - Math.min(...values);
  assert.ok(range(xs) > 5 || range(zs) > 5, 'track should have horizontal extent');
  assert.ok(range(ys) > 1, 'starter track should have vertical variation');
});

test('buildTrack is deterministic for the same track', () => {
  const a = buildTrack(STARTER_TRACK);
  const b = buildTrack(STARTER_TRACK);
  assert.deepEqual(a, b, 'identical input should produce identical samples');
});

test('buildTrack covers diverse part types without NaN or infinities', () => {
  const tracks = [
    ['station', 'station'],
    ['station', 'straight', 'station'],
    ['station', 'lift', 'drop', 'brake', 'station'],
    ['station', 'lift', 'drop', 'hill', 'brake', 'station'],
    ['station', 'lift', 'drop', 'curve', 'curve', 'brake', 'station'],
    ['station', 'lift', 'drop', 'loop', 'brake', 'station'],
    ['station', 'launch', 'hill', 'brake', 'station'],
    ['station', 'lift', 'drop', 'curve', 'hill', 'curve', 'brake', 'station'],
  ];

  for (const ids of tracks) {
    assert.equal(validateTrack(ids), true, `expected valid track: ${ids.join('>')}`);
    const samples = buildTrack(ids);
    assertTrackSamples(samples, ids, ids.join('>'));
  }
});

test('random and extreme valid track drafts stay finite and deterministic (>=4096)', () => {
  const rng = mulberry32(0xC0A57E57);
  const nonStation = PART_IDS.filter((id) => id !== 'station');
  const drafts = [];

  const add = (ids) => {
    if (!drafts.some((existing) => existing.length === ids.length && existing.every((v, i) => v === ids[i]))) {
      drafts.push(ids);
    }
  };

  // Extreme/edge drafts.
  add(['station']);
  add(['station', 'station']);
  add(['station', 'straight', 'station']);
  add(['station', 'brake', 'station']);
  add(['station', 'launch', 'brake', 'station']);
  add(['station', 'lift', 'drop', 'loop', 'brake', 'station']);
  add(['station', ...Array(MAX_PARTS - 1).fill('straight')]); // max length evolving draft
  add(['station', ...Array(MAX_PARTS - 2).fill('straight'), 'station']); // max length closed
  for (const part of nonStation) {
    add(['station', part, 'station']);
    add(['station', part, part, 'station']);
    add(['station', 'lift', part, 'brake', 'station']);
  }

  // Seeded random drafts.
  let attempts = 0;
  while (drafts.length < 4300 && attempts < 20000) {
    attempts++;
    const length = 1 + Math.floor(rng() * MAX_PARTS); // 1..64
    const ids = ['station'];
    const closeWithStation = length > 1 && rng() < 0.45;
    const closeWithBrake = length > 1 && !closeWithStation && rng() < 0.25;
    const middleLen = length - 1 - ((closeWithStation || closeWithBrake) ? 1 : 0);

    for (let i = 0; i < Math.max(0, middleLen); i++) {
      ids.push(pick(rng, nonStation));
    }
    if (length > 1) {
      if (closeWithStation) ids.push('station');
      else if (closeWithBrake) ids.push('brake');
      else ids.push(pick(rng, nonStation));
    }

    // Keep within MAX_PARTS and keep station only at ends.
    if (ids.length > MAX_PARTS) ids.length = MAX_PARTS;
    if (ids[0] !== 'station') ids[0] = 'station';
    for (let i = 1; i < ids.length - 1; i++) {
      if (ids[i] === 'station') ids[i] = pick(rng, nonStation);
    }

    add(ids);
  }

  // Ensure we have enough candidates; then keep only those the contract validator accepts.
  assert.ok(drafts.length >= 4096, `generated ${drafts.length} draft candidates`);

  let validCount = 0;
  let builtCount = 0;
  const failures = [];

  for (const ids of drafts) {
    const isValid = validateTrack(ids);
    assert.equal(typeof isValid, 'boolean', 'validateTrack should return boolean');
    if (!isValid) continue;
    validCount++;

    try {
      const samples = buildTrack(ids);
      assertTrackSamples(samples, ids, `draft(${ids.length}):${ids.join('>')}`);
      const again = buildTrack(ids);
      assert.deepEqual(again, samples, 'random draft build should be deterministic');
      builtCount++;
    } catch (error) {
      failures.push({ ids: ids.join('>'), message: error.message });
    }
  }

  assert.ok(validCount >= 4096,
    `expected at least 4096 valid drafts, got ${validCount} valid out of ${drafts.length} candidates`);
  assert.deepEqual(failures.slice(0, 5), [], `valid drafts should build cleanly: ${JSON.stringify(failures.slice(0, 3))}`);
  assert.equal(builtCount, validCount, 'every valid draft should build');

  // Report totals meaningfully for the test output.
  assert.ok(builtCount >= 4096, `built ${builtCount} valid tracks (${drafts.length} candidates)`);
});
