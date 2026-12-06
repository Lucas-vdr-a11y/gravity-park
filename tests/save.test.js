import test from 'node:test';
import assert from 'node:assert/strict';

import { savePark, loadPark, encodeTrack, decodeTrack } from '../src/save.js';
import { STARTER_TRACK, PARTS } from '../src/track.js';
import { createPark } from '../src/park.js';

const STARTER = ['station', 'lift', 'drop', 'hill', 'curve', 'brake', 'station'];

function withStorage(storage, fn) {
  const prev = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  try {
    return fn(storage);
  } finally {
    if (prev === undefined) delete globalThis.localStorage;
    else Object.defineProperty(globalThis, 'localStorage', { value: prev, configurable: true, writable: true });
  }
}

function withMockLocalStorage(fn) {
  const store = new Map();
  const mock = {
    getItem(key) { return store.has(key) ? store.get(key) : null; },
    setItem(key, value) { store.set(key, String(value)); },
    removeItem(key) { store.delete(key); },
    clear() { store.clear(); },
    key(i) { return Array.from(store.keys())[i] ?? null; },
    get length() { return store.size; },
  };
  return withStorage(mock, () => fn(mock, store));
}

function storedKeys(mock) {
  const keys = [];
  for (let i = 0; i < mock.length; i += 1) keys.push(mock.key(i));
  return keys;
}

test('encodeTrack/decodeTrack round-trip starter-like track', () => {
  const encoded = encodeTrack(STARTER);
  assert.equal(typeof encoded, 'string');
  assert.ok(encoded.length > 0);
  // Canonical form: version prefix '1' plus one code per part.
  assert.ok(encoded.startsWith('1'));
  assert.equal(encoded.length, 1 + STARTER.length);
  // URL-safe: no + / = or spaces
  assert.match(encoded, /^[A-Za-z0-9._~-]+$/);
  const decoded = decodeTrack(encoded);
  assert.deepEqual(decoded, STARTER);
  assert.notEqual(decoded, STARTER);
});

test('encodeTrack/decodeTrack round-trip custom track', () => {
  const track = ['station', 'lift', 'drop', 'hill', 'curve', 'brake', 'station'];
  const encoded = encodeTrack(track);
  // Encoding is deterministic and canonical; share links depend on it.
  assert.equal(encodeTrack([...track]), encoded);
  assert.equal(encoded, '1sldhcbs');
  const decoded = decodeTrack(encoded);
  assert.deepEqual(decoded, track);
});

test('legacy compact route fixture remains byte-exact', () => {
  const legacyTrack = ['station', 'lift', 'drop', 'hill', 'curve', 'loop', 'launch', 'brake', 'straight', 'station'];
  const legacyBytes = '1sldhconbts';
  assert.equal(encodeTrack(legacyTrack), legacyBytes);
  assert.deepEqual(decodeTrack(legacyBytes), legacyTrack);
});

test('version-1 local save preserves a legacy park and track across writes', () => {
  const fixture = JSON.stringify({
    version: 1,
    state: {
      park: {
        cash: 2500,
        day: 1,
        guests: 0,
        price: 10,
        reputation: 50,
        wear: 10,
        facilities: [
          { type: 'path', x: 0, z: 0 },
          { type: 'path', x: 1, z: 0 },
          { type: 'path', x: 2, z: 0 },
          { type: 'snack', x: 2, z: 1 },
        ],
        ledger: { revenue: 0, energy: 0, maintenance: 0, other: 0, profit: 0 },
        open: false,
        message: 'Build a safe coaster, then open the park.',
        scenario: {
          id: 'opening-day',
          name: 'Opening Day',
          description: 'Open the coaster and welcome 40 guests.',
          completed: [],
          status: 'Open the coaster and welcome 40 guests.',
        },
      },
      track: ['station', 'lift', 'drop', 'hill', 'curve', 'brake', 'station'],
      name: 'Legacy Curves',
    },
  });

  withMockLocalStorage((mock) => {
    mock.setItem('gravity-park.save', fixture);
    const loaded = loadPark();
    assert.ok(loaded);
    assert.deepEqual(loaded.track, ['station', 'lift', 'drop', 'hill', 'curve', 'brake', 'station']);
    assert.equal(loaded.name, 'Legacy Curves');
    assert.equal(savePark(loaded), true);
    assert.deepEqual(loadPark(), loaded);
  });
});

test('explicit curve directions use unused one-byte URL-safe codes in version 1', () => {
  const track = ['station', 'curve-left', 'curve-right', 'station'];
  const encoded = encodeTrack(track);
  assert.equal(encoded, '1sLRs');
  assert.match(encoded, /^[A-Za-z0-9._~-]+$/);
  assert.deepEqual(decodeTrack(encoded), track);
});

test('compact codec and validator share canonical explicit-curve data', () => {
  assert.equal(encodeTrack(['station', 'curve-left', 'station', 'curve-right']), null,
    'structurally invalid explicit-curve track must not encode');
  assert.equal(decodeTrack('1sLsRs'), null,
    'structurally invalid explicit-curve bytes must not decode');
});

test('decodeTrack rejects malformed and unsupported share strings', () => {
  const badInputs = [
    '',
    '!!!',
    'not-a-track',
    '0.1.2.999',
    'station,lift',
    '%%%',
    'A'.repeat(500),
    '2sldhcbs',        // unsupported encoding version
    '01sbs',           // leading garbage before version
    '1',               // version prefix with no parts
    '1x',              // unknown part code
    '1SLDBS',          // codes are case-sensitive
    ' 1sbs', '1sbs ',  // whitespace is not part of the format
    encodeTrack(STARTER) + 's', // appended part breaks station placement
    '1' + 't'.repeat(65),       // over MAX_PARTS
    '1' + 't'.repeat(64),       // within bound but no station
  ];
  for (const input of badInputs) {
    assert.equal(decodeTrack(input), null, `should reject: ${JSON.stringify(input)}`);
  }
  for (const input of [null, undefined, 42, {}, [], ['station']]) {
    assert.equal(decodeTrack(input), null, `should reject non-string: ${JSON.stringify(input)}`);
  }
});

test('decodeTrack/encodeTrack reject prototype and unknown part names', () => {
  const badIds = [
    '__proto__',
    'constructor',
    'prototype',
    'hasOwnProperty',
    'toString',
    'valueOf',
    'station ',
  ];
  for (const bad of badIds) {
    assert.equal(
      encodeTrack(['station', bad, 'drop', 'station']),
      null,
      `encodeTrack must reject ${JSON.stringify(bad)}`,
    );
  }
  assert.equal(encodeTrack(null), null);
  assert.equal(encodeTrack('station,lift'), null);
  assert.equal(encodeTrack({ 0: 'station', length: 2 }), null);

  // The same names smuggled through a stored payload are rejected on load.
  withMockLocalStorage((mock) => {
    savePark({ park: createPark(), track: STARTER, name: 'x' });
    const keys = storedKeys(mock);
    for (const k of keys) {
      mock.setItem(k, JSON.stringify({
        version: 1,
        state: { park: createPark(), track: ['station', '__proto__', 'station'], name: 'x' },
      }));
    }
    assert.equal(loadPark(), null);
  });

  // No decodable share string can produce them either.
  const decoded = decodeTrack(encodeTrack(STARTER_TRACK));
  for (const id of decoded) {
    assert.ok(Object.prototype.hasOwnProperty.call(PARTS, id), `unexpected part id ${id}`);
  }
});

test('loadPark does not leak prototype pollution from stored park data', () => {
  withMockLocalStorage((mock) => {
    savePark({ park: createPark(), track: STARTER, name: 'x' });
    const keys = storedKeys(mock);
    const payload = JSON.parse('{"version":1,"state":{"park":{"__proto__":{"polluted":true},"cash":10},"track":["station","brake","station"],"name":"e"}}');
    for (const k of keys) mock.setItem(k, JSON.stringify(payload));
    const loaded = loadPark();
    assert.ok(loaded);
    assert.equal({}.polluted, undefined);
    assert.equal(Object.prototype.polluted, undefined);
    assert.equal(loaded.park.polluted, undefined);
  });
});

test('savePark/loadPark round-trip state', () => {
  withMockLocalStorage(() => {
    const state = {
      park: createPark(),
      track: ['station', 'lift', 'drop', 'brake', 'station'],
      name: 'Gravity Park',
    };
    const trackBefore = [...state.track];
    const ok = savePark(state);
    assert.equal(typeof ok, 'boolean');
    assert.equal(ok, true);
    // savePark normalizes into fresh objects; caller state is untouched.
    assert.deepEqual(state.track, trackBefore);
    const loaded = loadPark();
    assert.ok(loaded && typeof loaded === 'object');
    assert.deepEqual(loaded.track, state.track);
    assert.deepEqual(loaded.park, state.park);
    assert.equal(loaded.name, state.name);
    assert.equal(loaded.park.day, state.park.day);
    assert.equal(loaded.park.cash, state.park.cash);
  });
});

test('loadPark returns independent copies on every call', () => {
  withMockLocalStorage(() => {
    const state = { park: createPark(), track: STARTER, name: 'Keep' };
    assert.equal(savePark(state), true);
    const a = loadPark();
    const b = loadPark();
    assert.deepEqual(a, b);
    assert.notEqual(a.park, b.park);
    assert.notEqual(a.track, b.track);
    a.track.pop();
    a.park.cash = 0;
    a.name = 'mutated';
    const c = loadPark();
    assert.equal(c.name, 'Keep');
    assert.deepEqual(c.track, STARTER);
    assert.equal(c.park.cash, createPark().cash);
  });
});

test('loadPark returns null on corrupt or unsupported version', () => {
  withMockLocalStorage((mock) => {
    // corrupt JSON in the key that savePark uses
    const state = { park: createPark(), track: STARTER, name: 'x' };
    savePark(state);
    const keys = storedKeys(mock);
    assert.ok(keys.length > 0, 'savePark should write a key');
    for (const k of keys) mock.setItem(k, '{not json');
    assert.equal(loadPark(), null);
  });

  withMockLocalStorage((mock) => {
    const state = { park: createPark(), track: STARTER, name: 'x' };
    savePark(state);
    for (const k of storedKeys(mock)) {
      mock.setItem(k, JSON.stringify({ version: 999, state: { park: {}, track: STARTER, name: 'x' } }));
    }
    assert.equal(loadPark(), null);
  });

  withMockLocalStorage((mock) => {
    const state = { park: createPark(), track: STARTER, name: 'x' };
    savePark(state);
    for (const k of storedKeys(mock)) {
      mock.setItem(k, JSON.stringify({ version: 1, state: { park: 'bad', track: 'bad', name: 42 } }));
    }
    // park and track are both invalid, so the whole payload is corrupt.
    assert.equal(loadPark(), null);
  });
});

test('loadPark returns null for every malformed payload shape', () => {
  const state = { park: createPark(), track: STARTER, name: 'Probe' };
  const cases = [
    'null',
    '[]',
    '"just a string"',
    '42',
    JSON.stringify({ version: '1', state }),   // version must be the number 1
    JSON.stringify({ version: 1.5, state }),
    JSON.stringify({ state }),                 // missing version
    JSON.stringify({ version: 1 }),            // missing state
    JSON.stringify({ version: 1, state: null }),
    JSON.stringify({ version: 1, state: 'bad' }),
    JSON.stringify({ version: 1, state: { park: 'bad', track: state.track, name: 'x' } }),
    JSON.stringify({ version: 1, state: { park: [], track: state.track, name: 'x' } }),
    JSON.stringify({ version: 1, state: { park: state.park, track: 'bad', name: 'x' } }),
    JSON.stringify({ version: 1, state: { park: state.park, track: [], name: 'x' } }),
    JSON.stringify({ version: 1, state: { park: state.park, track: ['lift', 'drop'], name: 'x' } }),
    JSON.stringify({ version: 1, state: { park: state.park, track: ['station', 'constructor', 'station'], name: 'x' } }),
  ];
  withMockLocalStorage((mock) => {
    savePark(state);
    const keys = storedKeys(mock);
    assert.ok(keys.length > 0);
    for (const raw of cases) {
      for (const k of keys) mock.setItem(k, raw);
      assert.equal(loadPark(), null, `should reject payload: ${raw.slice(0, 100)}`);
    }
  });
});

test('loadPark returns only state fields and ignores unknown payload keys', () => {
  withMockLocalStorage((mock) => {
    savePark({ park: createPark(), track: STARTER, name: 'x' });
    for (const k of storedKeys(mock)) {
      mock.setItem(k, JSON.stringify({
        version: 1,
        state: {
          park: createPark(),
          track: STARTER,
          name: 'Clean',
          hacker: '<img src=x onerror=alert(1)>',
        },
        futureField: { anything: true },
      }));
    }
    const loaded = loadPark();
    assert.ok(loaded);
    assert.deepEqual(Object.keys(loaded).sort(), ['name', 'park', 'track']);
    assert.equal(loaded.hacker, undefined);
    assert.equal(loaded.futureField, undefined);
    assert.equal(loaded.name, 'Clean');
  });
});

test('savePark stores safe name and keeps share-safe track data', () => {
  withMockLocalStorage(() => {
    const cases = [
      // Control characters and whitespace are stripped; markup stays literal
      // text because the app renders names via textContent/input.value only.
      ['  My Park\n\u0000Name  ', 'My ParkName'],
      ['<script>alert(1)</script>', '<script>alert(1)</script>'],
      ['x'.repeat(200), 'x'.repeat(80)],
      [42, ''],
      [null, ''],
      [undefined, ''],
    ];
    for (const [input, expected] of cases) {
      const ok = savePark({ park: createPark(), track: STARTER, name: input });
      assert.equal(ok, true);
      const loaded = loadPark();
      assert.ok(loaded);
      assert.equal(loaded.name, expected, `name for input ${JSON.stringify(input)}`);
      // track should remain valid ids only
      for (const id of loaded.track) {
        assert.match(id, /^[a-z]+$/);
      }
    }
  });
});

test('savePark rejects invalid state without touching stored data', () => {
  withMockLocalStorage((mock) => {
    const state = { park: createPark(), track: STARTER, name: 'Keep' };
    assert.equal(savePark(state), true);
    const keys = storedKeys(mock);
    const rawBefore = keys.map((k) => mock.getItem(k));

    const badStates = [
      null,
      undefined,
      {},
      { park: createPark() },
      { park: createPark(), track: [] },
      { park: 'bad', track: STARTER, name: 'x' },
      { park: [], track: STARTER, name: 'x' },
      { park: createPark(), track: ['lift', 'drop'], name: 'x' },
      { park: createPark(), track: ['station', '__proto__', 'station'], name: 'x' },
    ];
    for (const bad of badStates) {
      assert.equal(savePark(bad), false, `should reject: ${JSON.stringify(bad)?.slice(0, 80)}`);
    }
    keys.forEach((k, i) => assert.equal(mock.getItem(k), rawBefore[i]));
    assert.equal(loadPark().name, 'Keep');

    // Extra keys on a valid state are dropped, not rejected.
    assert.equal(savePark({ park: createPark(), track: STARTER, name: 'x', extra: 'ignored' }), true);
    const loaded = loadPark();
    assert.equal(loaded.name, 'x');
    assert.equal(loaded.extra, undefined);
  });
});

test('failed savePark writes never clobber a previously stored save', () => {
  const store = new Map();
  let failWrites = false;
  const storage = {
    getItem(key) { return store.has(key) ? store.get(key) : null; },
    setItem(key, value) {
      if (failWrites) throw new Error('QuotaExceededError');
      store.set(key, String(value));
    },
  };
  withStorage(storage, () => {
    const state = { park: createPark(), track: STARTER, name: 'First' };
    assert.equal(savePark(state), true);
    const rawBefore = storage.getItem('gravity-park.save');

    failWrites = true;
    assert.equal(savePark({ park: createPark(), track: STARTER, name: 'Second' }), false);
    assert.equal(storage.getItem('gravity-park.save'), rawBefore);
    assert.equal(loadPark().name, 'First');

    failWrites = false;
    assert.equal(savePark({ park: createPark(), track: STARTER, name: 'Second' }), true);
    assert.equal(loadPark().name, 'Second');
  });
});

test('loadPark and savePark degrade safely on missing or broken storage', () => {
  withStorage(undefined, () => {
    assert.equal(loadPark(), null);
    assert.equal(savePark({ park: createPark(), track: STARTER, name: 'x' }), false);
  });
  withStorage({}, () => {
    assert.equal(loadPark(), null);
    assert.equal(savePark({ park: createPark(), track: STARTER, name: 'x' }), false);
  });
  withStorage({
    getItem() { throw new Error('SecurityError'); },
    setItem() {},
  }, () => {
    assert.equal(loadPark(), null);
  });
  withStorage({
    getItem: () => ({ not: 'a string' }),
    setItem() {},
  }, () => {
    assert.equal(loadPark(), null);
  });
  withStorage({
    getItem: () => null,
    setItem() { throw new Error('QuotaExceededError'); },
  }, () => {
    assert.equal(savePark({ park: createPark(), track: STARTER, name: 'x' }), false);
  });
  withMockLocalStorage((mock) => {
    mock.clear();
    assert.equal(loadPark(), null);
  });
});

test('storage resolution prefers window.localStorage and survives denied access', () => {
  const viaWindow = (() => {
    const s = new Map();
    return {
      getItem(k) { return s.has(k) ? s.get(k) : null; },
      setItem(k, v) { s.set(k, String(v)); },
    };
  })();
  const viaGlobal = (() => {
    const s = new Map();
    return {
      getItem(k) { return s.has(k) ? s.get(k) : null; },
      setItem(k, v) { s.set(k, String(v)); },
    };
  })();
  const prevWindow = globalThis.window;
  const prevStorage = globalThis.localStorage;
  Object.defineProperty(globalThis, 'window', { value: { localStorage: viaWindow }, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: viaGlobal, configurable: true, writable: true });
  try {
    assert.equal(savePark({ park: createPark(), track: STARTER, name: 'x' }), true);
    assert.ok(viaWindow.getItem('gravity-park.save'));
    assert.equal(viaGlobal.getItem('gravity-park.save'), null);
    assert.deepEqual(loadPark().track, STARTER);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true, writable: true });
    if (prevStorage === undefined) delete globalThis.localStorage;
    else Object.defineProperty(globalThis, 'localStorage', { value: prevStorage, configurable: true, writable: true });
  }

  // A window whose localStorage getter throws (blocked site data) is safe.
  const denied = {};
  Object.defineProperty(denied, 'localStorage', { get() { throw new Error('denied'); } });
  Object.defineProperty(globalThis, 'window', { value: denied, configurable: true, writable: true });
  try {
    assert.equal(loadPark(), null);
    assert.equal(savePark({ park: createPark(), track: STARTER, name: 'x' }), false);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true, writable: true });
  }
});

test('share encoding carries only track ids, never park or name state', () => {
  const ids = decodeTrack(encodeTrack(STARTER_TRACK));
  assert.ok(Array.isArray(ids));
  // Plain array of known part ids only: no room for park/name payloads.
  assert.deepEqual(Object.keys(ids), ids.map((_, i) => String(i)));
  for (const id of ids) {
    assert.ok(Object.prototype.hasOwnProperty.call(PARTS, id));
  }

  // Properties smuggled onto the input array are not encoded.
  const sneaky = ['station', 'brake', 'station'];
  sneaky.park = createPark();
  sneaky.name = 'secret';
  const encoded = encodeTrack(sneaky);
  assert.equal(typeof encoded, 'string');
  assert.ok(!encoded.includes('secret'));
  assert.deepEqual(decodeTrack(encoded), ['station', 'brake', 'station']);

  // Share strings with appended non-track data are rejected outright.
  assert.equal(decodeTrack(encoded + ';park=evil'), null);
  assert.equal(decodeTrack('track=' + encoded), null);
});

test('public track URL round-trip is stable for sharing', () => {
  const track = ['station', 'lift', 'drop', 'hill', 'curve', 'brake', 'station'];
  const encoded = encodeTrack(track);
  // simulate URL transport
  const url = new URL('https://example.test/');
  url.searchParams.set('track', encoded);
  const transported = url.searchParams.get('track');
  const decoded = decodeTrack(transported);
  assert.deepEqual(decoded, track);
});
