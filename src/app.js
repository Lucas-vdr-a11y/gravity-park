import { PARTS, STARTER_TRACK, MAX_PARTS, validateTrack, buildTrack } from './track.js';
import { ride } from './physics.js';
import { FACILITIES, createPark, placeFacility, setPrice, maintain, operate, advanceDay, scenarioProgress } from './park.js';
import { savePark, loadPark, encodeTrack, decodeTrack } from './save.js';

const $ = (id) => document.getElementById(id);
const PLAYBACK_SPEED = 4;
const MONEY_EPSILON = 0.000001;

const state = {
  track: [...STARTER_TRACK],
  history: [],
  historyIndex: -1,
  park: createPark(),
  name: 'Gravity Park Coaster',
  mode: 'build',
  selectedPartIndex: null,
  rideSamples: null,
  rideStatus: null,
  rideSummary: null,
  progress: null,
  playbackTime: 0,
  animating: false,
  animTimer: null,
  animationStartWall: 0,
  animationStartRideTime: 0,
  facilityType: null,
  hoverGrid: { x: 0, z: 0 },
  renderer: null,
  chart: null,
  canvas: null,
  telemetryCanvas: null,
  testedTrackKey: null,
  rideVersion: 0,
  sharedImport: false,
  lastShareLink: null,
};

const ui = {
  pieceButtons: new Map(),
  facilityButtons: new Map(),
  geometryKey: null,
  geometrySamples: [],
  timelineKey: null,
  sceneKey: null,
  chartKey: null,
  topbarKey: null,
  budgetKey: null,
  pieceStateKey: null,
  facilityStateKey: null,
  summaryMetricsKey: null,
  chartCaption: null,
  parkDetailsKey: null,
  scenarioKey: null,
  controlsKey: null,
};

function cloneTrack(track) {
  return track.slice();
}

function trackKey(track = state.track) {
  return track.join('|');
}

function roundMoney(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function formatMoney(value) {
  return `${roundMoney(value).toFixed(2)} €`;
}

function formatNumber(value, digits = 1) {
  return Number.isFinite(value) ? value.toFixed(digits) : '—';
}

function setText(el, value) {
  if (el && el.textContent !== value) el.textContent = value;
}

function trackCost(track) {
  return track.reduce((sum, id) => sum + (PARTS[id]?.cost || 0), 0);
}

function isRouteClosed(track = state.track) {
  return track.length > 1 && track[track.length - 1] === 'station';
}

function validateCandidate(ids) {
  if (!validateTrack(ids)) {
    return { ok: false, reason: 'Track must use known pieces, start with a station, and keep station pieces only at the ends.' };
  }
  try {
    return { ok: true, samples: buildTrack(ids) };
  } catch {
    return { ok: false, reason: 'This arrangement cannot form finite track geometry.' };
  }
}

function primeGeometry(ids, samples) {
  ui.geometryKey = trackKey(ids);
  ui.geometrySamples = samples;
}

function getGeometrySamples() {
  const key = trackKey();
  if (ui.geometryKey === key) return ui.geometrySamples;
  const checked = validateCandidate(state.track);
  if (!checked.ok) {
    ui.geometryKey = key;
    ui.geometrySamples = [];
    return ui.geometrySamples;
  }
  primeGeometry(state.track, checked.samples);
  return checked.samples;
}

function resetHistory(track = state.track) {
  state.history = [{ track: cloneTrack(track), delta: 0 }];
  state.historyIndex = 0;
}

function historyTrack(index) {
  const entry = state.history[index];
  if (Array.isArray(entry)) return entry;
  return entry && Array.isArray(entry.track) ? entry.track : null;
}

function historyDelta(index) {
  const entry = state.history[index];
  return entry && !Array.isArray(entry) && Number.isFinite(entry.delta) ? entry.delta : 0;
}

function canCoverDelta(delta) {
  return delta <= 0 || state.park.cash + MONEY_EPSILON >= delta;
}

function applyConstructionDelta(delta) {
  if (!canCoverDelta(delta)) return false;
  state.park = {
    ...state.park,
    cash: roundMoney(state.park.cash - delta),
  };
  return true;
}

function closeParkForEdit() {
  if (!state.park.open) return;
  state.park = {
    ...state.park,
    open: false,
    message: 'Park closed because the track design changed.',
  };
}

function invalidateRide() {
  stopAnim();
  state.rideSamples = null;
  state.rideStatus = null;
  state.rideSummary = null;
  state.progress = null;
  state.playbackTime = 0;
  state.testedTrackKey = null;
  state.rideVersion += 1;
}

function commitTrackEdit(nextTrack, options = {}) {
  const next = cloneTrack(nextTrack);
  const checked = validateCandidate(next);
  if (!checked.ok) {
    status(checked.reason);
    return false;
  }

  const delta = trackCost(next) - trackCost(state.track);
  if (!canCoverDelta(delta)) {
    status(`Not enough cash for this change. Need ${formatMoney(delta)}.`);
    return false;
  }

  closeParkForEdit();
  invalidateRide();
  if (!applyConstructionDelta(delta)) return false;

  state.track = next;
  primeGeometry(state.track, checked.samples);
  state.history = state.history.slice(0, state.historyIndex + 1);
  state.history.push({ track: cloneTrack(state.track), delta });
  state.historyIndex = state.history.length - 1;
  state.selectedPartIndex = Number.isInteger(options.selection) ? options.selection : null;
  state.sharedImport = false;

  renderAll();
  autosave();
  if (options.message) status(options.message);
  return true;
}

function appendPart(partId) {
  const part = PARTS[partId];
  if (!part) return;
  if (state.track.length >= MAX_PARTS) {
    status(`Track is at the ${MAX_PARTS}-piece limit.`);
    return;
  }
  if (isRouteClosed()) {
    status('The route is closed at the final station. Remove or replace that station before adding pieces.');
    return;
  }
  const next = state.track.concat(partId);
  commitTrackEdit(next, { message: `${part.label} added for ${formatMoney(part.cost)}.` });
}

function replacePartAt(index, partId) {
  const part = PARTS[partId];
  if (!part || !Number.isInteger(index) || index < 0 || index >= state.track.length) return;
  if (index === 0 && partId !== 'station') {
    status('The first station is fixed and cannot be replaced.');
    return;
  }
  if (state.track[index] === partId) {
    status(`${part.label} is already in step ${index + 1}.`);
    return;
  }
  const next = cloneTrack(state.track);
  next[index] = partId;
  const valid = validateTrack(next);
  if (!valid) {
    status('That replacement would put a station in an invalid position.');
    return;
  }
  commitTrackEdit(next, {
    selection: null,
    message: `${part.label} replaced step ${index + 1}.`,
  });
}

function choosePart(partId) {
  const selected = state.selectedPartIndex;
  if (Number.isInteger(selected) && selected >= 0 && selected < state.track.length) {
    replacePartAt(selected, partId);
    return;
  }
  appendPart(partId);
}

function removePartAt(index = state.selectedPartIndex) {
  if (!Number.isInteger(index) || index < 0 || index >= state.track.length) {
    status('Select a track step to remove.');
    return;
  }
  if (index === 0) {
    status('Keep the initial station.');
    return;
  }
  const removed = state.track[index];
  const next = state.track.slice(0, index).concat(state.track.slice(index + 1));
  commitTrackEdit(next, {
    selection: null,
    message: `${PARTS[removed]?.label || removed} removed; ${formatMoney(PARTS[removed]?.cost || 0)} refunded.`,
  });
}

function clearTrack() {
  if (state.track.length <= 1) {
    status('The track is already down to its initial station.');
    return;
  }
  const refund = trackCost(state.track) - (PARTS[state.track[0]]?.cost || 0);
  commitTrackEdit(['station'], {
    selection: null,
    message: `Track cleared. ${formatMoney(refund)} refunded.`,
  });
}

function moveHistory(direction) {
  const targetIndex = state.historyIndex + direction;
  if (targetIndex < 0 || targetIndex >= state.history.length) return;
  const target = historyTrack(targetIndex);
  if (!target || !validateTrack(target)) return;

  const delta = direction < 0 ? -historyDelta(state.historyIndex) : historyDelta(targetIndex);
  if (!canCoverDelta(delta)) {
    status(`Not enough cash to ${direction < 0 ? 'undo' : 'redo'} this construction cost.`);
    return;
  }

  closeParkForEdit();
  invalidateRide();
  if (!applyConstructionDelta(delta)) return;
  state.historyIndex = targetIndex;
  state.track = cloneTrack(target);
  state.selectedPartIndex = null;
  ui.geometryKey = null;
  state.sharedImport = false;
  renderAll();
  autosave();
  status(direction < 0 ? 'Undo applied.' : 'Redo applied.');
}

function undo() {
  moveHistory(-1);
}

function redo() {
  moveHistory(1);
}

function toggleSelectPart(index) {
  if (!Number.isInteger(index) || index < 0 || index >= state.track.length) return;
  state.selectedPartIndex = state.selectedPartIndex === index ? null : index;
  renderAll();
  const part = PARTS[state.track[index]];
  if (state.selectedPartIndex === index) {
    status(`Selected step ${index + 1}, ${part?.label || state.track[index]}. Choose a piece to replace it, or press Delete to remove it.`);
  }
}

function testedSummary() {
  if (!state.rideSummary || !state.rideStatus || state.testedTrackKey !== trackKey()) return null;
  return { ...state.rideSummary, status: state.rideStatus };
}

function runTest() {
  const checked = validateCandidate(state.track);
  if (!checked.ok) {
    status(checked.reason);
    return;
  }
  const result = ride(checked.samples, {});
  stopAnim();
  state.rideSamples = result.samples;
  state.rideStatus = result.status;
  state.rideSummary = result.summary;
  state.testedTrackKey = trackKey();
  state.rideVersion += 1;
  state.progress = result.samples.length ? 0 : null;
  state.playbackTime = result.samples[0]?.time || 0;
  primeGeometry(state.track, checked.samples);
  if (result.status !== 'complete' && state.park.open) {
    state.park = {
      ...state.park,
      open: false,
      message: 'Park closed because the latest test did not complete.',
    };
  }
  state.sharedImport = false;
  setWorkspaceMode('test', { render: false });
  renderAll();
  status(`Test ride: ${result.status}.`);
  autosave();
}

function recoverTestedRide() {
  if (!state.park.open) return;
  const checked = validateCandidate(state.track);
  if (!checked.ok) {
    state.park = {
      ...state.park,
      open: false,
      message: 'Park closed because the saved track is invalid.',
    };
    return;
  }
  const result = ride(checked.samples, {});
  state.rideSamples = result.samples;
  state.rideStatus = result.status;
  state.rideSummary = result.summary;
  state.testedTrackKey = trackKey();
  state.rideVersion += 1;
  state.progress = result.samples.length ? 0 : null;
  state.playbackTime = result.samples[0]?.time || 0;
  primeGeometry(state.track, checked.samples);
  if (result.status !== 'complete') {
    state.park = {
      ...state.park,
      open: false,
      message: 'Park closed because the restored test did not complete.',
    };
  }
}

function stopAnim(render = false) {
  state.animating = false;
  if (state.animTimer) {
    cancelAnimationFrame(state.animTimer);
    state.animTimer = null;
  }
  if (render) renderAll();
}

function sampleIndexAtTime(samples, time) {
  if (!samples.length) return null;
  if (time <= samples[0].time) return 0;
  const last = samples[samples.length - 1];
  if (time >= last.time) return samples.length - 1;
  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (samples[mid].time <= time) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function startAnim() {
  if (!state.rideSamples || state.rideSamples.length === 0) {
    status('Run a test ride first.');
    return;
  }
  if (state.progress == null || state.progress >= state.rideSamples.length - 1) {
    scrubTo(0, { pause: false, render: false });
  }
  const sample = state.rideSamples[state.progress] || state.rideSamples[0];
  state.animating = true;
  state.animationStartWall = performance.now();
  state.animationStartRideTime = sample.time || 0;
  state.playbackTime = state.animationStartRideTime;

  const step = (now) => {
    if (!state.animating || !state.rideSamples) return;
    const elapsedWall = Math.max(0, (now - state.animationStartWall) / 1000);
    const rideTime = state.animationStartRideTime + elapsedWall * PLAYBACK_SPEED;
    const index = sampleIndexAtTime(state.rideSamples, rideTime);
    state.playbackTime = rideTime;
    state.progress = index;
    renderAll();
    const endTime = state.rideSamples[state.rideSamples.length - 1]?.time ?? 0;
    if (rideTime >= endTime) {
      stopAnim(true);
      status('Playback finished.');
      return;
    }
    state.animTimer = requestAnimationFrame(step);
  };
  state.animTimer = requestAnimationFrame(step);
  renderAll();
}

function toggleAnim() {
  if (state.animating) {
    stopAnim(true);
    status('Playback paused.');
    return;
  }
  startAnim();
}

function scrubTo(index, options = {}) {
  if (!state.rideSamples || state.rideSamples.length === 0) return;
  const max = state.rideSamples.length - 1;
  const next = Math.max(0, Math.min(max, Math.round(index)));
  if (options.pause !== false) stopAnim();
  state.progress = next;
  state.playbackTime = state.rideSamples[next]?.time || 0;
  if (options.render !== false) renderAll();
}

function scrubBy(delta) {
  if (!state.rideSamples || state.rideSamples.length === 0) return;
  scrubTo((state.progress ?? 0) + delta);
}

function operateRide() {
  const summary = testedSummary();
  if (!validateTrack(state.track) || !summary || summary.status !== 'complete') {
    status('Operate requires a valid tested design that completes its course.');
    return;
  }
  const res = operate(state.park, summary);
  if (res) state.park = res;
  if (res?.message) status(res.message);
  renderAll();
  autosave();
}

function placeFacilityAt(x, z) {
  if (!state.facilityType) {
    status('Choose a facility first.');
    return;
  }
  const res = placeFacility(state.park, state.facilityType, x, z);
  if (res) state.park = res;
  if (res?.message) status(res.message);
  renderAll();
  autosave();
}

function setPriceValue(price) {
  const res = setPrice(state.park, Number(price));
  if (res) state.park = res;
  renderAll();
  autosave();
}

function doMaintain() {
  const res = maintain(state.park);
  if (res) state.park = res;
  if (res?.message) status(res.message);
  renderAll();
  autosave();
}

function doAdvanceDay() {
  const res = advanceDay(state.park, testedSummary());
  if (res) state.park = res;
  if (res?.message) status(res.message);
  renderAll();
  autosave();
}

function setWorkspaceMode(mode, options = {}) {
  state.mode = mode;
  const ws = $('workspace');
  if (ws && ws.getAttribute('data-mode') !== mode) ws.setAttribute('data-mode', mode);
  document.querySelectorAll('#tab-bar button[data-tab]').forEach((button) => {
    button.setAttribute('aria-selected', button.dataset.tab === mode ? 'true' : 'false');
  });
  if (options.render !== false) renderAll();
}

function status(message) {
  setText($('status'), message);
}

function autosave() {
  if (state.sharedImport) return false;
  try {
    return savePark({ park: state.park, track: state.track, name: state.name });
  } catch {
    return false;
  }
}

function renderAll() {
  renderTopbar();
  renderBudget();
  renderPiecePalette();
  renderTimeline();
  renderFacilityPalette();
  renderSummary();
  renderParkDetails();
  renderScenario();
  renderControls();
  renderScene(false);
  renderChart();
  const rideName = $('ride-name');
  if (rideName && document.activeElement !== rideName && rideName.value !== state.name) rideName.value = state.name;
  setText($('viewport-title'), state.name || 'Gravity Park');
}

function renderTopbar() {
  const key = `${state.park.cash}|${state.park.guests}|${state.park.day}`;
  if (ui.topbarKey === key) return;
  ui.topbarKey = key;
  setText($('cash'), String(Math.round(state.park.cash)));
  setText($('guests'), String(Math.max(0, Math.trunc(state.park.guests || 0))));
  setText($('day'), String(Math.max(1, Math.trunc(state.park.day || 1))));
}

function renderBudget() {
  const key = trackKey();
  if (ui.budgetKey === key) return;
  ui.budgetKey = key;
  const used = state.track.length;
  setText($('track-budget'), `${used} / ${MAX_PARTS} pieces`);
  const meter = $('budget-meter');
  if (meter) {
    meter.max = MAX_PARTS;
    meter.value = used;
    meter.textContent = `${used} of ${MAX_PARTS} pieces`;
  }
  setText($('track-cost'), formatMoney(trackCost(state.track)));
  document.querySelectorAll('[data-track-count]').forEach((el) => setText(el, String(used)));
}

function ensurePiecePalette() {
  const el = $('pieces');
  if (!el) return false;
  if (ui.pieceButtons.size === Object.keys(PARTS).length && el.children.length === ui.pieceButtons.size) return true;
  el.replaceChildren();
  ui.pieceButtons.clear();
  Object.entries(PARTS).forEach(([id, part]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.part = id;
    button.title = part.description;
    button.setAttribute('aria-label', `${part.label}, costs ${part.cost} euros. ${part.description}`);

    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('class', 'icon part-icon');
    icon.setAttribute('aria-hidden', 'true');
    icon.setAttribute('focusable', 'false');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#icon-part-${id}`);
    icon.appendChild(use);
    button.appendChild(icon);

    const label = document.createElement('span');
    label.className = 'part-label';
    label.textContent = `${part.label} · ${part.cost} €`;
    button.appendChild(label);

    button.addEventListener('click', () => choosePart(id));
    ui.pieceButtons.set(id, button);
    el.appendChild(button);
  });
  return true;
}

function renderPiecePalette() {
  if (!ensurePiecePalette()) return;
  const replacing = Number.isInteger(state.selectedPartIndex);
  const atLimit = state.track.length >= MAX_PARTS;
  const key = `${replacing}|${atLimit}`;
  if (ui.pieceStateKey === key) return;
  ui.pieceStateKey = key;
  ui.pieceButtons.forEach((button, id) => {
    const part = PARTS[id];
    button.disabled = !replacing && atLimit;
    button.setAttribute('aria-selected', 'false');
    if (!replacing && atLimit) button.title = `${part.description} Track is at the piece limit.`;
    else button.title = part.description;
  });
}

function renderTimeline() {
  const el = $('timeline');
  if (!el) return;
  const key = `${trackKey()}|${state.selectedPartIndex ?? 'none'}`;
  if (ui.timelineKey === key) return;
  ui.timelineKey = key;
  el.replaceChildren();

  state.track.forEach((id, index) => {
    const part = PARTS[id];
    const li = document.createElement('li');
    li.dataset.index = String(index);
    li.classList.toggle('selected', index === state.selectedPartIndex);
    li.setAttribute('aria-selected', index === state.selectedPartIndex ? 'true' : 'false');

    const select = document.createElement('button');
    select.type = 'button';
    select.dataset.selectIndex = String(index);
    select.textContent = `${index + 1}. ${part?.label || id}`;
    select.setAttribute('aria-label', `Select step ${index + 1}, ${part?.label || id}`);
    select.setAttribute('aria-pressed', index === state.selectedPartIndex ? 'true' : 'false');
    li.appendChild(select);

    if (index > 0) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.dataset.action = 'remove';
      remove.dataset.index = String(index);
      remove.textContent = '×';
      remove.setAttribute('aria-label', `Remove step ${index + 1}, ${part?.label || id}`);
      remove.style.cssText = 'width:auto;flex:0 0 auto;margin-left:6px;padding:0 5px;border-radius:6px;';
      li.appendChild(remove);
    }
    el.appendChild(li);
  });
  el.scrollTop = el.scrollHeight;
}

function ensureFacilityPalette() {
  const el = $('facility-palette');
  if (!el) return false;
  if (ui.facilityButtons.size === Object.keys(FACILITIES).length && el.children.length === ui.facilityButtons.size) return true;
  el.replaceChildren();
  ui.facilityButtons.clear();
  Object.entries(FACILITIES).forEach(([type, facility]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.facility = type;
    button.textContent = `${facility.label} · ${facility.cost} €`;
    button.title = facility.description;
    button.setAttribute('aria-label', `${facility.label}, costs ${facility.cost} euros. ${facility.description}`);
    button.addEventListener('click', () => {
      state.facilityType = type;
      setWorkspaceMode('park', { render: false });
      renderAll();
      status(`Place ${facility.label}. Click the park model or press Enter on it.`);
    });
    ui.facilityButtons.set(type, button);
    el.appendChild(button);
  });
  return true;
}

function renderFacilityPalette() {
  if (!ensureFacilityPalette()) return;
  if (ui.facilityStateKey === state.facilityType) return;
  ui.facilityStateKey = state.facilityType;
  ui.facilityButtons.forEach((button, type) => {
    const selected = state.facilityType === type;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-selected', selected ? 'true' : 'false');
    button.setAttribute('aria-pressed', selected ? 'true' : 'false');
  });
}


function ensureRuntimeLayout() {
  if (document.getElementById('gravity-park-runtime-style')) return;
  const style = document.createElement('style');
  style.id = 'gravity-park-runtime-style';
  style.textContent = `
    .panel--builder > .timeline {
      flex: 0 0 auto;
      padding: 7px 10px 9px;
      border-top: 1px solid rgb(var(--ink-rgb) / 0.12);
      background: rgb(var(--paper-rgb) / 0.72);
    }
    .panel--builder > .timeline .section-head { margin-bottom: 4px; }
    .panel--builder .panel__body { gap: 8px; padding: 8px 10px 10px; }
    .panel--builder .field { gap: 3px; }
    .panel--builder .field__input { min-height: 32px; font-size: 0.92rem; }
    .panel--builder .budget { padding: 6px 8px 7px; }
    .panel--builder .budget__head { margin-bottom: 4px; }
    .panel--builder .budget__note { margin-top: 4px; font-size: 0.65rem; line-height: 1.25; }
    .panel--builder #pieces { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; }
    .panel--builder #pieces > button[data-part] {
      min-height: 34px;
      padding: 5px 4px;
      gap: 4px;
      border-radius: 9px;
      font-size: 0.61rem;
      line-height: 1.12;
    }
    .panel--builder #pieces > button[data-part]::before { display: none; }
    .panel--builder #pieces > button[data-part] .part-icon {
      width: 16px;
      height: 16px;
      flex: 0 0 auto;
      color: var(--vermilion);
    }
    .panel--builder #pieces > button[data-part][aria-selected="true"] .part-icon,
    .panel--builder #pieces > button[data-part].selected .part-icon {
      color: var(--cream);
    }
    .panel--builder #pieces > button[data-part] .part-label {
      min-width: 0;
      overflow-wrap: anywhere;
    }
  `;
  document.head.appendChild(style);
}

function dockTimeline() {
  const panel = document.querySelector('.panel--builder');
  const section = panel?.querySelector('.panel__body > .timeline');
  if (panel && section) panel.appendChild(section);
}

function metricValue(key, summary) {
  if (!summary) return '—';
  const value = summary[key];
  if (!Number.isFinite(value)) return '—';
  if (key === 'duration' || key === 'airtime') return value.toFixed(2);
  if (key === 'maxSpeed') return value.toFixed(1);
  if (key === 'minG' || key === 'maxG' || key === 'maxLateralG') return value.toFixed(2);
  if (key === 'energyKWh') return value.toFixed(3);
  return value.toFixed(1);
}

function renderSummary() {
  const summary = state.rideSummary;
  const metricsKey = `${state.rideVersion}|${state.rideStatus || 'none'}`;
  if (ui.summaryMetricsKey !== metricsKey) {
    ui.summaryMetricsKey = metricsKey;
    document.querySelectorAll('[data-metric]').forEach((el) => {
      setText(el, metricValue(el.dataset.metric, summary));
    });
  }
  const caption = state.rideSamples
    ? `${formatNumber(state.playbackTime, 2)} s · Scrub by click, drag, or arrow keys.`
    : 'Run a test to see vertical and lateral G along the track.';
  if (ui.chartCaption !== caption) {
    ui.chartCaption = caption;
    setText($('chart-caption'), caption);
  }
}

function renderParkDetails() {
  const ledger = state.park.ledger || {};
  const key = [
    ledger.revenue,
    ledger.energy,
    ledger.maintenance,
    ledger.other,
    ledger.profit,
    state.park.wear,
    state.park.message,
  ].join('|');
  if (ui.parkDetailsKey === key) return;
  ui.parkDetailsKey = key;
  document.querySelectorAll('[data-ledger]').forEach((el) => {
    setText(el, formatMoney(Number.isFinite(ledger[el.dataset.ledger]) ? ledger[el.dataset.ledger] : 0));
  });
  document.querySelectorAll('[data-wear]').forEach((el) => {
    setText(el, `${formatNumber(state.park.wear, 1)}%`);
  });
  const empty = document.querySelector('#park-details .empty');
  setText(empty, state.park.message || 'Open the park to see today\'s numbers.');
}

function renderScenario() {
  const el = document.querySelector('[data-scenario]');
  if (!el) return;
  let scenario = state.park.scenario;
  const summary = testedSummary();
  const scenarioInputKey = `${state.rideVersion}|${state.park.scenario?.id}|${state.park.scenario?.status}|${state.park.open}|${state.park.guests}|${state.park.cash}|${state.park.reputation}`;
  if (ui.scenarioKey === scenarioInputKey) return;
  ui.scenarioKey = scenarioInputKey;
  try {
    const progress = scenarioProgress(state.park, summary);
    scenario = progress?.scenario || scenario;
  } catch {}
  if (!scenario) {
    setText(el, 'Complete a tested ride to open your park.');
    return;
  }
  const completed = Array.isArray(scenario.completed) ? scenario.completed.length : 0;
  const detail = scenario.status || scenario.description || 'Keep building your park.';
  setText(el, `${scenario.name || 'Scenario'}: ${detail} Completed ${completed} of 3 goals.`);
}

function renderControls() {
  const key = [
    state.historyIndex,
    state.history.length,
    state.track.length,
    state.park.open,
    state.animating,
    state.rideVersion,
    state.park.price,
  ].join('|');
  if (ui.controlsKey === key) return;
  ui.controlsKey = key;
  const undoButton = document.querySelector('[data-action="undo"]');
  if (undoButton) undoButton.disabled = state.historyIndex <= 0;
  const redoButton = document.querySelector('[data-action="redo"]');
  if (redoButton) redoButton.disabled = state.historyIndex >= state.history.length - 1;
  const clearButton = document.querySelector('[data-action="clear"]');
  if (clearButton) clearButton.disabled = state.track.length <= 1;

  const openButton = document.querySelector('[data-action="open"]');
  if (openButton) {
    const label = state.park.open ? 'Close park' : 'Open park';
    const span = openButton.querySelector('span');
    setText(span, label);
    openButton.setAttribute('aria-label', label);
  }

  const pauseButton = document.querySelector('[data-action="pause"]');
  if (pauseButton) {
    const label = state.animating ? 'Pause playback' : 'Play playback';
    const icon = state.animating ? '#icon-pause' : '#icon-test';
    pauseButton.disabled = !state.rideSamples?.length;
    pauseButton.setAttribute('aria-label', label);
    pauseButton.title = label;
    pauseButton.querySelector('use')?.setAttribute('href', icon);
    const sr = pauseButton.querySelector('.sr-only');
    setText(sr, label);
  }

  const price = $('price');
  if (price && document.activeElement !== price && Number(price.value) !== state.park.price) {
    price.value = String(state.park.price);
  }
  setText($('price-value'), formatNumber(state.park.price, 0));
}

function parkVisualKey() {
  const facilities = Array.isArray(state.park.facilities)
    ? state.park.facilities.map((f) => `${f.type}:${f.x}:${f.z}`).join(',')
    : '';
  return [
    state.park.open ? 1 : 0,
    state.park.guests,
    state.park.wear,
    state.park.reputation,
    facilities,
  ].join(';');
}

function renderScene(force) {
  if (!state.renderer) return;
  const samples = getGeometrySamples();
  const key = [
    trackKey(),
    state.rideVersion,
    state.progress ?? 'none',
    state.mode,
    state.selectedPartIndex ?? 'none',
    parkVisualKey(),
  ].join('|');
  if (!force && ui.sceneKey === key) return;
  ui.sceneKey = key;
  state.renderer.draw({
    samples,
    rideSamples: state.rideSamples,
    progress: state.progress,
    park: state.park,
    mode: state.mode,
    selected: state.selectedPartIndex,
  });
}

function renderChart() {
  if (!state.chart) return;
  const key = `${state.rideVersion}|${state.progress ?? 'none'}|${state.rideSamples?.length || 0}`;
  if (ui.chartKey === key) return;
  ui.chartKey = key;
  state.chart.draw(state.rideSamples || [], state.progress);
}

function createFallbackRenderer(canvas) {
  const ctx = canvas.getContext?.('2d') || null;
  let zoomLevel = 1;
  let transform = { cx: 0, cy: 0, scale: 8 };
  const project = (x, z, y = 0) => ({
    x: transform.cx + (x - z) * 0.8660254 * transform.scale,
    y: transform.cy + (x + z) * 0.5 * transform.scale - y * transform.scale,
  });

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    return { width, height, dpr };
  }

  return {
    draw(view) {
      if (!ctx) return;
      const { width, height, dpr } = resize();
      const samples = Array.isArray(view.samples) ? view.samples : [];
      const extent = samples.reduce((m, s) => Math.max(m, Math.abs(s.x), Math.abs(s.z)), 30);
      const scale = Math.min(width, height) / Math.max(90, extent * 2.4) * zoomLevel;
      transform = { cx: width * 0.5, cy: height * 0.24, scale };
      ctx.clearRect(0, 0, width, height);
      ctx.save();
      ctx.lineWidth = Math.max(1, dpr);
      ctx.strokeStyle = 'rgba(23,57,45,0.16)';
      for (let g = -40; g <= 40; g += 10) {
        const a = project(g, -40);
        const b = project(g, 40);
        const c = project(-40, g);
        const d = project(40, g);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.moveTo(c.x, c.y);
        ctx.lineTo(d.x, d.y);
        ctx.stroke();
      }
      if (samples.length > 1) {
        ctx.lineWidth = Math.max(2, 3 * dpr);
        ctx.strokeStyle = '#d95938';
        ctx.beginPath();
        samples.forEach((sample, index) => {
          const p = project(sample.x, sample.z, sample.y);
          if (index === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.stroke();
      }
      if (Array.isArray(view.park?.facilities)) {
        view.park.facilities.forEach((facility) => {
          const p = project(facility.x, facility.z, 0);
          ctx.fillStyle = facility.type === 'path' ? '#8a9e65' : facility.type === 'snack' ? '#d95938' : '#2f7a6e';
          ctx.beginPath();
          ctx.arc(p.x, p.y, Math.max(3, 4 * dpr), 0, Math.PI * 2);
          ctx.fill();
        });
      }
      if (view.rideSamples && Number.isInteger(view.progress) && view.rideSamples[view.progress]) {
        const sample = view.rideSamples[view.progress];
        const p = project(sample.x, sample.z, sample.y);
        ctx.fillStyle = '#17392d';
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(4, 5 * dpr), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    },
    zoom(delta) {
      zoomLevel = Math.max(0.45, Math.min(3.5, zoomLevel * (delta > 0 ? 1.2 : 1 / 1.2)));
    },
    reset() {
      zoomLevel = 1;
    },
    pick(clientX, clientY) {
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const sx = (clientX - rect.left) * dpr;
      const sy = (clientY - rect.top) * dpr;
      const dx = (sx - transform.cx) / (0.8660254 * transform.scale);
      const dz = (sy - transform.cy) / (0.5 * transform.scale);
      return { x: (dx + dz) / 2, z: (dz - dx) / 2 };
    },
    destroy() {},
  };
}

function createFallbackChart(canvas) {
  const ctx = canvas.getContext?.('2d') || null;
  let series = [];
  function resize() {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    return { width, height, dpr };
  }
  function xFor(index, width) {
    if (series.length <= 1) return width * 0.5;
    return (index / (series.length - 1)) * width;
  }
  return {
    draw(samples, index) {
      series = Array.isArray(samples) ? samples : [];
      if (!ctx) return;
      const { width, height, dpr } = resize();
      ctx.clearRect(0, 0, width, height);
      const mid = height * 0.5;
      ctx.strokeStyle = 'rgba(23,57,45,0.35)';
      ctx.lineWidth = Math.max(1, dpr);
      ctx.beginPath();
      ctx.moveTo(0, mid);
      ctx.lineTo(width, mid);
      ctx.stroke();
      if (!series.length) return;
      const maxG = Math.max(2, ...series.map((s) => Math.max(Math.abs(s.verticalG || 0), Math.abs(s.lateralG || 0))));
      const scale = (height * 0.42) / maxG;
      const drawLine = (key, color) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1.4, 1.6 * dpr);
        ctx.beginPath();
        series.forEach((sample, i) => {
          const x = xFor(i, width);
          const y = mid - (sample[key] - 1) * scale;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
      };
      drawLine('verticalG', '#d95938');
      drawLine('lateralG', '#2f7a6e');
      if (Number.isInteger(index) && series[index]) {
        const x = xFor(index, width);
        ctx.strokeStyle = '#17392d';
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
    },
    pick(clientX) {
      const rect = canvas.getBoundingClientRect();
      if (!series.length || rect.width <= 0) return null;
      const fraction = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return Math.round(fraction * (series.length - 1));
    },
    destroy() {},
  };
}

async function setupViewModules() {
  const [renderModule, chartModule] = await Promise.all([
    import('./render.js').catch(() => null),
    import('./chart.js').catch(() => null),
  ]);
  if (state.canvas && !state.renderer) {
    const factory = typeof renderModule?.createRenderer === 'function' ? renderModule.createRenderer : createFallbackRenderer;
    state.renderer = factory(state.canvas);
  }
  if (state.telemetryCanvas && !state.chart) {
    const factory = typeof chartModule?.createChart === 'function' ? chartModule.createChart : createFallbackChart;
    state.chart = factory(state.telemetryCanvas);
  }
  renderAll();
}

function decodeSharedTrack(encoded) {
  let ids = decodeTrack(encoded);
  if (!ids && /^[sldhconbt]{1,64}$/.test(encoded)) {
    ids = decodeTrack(`1${encoded}`);
  }
  if (!ids) return null;
  const checked = validateCandidate(ids);
  return checked.ok ? { ids, samples: checked.samples } : null;
}

function applyUrlImport() {
  const params = new URLSearchParams(window.location.search);
  const encoded = params.get('track');
  if (!encoded) return;
  const shared = decodeSharedTrack(encoded);
  if (!shared) {
    state.sharedImport = false;
    status('The shared track link is invalid or unsupported.');
    return;
  }
  state.track = cloneTrack(shared.ids);
  state.selectedPartIndex = null;
  state.sharedImport = true;
  primeGeometry(state.track, shared.samples);
  invalidateRide();
  closeParkForEdit();
  try {
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete('track');
    window.history.replaceState(null, '', `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`);
  } catch {}
  status('Shared track imported. Your saved park is preserved; run a test or edit the track to keep this design locally.');
}

async function copyText(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;';
  document.body.appendChild(area);
  area.focus();
  area.select();
  area.setSelectionRange(0, area.value.length);
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  area.remove();
  return copied;
}

async function shareTrack() {
  if (!validateTrack(state.track)) {
    status('Only a valid track can be shared.');
    return;
  }
  const encoded = encodeTrack(state.track);
  if (!encoded) {
    status('Only a valid track can be shared.');
    return;
  }
  const url = new URL(window.location.href);
  url.searchParams.set('track', encoded);
  const link = url.toString();
  state.lastShareLink = link;
  const copied = await copyText(link);
  if (copied) status('Share link copied. It contains only the track; park state stays on this device.');
  else status(`Copy this share link: ${link}`);
}

function openHelp() {
  const dialog = $('help-dialog');
  if (dialog && typeof dialog.showModal === 'function' && !dialog.open) dialog.showModal();
}

function closeHelp() {
  const dialog = $('help-dialog');
  if (dialog && typeof dialog.close === 'function' && dialog.open) dialog.close();
}

function handleAction(action, button) {
  switch (action) {
    case 'test': runTest(); break;
    case 'undo': undo(); break;
    case 'redo': redo(); break;
    case 'clear': clearTrack(); break;
    case 'remove': removePartAt(Number(button?.dataset.index)); break;
    case 'share': void shareTrack(); break;
    case 'help': openHelp(); break;
    case 'open': operateRide(); break;
    case 'next-day': doAdvanceDay(); break;
    case 'maintain': doMaintain(); break;
    case 'zoom-in': state.renderer?.zoom(1); renderScene(true); break;
    case 'zoom-out': state.renderer?.zoom(-1); renderScene(true); break;
    case 'zoom-reset': state.renderer?.reset(); renderScene(true); break;
    case 'pause': toggleAnim(); break;
    case 'close-help': closeHelp(); break;
  }
}

function chartIndexFromEvent(event) {
  if (!state.rideSamples || !state.rideSamples.length) return null;
  let picked = null;
  try {
    picked = state.chart?.pick(event.clientX);
  } catch {
    picked = null;
  }
  if (typeof picked === 'number' && Number.isFinite(picked)) return picked;
  if (picked && Number.isFinite(picked.index)) return picked.index;
  const rect = state.telemetryCanvas?.getBoundingClientRect();
  if (!rect || rect.width <= 0) return null;
  const fraction = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
  return Math.round(fraction * (state.rideSamples.length - 1));
}

function scrubFromChartEvent(event) {
  const index = chartIndexFromEvent(event);
  if (index == null) return;
  scrubTo(index);
}

function onCanvasClick(event) {
  if (!state.renderer || state.mode !== 'park' || !state.facilityType) return;
  const point = state.renderer.pick(event.clientX, event.clientY);
  if (point) placeFacilityAt(Math.round(point.x), Math.round(point.z));
}

function onCanvasMove(event) {
  if (!state.renderer) return;
  const point = state.renderer.pick(event.clientX, event.clientY);
  if (point) state.hoverGrid = { x: point.x, z: point.z };
}

function onCanvasKey(event) {
  if ((event.key === 'Enter' || event.key === ' ') && state.facilityType) {
    event.preventDefault();
    placeFacilityAt(Math.round(state.hoverGrid.x), Math.round(state.hoverGrid.z));
  }
}

function onChartKey(event) {
  if (!state.rideSamples || !state.rideSamples.length) return;
  const large = event.shiftKey ? 10 : 1;
  if (event.key === 'ArrowLeft') {
    event.preventDefault();
    scrubBy(-large);
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
    scrubBy(large);
  } else if (event.key === 'Home') {
    event.preventDefault();
    scrubTo(0);
  } else if (event.key === 'End') {
    event.preventDefault();
    scrubTo(state.rideSamples.length - 1);
  } else if (event.key === 'PageUp') {
    event.preventDefault();
    scrubBy(-10);
  } else if (event.key === 'PageDown') {
    event.preventDefault();
    scrubBy(10);
  } else if (event.key === ' ') {
    event.preventDefault();
    toggleAnim();
  }
}

function onTimelineKey(event) {
  if (event.key !== 'Delete' && event.key !== 'Backspace') return;
  const button = event.target.closest?.('button[data-select-index]');
  const index = button ? Number(button.dataset.selectIndex) : state.selectedPartIndex;
  event.preventDefault();
  removePartAt(index);
}

function onGlobalKey(event) {
  const target = event.target;
  const editingText = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target?.isContentEditable;
  if (editingText) return;
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && key === 'z' && !event.shiftKey) {
    event.preventDefault();
    undo();
  } else if ((event.ctrlKey || event.metaKey) && (key === 'y' || (key === 'z' && event.shiftKey))) {
    event.preventDefault();
    redo();
  }
}

function wireControls() {
  document.addEventListener('click', (event) => {
    const button = event.target.closest?.('button[data-action]');
    if (!button || button.disabled) return;
    handleAction(button.dataset.action, button);
  });

  document.querySelectorAll('#tab-bar button[data-tab]').forEach((button) => {
    button.addEventListener('click', () => setWorkspaceMode(button.dataset.tab));
  });

  const rideName = $('ride-name');
  if (rideName) {
    if (!state.name) state.name = rideName.value;
    rideName.addEventListener('input', (event) => {
      state.name = event.target.value;
      renderAll();
      autosave();
    });
  }

  document.querySelectorAll('input[name="price"], [data-price]').forEach((input) => {
    input.addEventListener('input', (event) => setPriceValue(event.target.value));
  });

  const timeline = $('timeline');
  if (timeline) {
    timeline.addEventListener('click', (event) => {
      const select = event.target.closest?.('button[data-select-index]');
      if (select) {
        toggleSelectPart(Number(select.dataset.selectIndex));
        return;
      }
      if (event.target.closest?.('button[data-action="remove"]')) return;
      const item = event.target.closest?.('li[data-index]');
      if (item) toggleSelectPart(Number(item.dataset.index));
    });
    timeline.addEventListener('keydown', onTimelineKey);
  }

  if (state.canvas) {
    state.canvas.addEventListener('click', onCanvasClick);
    state.canvas.addEventListener('pointermove', onCanvasMove);
    state.canvas.addEventListener('mousemove', onCanvasMove);
    state.canvas.addEventListener('keydown', onCanvasKey);
  }

  if (state.telemetryCanvas) {
    state.telemetryCanvas.addEventListener('click', scrubFromChartEvent);
    state.telemetryCanvas.addEventListener('pointerdown', (event) => {
      state.telemetryCanvas.focus();
      scrubFromChartEvent(event);
    });
    state.telemetryCanvas.addEventListener('pointermove', (event) => {
      if (event.buttons || event.pointerType === 'mouse') scrubFromChartEvent(event);
    });
    state.telemetryCanvas.addEventListener('mousemove', scrubFromChartEvent);
    state.telemetryCanvas.addEventListener('keydown', onChartKey);
  }

  document.addEventListener('keydown', onGlobalKey);
}

function loadSavedState() {
  const saved = loadPark();
  if (!saved) return false;
  if (saved.park && typeof saved.park === 'object') state.park = saved.park;
  if (Array.isArray(saved.track) && saved.track.length) state.track = cloneTrack(saved.track);
  if (typeof saved.name === 'string' && saved.name) state.name = saved.name;
  return true;
}

function init() {
  ensureRuntimeLayout();
  dockTimeline();
  state.canvas = $('park-canvas');
  state.telemetryCanvas = $('telemetry-canvas');
  if (state.canvas) state.canvas.setAttribute('tabindex', '0');
  if (state.telemetryCanvas) state.telemetryCanvas.setAttribute('tabindex', '0');

  loadSavedState();
  applyUrlImport();
  resetHistory();
  wireControls();
  recoverTestedRide();
  setWorkspaceMode(state.mode, { render: false });
  renderAll();
  void setupViewModules();

}


window.__gravityPark = state;

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
