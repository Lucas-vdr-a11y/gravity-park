/**
 * Versioned browser localStorage save/load and URL-safe track sharing.
 * State shape: { park, track, name }
 */

import { PARTS, MAX_PARTS, validateTrack } from './track.js';

const SAVE_VERSION = 1;
const STORAGE_KEY = 'gravity-park.save';
const TRACK_ENCODING_VERSION = '1';
const MAX_NAME_LENGTH = 80;

const PART_IDS = Object.freeze(Object.keys(PARTS));

const PART_TO_CODE = Object.freeze({
  station: 's',
  lift: 'l',
  drop: 'd',
  hill: 'h',
  curve: 'c',
  loop: 'o',
  launch: 'n',
  brake: 'b',
  straight: 't',
  'curve-left': 'L',
  'curve-right': 'R',
});

const CODE_TO_PART = Object.freeze(
  Object.fromEntries(Object.entries(PART_TO_CODE).map(([part, code]) => [code, part])),
);

const KNOWN_PARTS = new Set(PART_IDS);

for (const id of PART_IDS) {
  if (!PART_TO_CODE[id]) {
    throw new Error(`Missing compact track code for part "${id}"`);
  }
}
for (const [id, code] of Object.entries(PART_TO_CODE)) {
  if (!KNOWN_PARTS.has(id)) {
    throw new Error(`Compact track code "${code}" names unknown part "${id}"`);
  }
}
if (Object.keys(CODE_TO_PART).length !== Object.keys(PART_TO_CODE).length) {
  throw new Error('Compact track codes must be unique');
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeName(name) {
  if (typeof name !== 'string') return '';
  // Strip control characters (including DEL) and trim.
  const cleaned = name
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, MAX_NAME_LENGTH);
  return cleaned;
}

function isValidTrackIds(ids) {
  return validateTrack(ids);
}

function normalizeTrack(ids) {
  if (!isValidTrackIds(ids)) return null;
  // Return a plain copy of valid string IDs.
  return ids.map((id) => String(id));
}

function readGlobalLocalStorage() {
  const g = globalThis;
  const desc = Object.getOwnPropertyDescriptor(g, 'localStorage');
  const isNodeAccessor =
    typeof g.process !== 'undefined' &&
    g.process &&
    g.process.versions &&
    g.process.versions.node &&
    desc &&
    typeof desc.get === 'function' &&
    !('value' in desc);

  if (!isNodeAccessor) {
    return g.localStorage;
  }

  // Node's built-in localStorage accessor emits an experimental warning when
  // accessed without --localstorage-file. Suppress only that specific warning
  // while probing; a user-installed mock (set through the setter) does not warn.
  const originalEmitWarning = g.process.emitWarning;
  let suppressed = false;
  try {
    if (typeof originalEmitWarning === 'function') {
      g.process.emitWarning = function patchedEmitWarning(warning, ...rest) {
        const message = typeof warning === 'string' ? warning : warning?.message;
        if (typeof message === 'string' && message.includes('--localstorage-file')) {
          suppressed = true;
          return undefined;
        }
        return originalEmitWarning.call(this, warning, ...rest);
      };
    }
    return g.localStorage;
  } finally {
    if (typeof originalEmitWarning === 'function') {
      g.process.emitWarning = originalEmitWarning;
    }
    // Keep the probe side-effect free.
    void suppressed;
  }
}

function getStorage() {
  try {
    const g = globalThis;
    let storage;
    // Prefer window.localStorage in browser environments.
    if (typeof g.window !== 'undefined' && g.window && 'localStorage' in g.window) {
      storage = g.window.localStorage;
    } else {
      storage = readGlobalLocalStorage();
    }
    if (!storage) return null;
    if (typeof storage.getItem !== 'function') return null;
    if (typeof storage.setItem !== 'function') return null;
    return storage;
  } catch {
    return null;
  }
}

function normalizeState(state) {
  if (!isObject(state)) return null;
  const park = cloneJsonSafe(state.park);
  if (!isObject(park)) return null;
  const track = normalizeTrack(state.track);
  if (!track) return null;
  const name = sanitizeName(state.name);
  return { park, track, name };
}

function cloneJsonSafe(value) {
  // Use JSON round-trip so persisted state matches localStorage semantics and
  // malformed/non-serializable values are rejected gracefully.
  try {
    const json = JSON.stringify(value);
    if (typeof json !== 'string') return null;
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/**
 * Save park state to browser localStorage.
 * @param {{park: object, track: string[], name: string}} state
 * @returns {boolean} true when saved, false otherwise
 */
export function savePark(state) {
  const storage = getStorage();
  if (!storage) return false;
  const normalized = normalizeState(state);
  if (!normalized) return false;
  const payload = {
    version: SAVE_VERSION,
    state: normalized,
  };
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

/**
 * Load park state from browser localStorage.
 * @returns {{park: object, track: string[], name: string} | null}
 */
export function loadPark() {
  const storage = getStorage();
  if (!storage) return null;
  let raw;
  try {
    raw = storage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
  if (typeof raw !== 'string' || raw.length === 0) return null;

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isObject(parsed)) return null;
  if (parsed.version !== SAVE_VERSION) return null;
  if (!Object.prototype.hasOwnProperty.call(parsed, 'state')) return null;

  return normalizeState(parsed.state);
}

/**
 * Encode a track (array of part IDs) into a compact URL-safe string.
 * @param {string[]} ids
 * @returns {string | null} URL-safe encoded string, or null for invalid input
 */
export function encodeTrack(ids) {
  if (!isValidTrackIds(ids)) return null;
  let encoded = TRACK_ENCODING_VERSION;
  for (let i = 0; i < ids.length; i += 1) {
    const code = PART_TO_CODE[ids[i]];
    if (!code) return null;
    encoded += code;
  }
  return encoded;
}

/**
 * Decode a URL-safe track string into an array of part IDs.
 * Rejects malformed or unsupported input gracefully.
 * @param {string} encoded
 * @returns {string[] | null} array of part IDs, or null for invalid input
 */
export function decodeTrack(encoded) {
  if (typeof encoded !== 'string') return null;
  if (encoded.length < 2) return null;
  // Tight bound: version prefix + at most MAX_PARTS part codes.
  if (encoded.length > 1 + MAX_PARTS) return null;
  if (!encoded.startsWith(TRACK_ENCODING_VERSION)) return null;

  const codes = encoded.slice(TRACK_ENCODING_VERSION.length);
  if (codes.length < 1 || codes.length > MAX_PARTS) return null;

  const ids = [];
  for (let i = 0; i < codes.length; i += 1) {
    const ch = codes[i];
    const part = CODE_TO_PART[ch];
    if (!part) return null;
    ids.push(part);
  }

  // Validate against track rules (share links must represent a valid track).
  if (!isValidTrackIds(ids)) return null;
  return ids;
}
