import { PARTS, STARTER_TRACK, MAX_PARTS, validateTrack, buildTrack, getCircuitStatus } from './track.js';
import { auditClearance } from './clearance.js';
import { ride } from './physics.js';
import { DEMOLITION_SALVAGE, FACILITIES, PARK_GRID_LIMIT, createPark, placeFacility, removeFacility, setPrice, maintain, operate, advanceDay, scenarioProgress, connectedPathSet, isFacilityConnected, normalizePark, estimateGridFee, SCENARIOS, rideSafetyExplanation, settleTrackDelta } from './park.js';
import { createCrowd, updateCrowdAmenities } from './guests.js';
import { savePark, loadPark, encodeTrack, decodeTrack } from './save.js';
import { createRenderer } from './render.js';
import { createChart } from './chart.js';

const $ = (id) => document.getElementById(id);
const PLAYBACK_SPEED = 4;
const MONEY_EPSILON = 0.000001;
const CANVAS_LABEL_IDLE = 'Isometric park model. Drag to pan. Use +, -, 0, arrow keys, or F to inspect.';
const TERMINAL_SPEED_LIMIT = 3;
const TERMINAL_SPEED_TOLERANCE = 1e-6;
const AIRTIME_SCENARIO = SCENARIOS.find(({ id }) => id === 'airtime-goal');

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
  crowd: null,
  crowdAnimTimer: null,
  canvasInView: true,
  canvas: null,
  telemetryCanvas: null,
  testedTrackKey: null,
  clearanceAudit: null,
  rideVersion: 0,
  sharedImport: false,
  paidTrack: [...STARTER_TRACK],
  lastShareLink: null,
  cameraDrag: null,
  suppressCanvasClick: false,
};

const ui = {
  pieceButtons: new Map(),
  facilityButtons: new Map(),
  geometryKey: null,
  geometrySamples: [],
  timelineKey: null,
  sceneKey: null,
  chartKey: null,
  chartA11yKey: null,
  topbarKey: null,
  budgetKey: null,
  pieceStateKey: null,
  facilityStateKey: null,
  summaryMetricsKey: null,
  chartCaption: null,
  parkDetailsKey: null,
  scenarioKey: null,
  gridEstimateKey: null,
  controlsKey: null,
  facilityNoticeKey: null,
};

let chartPointerId = null;

function cloneTrack(track) {
  return track.slice();
}

function rebuildCrowd() {
  if (!state.park || !state.park.open || !(state.park.guests > 0)) {
    state.crowd = null;
    stopCrowdRaf();
    return;
  }
  try {
    state.crowd = createCrowd({
      count: state.park.guests,
      connectedPaths: connectedPathSet(state.park.facilities),
      facilities: state.park.facilities,
      seed: state.park.day,
      cohortCounts: state.park.cohortCounts,
    });
  } catch {
    state.crowd = null;
    stopCrowdRaf();
  }
}

function prefersReducedMotion() {
  try {
    return !!(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

function crowdMotionAllowed() {
  if (prefersReducedMotion()) return false;
  return state.canvasInView && document.visibilityState === 'visible';
}

function crowdRafActive() {
  return !state.animating && state.park?.open && state.crowd?.count > 0 && crowdMotionAllowed();
}

function startCrowdRaf() {
  if (state.crowdAnimTimer) return;
  if (!crowdRafActive()) return;
  const step = () => {
    if (!crowdRafActive()) {
      state.crowdAnimTimer = null;
      return;
    }
    renderScene(true);
    state.crowdAnimTimer = requestAnimationFrame(step);
  };
  state.crowdAnimTimer = requestAnimationFrame(step);
}

function stopCrowdRaf() {
  if (state.crowdAnimTimer) {
    cancelAnimationFrame(state.crowdAnimTimer);
    state.crowdAnimTimer = null;
  }
}

function syncCrowdRaf() {
  if (crowdRafActive()) startCrowdRaf();
  else stopCrowdRaf();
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

function terminalRouteIssue(samples) {
  if (!Array.isArray(samples) || samples.length === 0) {
    return 'the tested route produced no ride samples';
  }
  if (!samples.some((sample) => sample.part !== 'station')) {
    return 'the route needs at least one ride element besides stations';
  }
  const last = samples.at(-1);
  if (last.part !== 'station') {
    return 'the route must end at a station';
  }
  if (!Number.isFinite(last.speed)) {
    return 'the test did not measure a terminal speed';
  }
  if (last.speed > TERMINAL_SPEED_LIMIT + TERMINAL_SPEED_TOLERANCE) {
    return `the train must finish at ${TERMINAL_SPEED_LIMIT} m/s or less (measured ${last.speed.toFixed(2)} m/s)`;
  }
  return null;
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

function closeParkForEdit() {
  if (state.park.open) {
    state.park = {
      ...state.park,
      open: false,
      message: 'Park closed because the track design changed.',
    };
  }
  state.crowd = null;
  stopCrowdRaf();
}

function invalidateRide() {
  stopAnim();
  state.rideSamples = null;
  state.rideStatus = null;
  state.rideSummary = null;
  state.progress = null;
  state.playbackTime = 0;
  state.testedTrackKey = null;
  state.clearanceAudit = null;
  state.rideVersion += 1;
}

function commitTrackEdit(nextTrack, action, paidMessage = `${action}.`) {
  const next = cloneTrack(nextTrack);
  const checked = validateCandidate(next);
  if (!checked.ok) {
    status(checked.reason);
    return false;
  }

  const adoptingShared = state.sharedImport;
  const baselineTrack = adoptingShared ? (state.paidTrack || state.track) : state.track;
  const delta = trackCost(next) - trackCost(baselineTrack);
  const settled = settleTrackDelta(state.park, delta);
  if (!settled) {
    status(`Not enough cash for this change. Need ${formatMoney(delta)}.`);
    return false;
  }

  if (adoptingShared) resetHistory(baselineTrack);

  state.park = settled;
  closeParkForEdit();
  invalidateRide();

  state.track = next;
  primeGeometry(state.track, checked.samples);
  state.history = state.history.slice(0, state.historyIndex + 1);
  state.history.push({ track: cloneTrack(state.track), delta });
  state.historyIndex = state.history.length - 1;
  state.selectedPartIndex = null;
  state.paidTrack = cloneTrack(state.track);
  state.sharedImport = false;

  renderAll();
  autosave();
  if (adoptingShared) {
    const receipt = delta > MONEY_EPSILON
      ? `${formatMoney(delta)} charged.`
      : delta < -MONEY_EPSILON ? `${formatMoney(-delta)} refunded.` : 'No construction cost difference.';
    status(`Shared design adopted. ${action}. ${receipt}`);
  } else {
    status(paidMessage);
  }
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
    status('The route already ends at a station. Remove or replace that station before adding pieces.');
    return;
  }
  const next = state.track.concat(partId);
  const action = `${part.label} added`;
  commitTrackEdit(next, action, `${action} for ${formatMoney(part.cost)}.`);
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
  commitTrackEdit(next, `${part.label} replaced step ${index + 1}`);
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
  const action = `${PARTS[removed]?.label || removed} removed`;
  commitTrackEdit(next, action, `${action}; ${formatMoney(PARTS[removed]?.cost || 0)} refunded.`);
}

function clearTrack() {
  if (state.track.length <= 1) {
    status('The track is already down to its initial station.');
    return;
  }
  const refund = trackCost(state.track) - (PARTS[state.track[0]]?.cost || 0);
  commitTrackEdit(['station'], 'Track cleared', `Track cleared. ${formatMoney(refund)} refunded.`);
}

function moveHistory(direction) {
  const targetIndex = state.historyIndex + direction;
  if (targetIndex < 0 || targetIndex >= state.history.length) return;
  const target = historyTrack(targetIndex);
  if (!target || !validateTrack(target)) return;

  const delta = direction < 0 ? -historyDelta(state.historyIndex) : historyDelta(targetIndex);
  const settled = settleTrackDelta(state.park, delta);
  if (!settled) {
    status(`Not enough cash to ${direction < 0 ? 'undo' : 'redo'} this construction cost.`);
    return;
  }

  state.park = settled;
  closeParkForEdit();
  invalidateRide();
  state.historyIndex = targetIndex;
  state.track = cloneTrack(target);
  state.selectedPartIndex = null;
  ui.geometryKey = null;
  if (state.sharedImport && Array.isArray(state.paidTrack) && target && target.join('|') === state.paidTrack.join('|')) {
    state.sharedImport = false;
    state.paidTrack = cloneTrack(target);
  }
  if (!state.sharedImport) state.paidTrack = cloneTrack(state.track);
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

function auditTrackSamples(samples) {
  let audit;
  try {
    audit = auditClearance(samples, { closed: getCircuitStatus(samples).closed, includeDetails: false });
  } catch {
    const detail = 'Rail clearance could not be checked.';
    return { ok: false, detail, reason: detail };
  }
  if (audit.ok) return { ok: true };
  const listedParts = audit.implicatedParts.slice(0, 6).map((part) => `#${part + 1}`);
  const remaining = audit.implicatedParts.length - listedParts.length;
  const parts = `${listedParts.join(', ')}${remaining ? ` +${remaining}` : ''}`;
  const where = parts ? ` between parts ${parts}` : '';
  const gap = `${audit.minDistance.toFixed(3)} m`;
  const detail = `Rail clearance conflict${where}: ${gap} apart (need ${audit.clearance.toFixed(1)} m).`;
  return {
    ok: false,
    parts,
    reason: `${detail} Adjust nearby pieces before opening.`,
    detail,
    closest: audit.closest,
  };
}

function testedOpeningIssue(result, clearance) {
  if (result.status !== 'complete') return 'The tested ride did not complete.';
  const terminalIssue = terminalRouteIssue(result.samples);
  if (terminalIssue) return `The tested route cannot open the park: ${terminalIssue}.`;
  if (!clearance.ok) return clearance.reason;
  return rideSafetyExplanation(result.summary, result.samples);
}

function rejectOpenPark(issue) {
  const message = `Park closed. ${issue}`;
  state.park = { ...state.park, open: false, message };
  state.crowd = null;
  stopCrowdRaf();
  return message;
}

function updateParkAfterTest(summary, issue) {
  if (summary && !state.sharedImport) {
    const park = issue ? { ...state.park, open: false } : state.park;
    state.park = scenarioProgress(park, summary);
  }
  return issue ? rejectOpenPark(issue) : null;
}

function runTest() {
  const checked = validateCandidate(state.track);
  if (!checked.ok) {
    status(checked.reason);
    return;
  }
  const result = ride(checked.samples, {});
  const clearance = auditTrackSamples(checked.samples);
  stopAnim();
  state.rideSamples = result.samples;
  state.rideStatus = result.status;
  state.rideSummary = result.summary;
  state.testedTrackKey = trackKey();
  state.clearanceAudit = clearance;
  state.rideVersion += 1;
  state.progress = result.samples.length ? 0 : null;
  state.playbackTime = result.samples[0]?.time || 0;
  primeGeometry(state.track, checked.samples);
  const openingIssue = testedOpeningIssue(result, clearance);
  const closingIssue = state.park.open && !state.sharedImport ? openingIssue : null;
  const closure = updateParkAfterTest(result.summary, closingIssue);
  setWorkspaceMode('test', { render: false });
  renderAll();
  const completedRideIssue = result.status === 'complete' ? openingIssue : null;
  const detail = closure || (clearance.ok ? completedRideIssue : clearance.detail);
  status(`Test ride: ${result.status}.${detail ? ` ${detail}` : ''}`);
  if (!state.sharedImport) autosave();
}

function recoverTestedRide(preserveStatus = false) {
  if (!state.park.open) return;
  const checked = validateCandidate(state.track);
  if (!checked.ok) {
    status(rejectOpenPark('The saved track is invalid.'));
    autosave();
    return;
  }
  const result = ride(checked.samples, {});
  const clearance = auditTrackSamples(checked.samples);
  state.rideSamples = result.samples;
  state.rideStatus = result.status;
  state.rideSummary = result.summary;
  state.testedTrackKey = trackKey();
  state.clearanceAudit = clearance;
  state.rideVersion += 1;
  state.progress = result.samples.length ? 0 : null;
  state.playbackTime = result.samples[0]?.time || 0;
  primeGeometry(state.track, checked.samples);
  const issue = testedOpeningIssue(result, clearance);
  const closure = updateParkAfterTest(result.summary, issue);
  if (closure) {
    status(closure);
    autosave();
  } else if (!preserveStatus) {
    status('Saved park restored. The park is open.');
  }
}

function stopAnim(render = false) {
  state.animating = false;
  if (state.animTimer) {
    cancelAnimationFrame(state.animTimer);
    state.animTimer = null;
  }
  if (render) renderAll();
  syncCrowdRaf();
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
  state.animating = true;
  state.animTimer = requestAnimationFrame(step);
  syncCrowdRaf();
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
  const terminalIssue = terminalRouteIssue(state.rideSamples);
  if (terminalIssue) {
    status(`Cannot open: ${terminalIssue}.`);
    return;
  }
  if (state.testedTrackKey !== trackKey() || !state.clearanceAudit) {
    status('Run a test ride before opening. Clearance must be checked on the tested track.');
    return;
  }
  if (!state.clearanceAudit.ok) {
    status(state.clearanceAudit.reason);
    return;
  }

  if (state.sharedImport) {
    const delta = trackCost(state.track) - trackCost(state.paidTrack || state.track);
    const candidatePark = settleTrackDelta(state.park, delta);
    if (!candidatePark) {
      status(`Not enough cash to keep this shared design. Need ${formatMoney(delta)}.`);
      return;
    }
    const result = operate(candidatePark, summary, state.rideSamples);
    if (!result || !result.open) {
      if (result?.message) status(result.message);
      return;
    }
    resetHistory(state.paidTrack || state.track);
    state.history = state.history.slice(0, state.historyIndex + 1);
    state.history.push({ track: cloneTrack(state.track), delta });
    state.historyIndex = state.history.length - 1;
    state.paidTrack = cloneTrack(state.track);
    state.sharedImport = false;
    state.park = result;
    rebuildCrowd();
    syncCrowdRaf();
    renderAll();
    autosave();
    if (result.message) status(result.message);
    return;
  }

  const res = operate(state.park, summary, state.rideSamples);
  if (res) state.park = res;
  if (res?.message) status(res.message);
  rebuildCrowd();
  renderAll();
  syncCrowdRaf();
  autosave();
}

function connectedPathsChanged(oldFacilities, newPaths) {
  const oldPaths = connectedPathSet(oldFacilities);
  if (newPaths.size !== oldPaths.size) return true;
  for (const node of newPaths) {
    if (!oldPaths.has(node)) return true;
  }
  return false;
}

function syncCrowdAfterFacilityChange(oldPark, changed) {
  if (!changed) return;
  if (state.park.open && state.park.guests > 0) {
    const facilities = state.park.facilities;
    const connectedPaths = connectedPathSet(facilities);
    if (!state.crowd || connectedPathsChanged(oldPark.facilities, connectedPaths)) rebuildCrowd();
    else updateCrowdAmenities(state.crowd, { connectedPaths, facilities });
  } else {
    state.crowd = null;
    stopCrowdRaf();
  }
}

function applyFacilityToolAt(x, z) {
  if (state.sharedImport) {
    status('Adopt the shared design before changing facilities.');
    return;
  }
  if (!state.facilityType) {
    status('Choose a facility first.');
    return;
  }
  const oldPark = state.park;
  const res = state.facilityType === 'demolish'
    ? removeFacility(state.park, x, z)
    : placeFacility(state.park, state.facilityType, x, z);
  if (res) state.park = res;
  if (res?.message) status(res.message);

  const oldCount = Array.isArray(oldPark.facilities) ? oldPark.facilities.length : 0;
  const newCount = Array.isArray(state.park.facilities) ? state.park.facilities.length : 0;
  const changed = newCount !== oldCount;
  syncCrowdAfterFacilityChange(oldPark, changed);

  renderAll();
  syncCrowdRaf();
  autosave();
  syncPlacementFeedback(false);
}

function setPriceValue(price) {
  if (state.sharedImport) {
    const input = $('price');
    if (input) input.value = String(state.park.price);
    status('Adopt the shared design before changing the ticket price.');
    renderAll();
    return;
  }
  const res = setPrice(state.park, Number(price));
  if (res) state.park = res;
  if (res?.message) status(res.message);
  renderAll();
  autosave();
}

function doMaintain() {
  if (state.sharedImport) {
    status('Adopt the shared design before maintaining the park.');
    return;
  }
  const res = maintain(state.park);
  if (res) state.park = res;
  if (res?.message) status(res.message);
  renderAll();
  autosave();
}

function doAdvanceDay() {
  if (state.sharedImport) {
    status('Adopt the shared design before advancing the park day.');
    return;
  }
  const res = advanceDay(state.park, testedSummary());
  if (res) state.park = res;
  if (res?.message) status(res.message);
  rebuildCrowd();
  renderAll();
  syncCrowdRaf();
  autosave();
}

function setWorkspaceMode(mode, options = {}) {
  state.mode = mode;
  const ws = $('workspace');
  if (ws && ws.getAttribute('data-mode') !== mode) ws.setAttribute('data-mode', mode);
  if (ws) ws.setAttribute('aria-labelledby', `tab-${mode}`);
  document.querySelectorAll('#tab-bar button[data-tab]').forEach((button) => {
    const active = button.dataset.tab === mode;
    button.setAttribute('aria-selected', active ? 'true' : 'false');
    button.tabIndex = active ? 0 : -1;
  });
  syncPlacementFeedback(false);
  if (options.render !== false) renderAll();
  syncCrowdRaf();
}

const SAVE_WARNING = "Park changes couldn't be saved. Keep this tab open, check browser storage, then make another change to retry.";
let lastStatusMessage;
let saveFailed = false;

function status(message) {
  lastStatusMessage = message;
  const text = saveFailed && !state.sharedImport ? `${message} ${SAVE_WARNING}`.trim() : message;
  setText($('status'), text);
}

function autosave() {
  if (state.sharedImport) return false;
  let saved = false;
  try {
    saved = savePark({ park: state.park, track: state.track, name: state.name });
  } catch {}
  const failed = !saved;
  if (saveFailed !== failed) {
    saveFailed = failed;
    status(lastStatusMessage ?? $('status')?.textContent ?? '');
  }
  return saved;
}

function renderAll() {
  renderTopbar();
  renderBudget();
  renderPiecePalette();
  renderTimeline();
  renderFacilityPalette();
  renderFacilityNotice();
  renderSummary();
  renderParkDetails();
  renderScenario();
  renderGridEstimate();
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
  renderRouteReadout();
}

function terminalStationSpan(samples, ids) {
  if (!Array.isArray(samples) || samples.length < 2 || !Array.isArray(ids) || ids.length < 2) return null;
  if (ids[ids.length - 1] !== 'station') return null;
  const lastPartIndex = ids.length - 1;
  let first = -1;
  for (let i = 0; i < samples.length; i += 1) {
    if (samples[i]?.partIndex === lastPartIndex) { first = i; break; }
  }
  if (first <= 0) return null;
  const end = samples[samples.length - 1];
  if (end?.partIndex !== lastPartIndex) return null;
  const span = end.s - samples[first - 1].s;
  return Number.isFinite(span) ? span : null;
}

function renderRouteReadout() {
  const el = $('route-readout');
  if (!el) return;
  const samples = getGeometrySamples();
  if (!Array.isArray(samples) || samples.length < 2) {
    setText(el, 'Route unavailable.');
    return;
  }
  const total = samples[samples.length - 1].s;
  const span = terminalStationSpan(samples, state.track);
  const closed = getCircuitStatus(samples).closed;
  let text;
  if (closed) {
    const station = span == null ? '' : ` · ${span.toFixed(0)} m return station`;
    text = `Joined circuit · ${total.toFixed(0)} m${station}`;
  } else if (span != null) {
    text = `One-way route · ${total.toFixed(0)} m · ${span.toFixed(0)} m terminal station`;
  } else {
    text = `Open route · ${total.toFixed(0)} m · terminal station missing`;
  }
  setText(el, text);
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
  const focused = document.activeElement;
  const focusedRow = el.contains(focused) ? focused.closest('li[data-index]') : null;
  const scrollTop = el.scrollTop;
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
  if (!focusedRow) {
    el.scrollTop = el.scrollHeight;
    return;
  }
  const index = Math.min(Number(focusedRow.dataset.index), state.track.length - 1);
  const selector = focused.dataset.action === 'remove' && index > 0
    ? `button[data-action="remove"][data-index="${index}"]`
    : `button[data-select-index="${index}"]`;
  el.scrollTop = scrollTop;
  el.querySelector(selector)?.focus();
}

function facilityToolMeta(type) {
  if (type === 'demolish') {
    const percent = DEMOLITION_SALVAGE * 100;
    return {
      label: 'Demolish',
      costText: `${percent}% salvage`,
      description: `Remove a placed facility and recover ${percent}% of its build cost. The entrance walkway is protected.`,
      aria: `Demolish facility. Remove a placed facility and recover ${percent} percent of its build cost. The entrance walkway is protected.`,
    };
  }
  const facility = FACILITIES[type];
  if (!facility) return null;
  return {
    label: facility.label,
    costText: `${facility.cost} €`,
    description: facility.description,
    aria: `${facility.label}, costs ${facility.cost} euros. ${facility.description}`,
  };
}

function facilityPaletteTypes() {
  return [...Object.keys(FACILITIES), 'demolish'];
}

function ensureFacilityPalette() {
  const el = $('facility-palette');
  if (!el) return false;
  const types = facilityPaletteTypes();
  if (ui.facilityButtons.size === types.length && el.children.length === ui.facilityButtons.size) return true;
  el.replaceChildren();
  ui.facilityButtons.clear();
  types.forEach((type) => {
    const meta = facilityToolMeta(type);
    if (!meta) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.facility = type;
    button.textContent = `${meta.label} · ${meta.costText}`;
    button.title = meta.description;
    button.setAttribute('aria-label', meta.aria);
    button.addEventListener('click', () => {
      if (state.sharedImport) {
        status('Adopt the shared design before changing facilities.');
        return;
      }
      state.facilityType = type;
      setWorkspaceMode('park', { render: false });
      renderAll();
      state.canvas?.focus();
      syncPlacementFeedback();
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

function renderFacilityNotice() {
  const facilities = state.park.facilities;
  if (ui.facilityNoticeKey === facilities) return;
  ui.facilityNoticeKey = facilities;
  const el = $('facility-notice');
  if (!el) return;
  const connectedPaths = connectedPathSet(facilities);
  const disconnected = facilities.filter(
    (facility) => facility.type !== 'path' && !isFacilityConnected(facility, connectedPaths),
  );
  if (disconnected.length === 0) {
    el.hidden = true;
    setText(el, '');
    return;
  }
  const first = disconnected[0];
  const label = FACILITIES[first.type]?.label || first.type;
  const extra = disconnected.length - 1;
  const extraText = extra > 0 ? ` (+${extra} more disconnected ${extra === 1 ? 'amenity' : 'amenities'})` : '';
  const reconnect = extra > 0 ? 'Reconnect them with a path to the entrance.' : 'Reconnect it with a path to the entrance.';
  el.hidden = false;
  setText(el, `Disconnected: ${label} at (${first.x}, ${first.z})${extraText}. ${reconnect}`);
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
  const tested = state.testedTrackKey === trackKey();
  const conflict = tested && state.clearanceAudit?.ok === false ? state.clearanceAudit : null;
  const metricsKey = `${state.rideVersion}|${state.rideStatus || 'none'}`;
  if (ui.summaryMetricsKey !== metricsKey) {
    ui.summaryMetricsKey = metricsKey;
    document.querySelectorAll('[data-metric]').forEach((el) => {
      setText(el, metricValue(el.dataset.metric, summary));
    });
  }
  const guidance = conflict
    ? `Clearance warning${conflict.parts ? ` · ${conflict.parts}` : ''}`
    : 'Scrub by click, drag, or arrow keys.';
  const caption = state.rideSamples
    ? `${formatNumber(state.playbackTime, 2)} s · ${guidance}`
    : 'Run a test to see vertical and lateral G along the track.';
  if (ui.chartCaption !== caption) {
    ui.chartCaption = caption;
    setText($('chart-caption'), caption);
    $('chart-caption')?.setAttribute('title', conflict?.detail || '');
  }
}

function renderParkDetails() {
  const { lastDayMessage, message } = state.park;
  const receipt = lastDayMessage || message || "Open the park to see today's numbers.";
  const ledger = state.park.ledger || {};
  const key = [
    ledger.revenue,
    ledger.energy,
    ledger.maintenance,
    ledger.other,
    ledger.profit,
    state.park.wear,
    receipt,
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
  setText(empty, receipt);
}

function renderScenario() {
  const scenario = state.park.scenario;
  const completed = scenario?.completed || [];
  const key = [state.rideVersion, state.sharedImport, scenario?.id, scenario?.status, completed.join(',')].join('|');
  if (ui.scenarioKey === key) return;
  ui.scenarioKey = key;

  const detail = scenario?.status || scenario?.description || 'Keep building your park.';
  setText(document.querySelector('[data-scenario]'), `${scenario?.name || 'Scenario'} · ${detail} Completed ${completed.length} of ${SCENARIOS.length} goals.`);

  const goal = AIRTIME_SCENARIO.goal;
  const summary = testedSummary();
  const criteria = `${goal.airtimeCount} moments, ${goal.airtime} s airtime, ≤${goal.gridEnergyKWh} kWh within G limits`;
  let text = `Airtime goal · Complete a test with ${criteria}.`;
  if (summary && state.sharedImport) {
    text = `Airtime goal · Preview only · ${summary.airtimeCount} moments, ${formatNumber(summary.airtime, 2)} s, ${formatNumber(summary.gridEnergyKWh, 3)} kWh.`;
  } else if (completed.includes(AIRTIME_SCENARIO.id)) {
    text = 'Airtime goal complete.';
  } else if (summary?.status === goal.status) {
    const forcesWithinLimits = summary.minG >= goal.minG && summary.maxG <= goal.maxG && summary.maxLateralG <= goal.maxLateralG;
    text = `Airtime goal · ${summary.airtimeCount}/${goal.airtimeCount} moments, ${formatNumber(summary.airtime, 2)}/${goal.airtime} s, ${formatNumber(summary.gridEnergyKWh, 3)}/${goal.gridEnergyKWh} kWh · ${forcesWithinLimits ? 'Within G limits' : 'Outside G limits'}.`;
  }
  setText(document.querySelector('[data-airtime-goal]'), text);
}

function renderGridEstimate() {
  const el = document.querySelector('[data-grid-estimate]');
  if (!el) return;
  const summary = testedSummary();
  const complete = summary && summary.status === 'complete';
  const peak = complete ? Math.max(0, summary.peakGridKW || 0) : 0;
  const key = complete ? `${peak}|${state.sharedImport ? 1 : 0}` : 'none';
  if (ui.gridEstimateKey === key) return;
  ui.gridEstimateKey = key;
  if (!complete) {
    el.hidden = true;
    setText(el, '');
    return;
  }
  // The capacity fee is charged once per operating day regardless of how many
  // dispatches run, so one dispatch is enough to estimate a tested ride.
  const fee = estimateGridFee(peak, 1);
  const prefix = state.sharedImport ? 'Preview only · ' : '';
  const text = fee > 0
    ? `${prefix}Grid peak ${formatNumber(peak, 1)} kW · ${formatMoney(fee)} capacity per day with dispatches`
    : `${prefix}Grid peak ${formatNumber(peak, 1)} kW · capacity included`;
  el.hidden = false;
  setText(el, text);
}

function renderControls() {
  const key = [
    state.historyIndex,
    state.history.length,
    state.track.length,
    state.park.open,
    state.sharedImport,
    state.animating,
    state.rideVersion,
    state.park.price,
  ].join('|');
  if (ui.controlsKey === key) return;
  ui.controlsKey = key;
  const returnButton = document.querySelector('[data-action="return-to-my-park"]');
  if (returnButton) returnButton.hidden = !state.sharedImport;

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
  setText($('price-value'), formatNumber(state.park.price, Number.isInteger(state.park.price) ? 0 : 2));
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

function placementCursorOccupied(x, z) {
  if (state.facilityType === 'demolish') {
    const facility = state.park.facilities.find((f) => f.x === x && f.z === z) || null;
    const blocked = !facility || (facility.type === 'path' && x === 0 && z === 0) || Math.abs(x) > PARK_GRID_LIMIT || Math.abs(z) > PARK_GRID_LIMIT;
    return blocked;
  }
  return tileStatusAt(x, z) === 'occupied';
}

function renderScene(force) {
  if (!state.renderer) return;
  const samples = getGeometrySamples();
  const placing = placementActive();
  const tile = cursorTile();
  const designKey = trackKey();
  const tileState = placing ? (state.facilityType === 'demolish' ? demolishTileState(tile.x, tile.z) : tileStatusAt(tile.x, tile.z)) : '';
  const key = [
    designKey,
    state.rideVersion,
    state.progress ?? 'none',
    state.mode,
    state.selectedPartIndex ?? 'none',
    parkVisualKey(),
    placing ? `${state.facilityType}|${tile.x},${tile.z}|${tileState}` : 'placement:idle',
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
    crowd: state.crowd,
    stepCrowd: crowdMotionAllowed(),
    placement: placing ? { x: tile.x, z: tile.z, occupied: placementCursorOccupied(tile.x, tile.z) } : null,
    conflict: state.testedTrackKey === designKey ? state.clearanceAudit?.closest : null,
  });
}

function formatSignedG(value) {
  const magnitude = Math.abs(value).toFixed(2);
  return `${value < 0 && magnitude !== '0.00' ? '-' : '+'}${magnitude}`;
}

const EMPTY_SAMPLE_TEXT = 'No ride samples yet';

function sampleReadoutText(sample) {
  return sample
    ? `${formatNumber(sample.s, 1)} m · ${formatSignedG(sample.verticalG)} G vertical · ${formatSignedG(sample.lateralG)} G lateral`
    : '';
}

// The telemetry canvas is the one control for the selected force sample.
// Its accessible value is the sample index; aria-valuetext carries the same
// distance/vertical/lateral text the visible readout shows.
function syncChartA11y(sample, index, max) {
  const canvas = state.telemetryCanvas;
  if (!canvas) return;
  const text = sample ? sampleReadoutText(sample) : EMPTY_SAMPLE_TEXT;
  const key = sample ? `${index}|${max}|${text}` : 'empty';
  if (ui.chartA11yKey === key) return;
  ui.chartA11yKey = key;
  if (!sample) {
    canvas.setAttribute('aria-disabled', 'true');
    canvas.setAttribute('tabindex', '-1');
    canvas.setAttribute('aria-valuemin', '0');
    canvas.setAttribute('aria-valuemax', '0');
    canvas.setAttribute('aria-valuenow', '0');
    canvas.setAttribute('aria-valuetext', EMPTY_SAMPLE_TEXT);
    return;
  }
  canvas.removeAttribute('aria-disabled');
  canvas.setAttribute('tabindex', '0');
  canvas.setAttribute('aria-valuemin', '0');
  canvas.setAttribute('aria-valuemax', String(Math.max(0, max)));
  canvas.setAttribute('aria-valuenow', String(index));
  canvas.setAttribute('aria-valuetext', text);
}

function renderChart() {
  const samples = state.rideSamples || [];
  const index = Number.isInteger(state.progress) ? state.progress : null;
  const sample = index != null ? samples[index] : null;
  if (state.chart) {
    const key = `${state.rideVersion}|${index ?? 'none'}|${samples.length}`;
    if (ui.chartKey !== key) {
      ui.chartKey = key;
      state.chart.draw(samples, index);
      const readout = $('sample-readout');
      if (readout) {
        readout.hidden = !sample;
        setText(readout, sampleReadoutText(sample));
      }
    }
  }
  // A focused slider that changes value on every animation frame would flood
  // screen readers. Hold the value at the last chosen sample while playback
  // runs, then resync once it pauses or ends; the existing status region
  // already reports the end of playback.
  if (!state.animating) syncChartA11y(sample, index, samples.length - 1);
}


function setupViewModules() {
  if (state.canvas && !state.renderer) {
    state.renderer = createRenderer(state.canvas);
  }
  if (state.telemetryCanvas && !state.chart) {
    state.chart = createChart(state.telemetryCanvas);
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
  if (encoded === null) return false;
  const shared = decodeSharedTrack(encoded);
  if (!shared) {
    state.sharedImport = false;
    status('The shared track link is invalid or unsupported.');
    return true;
  }
  if (!state.sharedImport) state.paidTrack = cloneTrack(state.track);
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
  status('Shared track preview. Run a free test. Edit the track or open the park to apply its construction cost.');
  return true;
}

async function copyText(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  const previousFocus = document.activeElement;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;';
  document.body.appendChild(area);
  area.focus({ preventScroll: true });
  area.select();
  area.setSelectionRange(0, area.value.length);
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  const restoreFocus = document.activeElement === area;
  area.remove();
  if (restoreFocus && previousFocus instanceof HTMLElement && previousFocus.isConnected) {
    previousFocus.focus({ preventScroll: true });
  }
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

function returnToMyPark() {
  if (!state.sharedImport) return;
  const url = new URL(window.location.href);
  if (url.searchParams.has('track')) {
    url.searchParams.delete('track');
    window.location.replace(url);
    return;
  }
  window.location.reload();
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
    case 'return-to-my-park': returnToMyPark(); break;
    case 'zoom-in': zoomToFocus(1); break;
    case 'zoom-out': zoomToFocus(-1); break;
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
  return Number.isFinite(picked) ? picked : null;
}

function isPrimaryChartPointer(event) {
  return event.isPrimary !== false && event.button === 0;
}

function onChartPointerDown(event) {
  const canvas = state.telemetryCanvas;
  if (!canvas || chartPointerId != null || !isPrimaryChartPointer(event)) return;
  canvas.focus();
  const index = chartIndexFromEvent(event);
  if (index == null) return;
  chartPointerId = event.pointerId;
  try {
    canvas.setPointerCapture(event.pointerId);
  } catch {}
  scrubTo(index);
}

function onChartPointerMove(event) {
  if (event.pointerId !== chartPointerId) return;
  const index = chartIndexFromEvent(event);
  if (index != null) scrubTo(index);
}

function onChartPointerEnd(event) {
  if (event.pointerId !== chartPointerId) return;
  chartPointerId = null;
  const canvas = state.telemetryCanvas;
  try {
    if (canvas?.hasPointerCapture?.(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  } catch {}
}

function placementActive() {
  return state.mode === 'park' && !!state.facilityType;
}

function cursorTile() {
  return { x: Math.round(state.hoverGrid.x), z: Math.round(state.hoverGrid.z) };
}

function tileStatusAt(x, z) {
  if (Math.abs(x) > PARK_GRID_LIMIT || Math.abs(z) > PARK_GRID_LIMIT) return 'outside the park boundary';
  return state.park.facilities.some((f) => f.x === x && f.z === z) ? 'occupied' : 'free';
}

function demolishTileState(x, z) {
  if (Math.abs(x) > PARK_GRID_LIMIT || Math.abs(z) > PARK_GRID_LIMIT) return 'outside the park boundary';
  const facility = state.park.facilities.find((f) => f.x === x && f.z === z) || null;
  if (!facility) return 'empty';
  if (facility.type === 'path' && x === 0 && z === 0) return 'protected entrance walkway';
  const label = FACILITIES[facility.type]?.label || facility.type;
  const refund = ((FACILITIES[facility.type]?.cost || 0) * DEMOLITION_SALVAGE).toFixed(2);
  return `${label.toLowerCase()} (${refund} € salvage)`;
}

function syncPlacementFeedback(announce = true) {
  const canvas = state.canvas;
  if (!placementActive()) {
    if (canvas && canvas.getAttribute('aria-label') !== CANVAS_LABEL_IDLE) {
      canvas.setAttribute('aria-label', CANVAS_LABEL_IDLE);
    }
    return;
  }
  const { x, z } = cursorTile();
  if (state.facilityType === 'demolish') {
    const tile = demolishTileState(x, z);
    const hint = 'Arrow keys or pointer move the tile, Enter or click demolishes, Esc cancels';
    const message = `Demolishing: tile (${x}, ${z}) is ${tile}. ${hint}.`;
    if (canvas) canvas.setAttribute('aria-label', `Isometric park model. ${message}`);
    if (announce) status(message);
    return;
  }
  const facility = FACILITIES[state.facilityType] || { label: state.facilityType, cost: 0 };
  const tile = tileStatusAt(x, z);
  const hint = 'Arrow keys or pointer move the tile, Enter or click places, Esc cancels';
  const message = `Placing ${facility.label}: tile (${x}, ${z}) is ${tile}. ${hint}.`;
  if (canvas) canvas.setAttribute('aria-label', `Isometric park model. ${message}`);
  if (announce) status(message);
}

function moveCursorTile(dx, dz) {
  const { x, z } = cursorTile();
  state.hoverGrid = {
    x: Math.max(-PARK_GRID_LIMIT, Math.min(PARK_GRID_LIMIT, x + dx)),
    z: Math.max(-PARK_GRID_LIMIT, Math.min(PARK_GRID_LIMIT, z + dz)),
  };
  syncPlacementFeedback();
  renderScene();
}

function cancelFacilityPlacement() {
  if (!state.facilityType) return;
  state.facilityType = null;
  renderAll();
  syncPlacementFeedback();
  status('Facility placement cancelled.');
}

const CAMERA_DRAG_THRESHOLD = 6;

function updateHoverFromEvent(event) {
  const point = state.renderer?.pick(event.clientX, event.clientY);
  if (!point) return;
  const before = cursorTile();
  state.hoverGrid = { x: point.x, z: point.z };
  const after = cursorTile();
  if (placementActive() && (before.x !== after.x || before.z !== after.z)) {
    syncPlacementFeedback();
    renderScene();
  }
}

function onCanvasClick(event) {
  if (state.suppressCanvasClick) {
    state.suppressCanvasClick = false;
    return;
  }
  if (!placementActive()) return;
  const point = state.renderer?.pick(event.clientX, event.clientY);
  if (point) applyFacilityToolAt(Math.round(point.x), Math.round(point.z));
}

function onCanvasPointerDown(event) {
  if (!state.renderer || event.button !== 0 || !event.isPrimary) return;
  state.suppressCanvasClick = false;
  // Leave scrolling and taps to the browser on touch screens.
  if (event.pointerType === 'touch') return;
  state.cameraDrag = {
    pointerId: event.pointerId,
    startClientX: event.clientX,
    startClientY: event.clientY,
    lastClientX: event.clientX,
    lastClientY: event.clientY,
    dragging: false,
  };
  updateHoverFromEvent(event);
}

function onCanvasPointerMove(event) {
  const drag = state.cameraDrag;
  if (!drag || event.pointerId !== drag.pointerId) {
    updateHoverFromEvent(event);
    return;
  }
  if (!drag.dragging) {
    const distance = Math.hypot(event.clientX - drag.startClientX, event.clientY - drag.startClientY);
    if (distance < CAMERA_DRAG_THRESHOLD) return;
    drag.dragging = true;
    state.canvas.classList.add('is-panning');
    try {
      state.canvas.setPointerCapture(event.pointerId);
    } catch {}
  }
  const dpr = window.devicePixelRatio || 1;
  state.renderer.panBy((event.clientX - drag.lastClientX) * dpr, (event.clientY - drag.lastClientY) * dpr);
  drag.lastClientX = event.clientX;
  drag.lastClientY = event.clientY;
  renderScene(true);
  event.preventDefault();
}

function endCanvasPointer(event) {
  const drag = state.cameraDrag;
  if (!drag || event.pointerId !== drag.pointerId) return;
  state.cameraDrag = null;
  state.canvas.classList.remove('is-panning');
  state.suppressCanvasClick = drag.dragging;
  if (drag.dragging && event.type === 'pointerup') updateHoverFromEvent(event);
  try {
    if (state.canvas.hasPointerCapture(event.pointerId)) state.canvas.releasePointerCapture(event.pointerId);
  } catch {}
}

function zoomToFocus(delta) {
  const renderer = state.renderer;
  if (!renderer) return;
  const focus = renderer.projectWorld(state.hoverGrid.x, state.hoverGrid.z);
  renderer.zoomAt(delta, focus.x, focus.y);
  renderScene(true);
}

const CANVAS_ARROW_MOVES = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

function onCanvasKey(event) {
  const arrows = CANVAS_ARROW_MOVES[event.key];
  if (placementActive()) {
    if (arrows) {
      event.preventDefault();
      moveCursorTile(arrows[0], arrows[1]);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelFacilityPlacement();
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const tile = cursorTile();
      applyFacilityToolAt(tile.x, tile.z);
      return;
    }
  }
  if (!state.renderer) return;
  const key = event.key.toLowerCase();
  if (key === '+' || key === '=' || key === 'f') {
    zoomToFocus(1);
  } else if (key === '-' || key === '_') {
    zoomToFocus(-1);
  } else if (key === '0') {
    state.renderer.reset();
    renderScene(true);
  } else if (arrows) {
    const panStep = (event.shiftKey ? 160 : 80) * (window.devicePixelRatio || 1);
    state.renderer.panBy(-arrows[0] * panStep, -arrows[1] * panStep);
    renderScene(true);
  } else {
    return;
  }
  event.preventDefault();
}

function onChartKey(event) {
  if (!state.rideSamples || !state.rideSamples.length) return;
  const large = event.shiftKey ? 10 : 1;
  if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
    event.preventDefault();
    scrubBy(large);
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
    event.preventDefault();
    scrubBy(-large);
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
  const button = event.target.closest?.('button[data-select-index], button[data-action="remove"]');
  const row = button?.closest('li[data-index]');
  const index = row ? Number(row.dataset.index) : state.selectedPartIndex;
  event.preventDefault();
  removePartAt(index);
}

function onGlobalKey(event) {
  if ($('help-dialog')?.open) return;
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

  const tabBar = $('tab-bar');
  if (tabBar) {
    tabBar.addEventListener('keydown', (event) => {
      const tabs = Array.from(tabBar.querySelectorAll('button[data-tab]'));
      const current = tabs.findIndex((button) => button === document.activeElement);
      if (current < 0) return;
      let next = -1;
      if (event.key === 'ArrowRight') next = (current + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') next = (current - 1 + tabs.length) % tabs.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = tabs.length - 1;
      if (next < 0) return;
      event.preventDefault();
      setWorkspaceMode(tabs[next].dataset.tab);
      tabs[next].focus();
    });
  }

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

  const facilityPalette = $('facility-palette');
  if (facilityPalette) {
    facilityPalette.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && state.facilityType) {
        event.preventDefault();
        cancelFacilityPlacement();
      }
    });
  }

  if (state.canvas) {
    state.canvas.addEventListener('click', onCanvasClick);
    state.canvas.addEventListener('pointerdown', onCanvasPointerDown);
    state.canvas.addEventListener('pointermove', onCanvasPointerMove);
    state.canvas.addEventListener('pointerup', endCanvasPointer);
    state.canvas.addEventListener('pointercancel', endCanvasPointer);
    state.canvas.addEventListener('lostpointercapture', endCanvasPointer);
    state.canvas.addEventListener('keydown', onCanvasKey);
  }

  if (state.telemetryCanvas) {
    state.telemetryCanvas.addEventListener('pointerdown', onChartPointerDown);
    state.telemetryCanvas.addEventListener('pointermove', onChartPointerMove);
    state.telemetryCanvas.addEventListener('pointerup', onChartPointerEnd);
    state.telemetryCanvas.addEventListener('pointercancel', onChartPointerEnd);
    state.telemetryCanvas.addEventListener('lostpointercapture', onChartPointerEnd);
    state.telemetryCanvas.addEventListener('keydown', onChartKey);
  }

  document.addEventListener('keydown', onGlobalKey);
}

function loadSavedState() {
  const saved = loadPark();
  if (!saved) return false;
  if (saved.park && typeof saved.park === 'object') state.park = normalizePark(saved.park);
  if (Array.isArray(saved.track) && saved.track.length) state.track = cloneTrack(saved.track);
  if (typeof saved.name === 'string' && saved.name) state.name = saved.name;
  state.paidTrack = cloneTrack(state.track);
  return true;
}

function init() {
  ensureRuntimeLayout();
  dockTimeline();
  state.canvas = $('park-canvas');
  state.telemetryCanvas = $('telemetry-canvas');
  if (state.canvas) state.canvas.setAttribute('tabindex', '0');
  // The telemetry slider's tabindex follows its empty/available state in syncChartA11y.

  loadSavedState();
  const importStatusShown = applyUrlImport();
  if (state.sharedImport) resetHistory(state.paidTrack || state.track);
  else resetHistory();
  wireControls();
  if (!state.sharedImport) recoverTestedRide(importStatusShown);
  rebuildCrowd();
  setWorkspaceMode(state.mode, { render: false });
  renderAll();
  setupViewModules();
  syncCrowdRaf();
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => syncCrowdRaf());
  }
  if (state.canvas && typeof IntersectionObserver === 'function') {
    const observer = new IntersectionObserver(([entry]) => {
      state.canvasInView = entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0;
      syncCrowdRaf();
    });
    observer.observe(state.canvas);
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    try {
      const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
      const handleReducedMotionChange = () => syncCrowdRaf();
      if (typeof reducedMotionQuery.addEventListener === 'function') {
        reducedMotionQuery.addEventListener('change', handleReducedMotionChange);
      } else if (typeof reducedMotionQuery.addListener === 'function') {
        reducedMotionQuery.addListener(handleReducedMotionChange);
      }
    } catch {}
  }

}


window.__gravityPark = state;

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
