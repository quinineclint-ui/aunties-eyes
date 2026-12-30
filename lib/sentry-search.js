'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, ensureDirs } = require('./store');

const SENTRY_CFG_PATH = path.join(DATA_DIR, 'sentry-search.json');

const SWEEP_PATTERNS = {
  horizontal_pan: {
    id: 'horizontal_pan',
    label: 'Horizontal Sweep (Left ↔ Right)',
    steps: ['left', 'left', 'right', 'right', 'right', 'right', 'left', 'left'],
    description: 'Sweeps steadily left-to-right across the zone searching for a lost target.'
  },
  wide_grid: {
    id: 'wide_grid',
    label: 'Wide Grid Search (Pan + Tilt)',
    steps: ['left', 'left', 'up', 'right', 'right', 'right', 'down', 'down', 'left', 'left', 'up'],
    description: 'Covers high and low bands for targets that may have moved closer or farther.'
  },
  quick_pingpong: {
    id: 'quick_pingpong',
    label: 'Quick Ping-Pong (Fast)',
    steps: ['left', 'right', 'right', 'left'],
    description: 'Short side-to-side check around the last seen heading.'
  }
};

// Active searches keyed by cameraId
const activeSearches = new Map();

function defaultSentryConfig() {
  return {
    enabled: true,
    triggerOnLostAlert: true,     // Start searching when a tracked alert target goes quiet
    lostAfterSec: 4,              // Seconds without re-seeing the target before starting sweep
    pattern: 'horizontal_pan',    // horizontal_pan | wide_grid | quick_pingpong
    stepIntervalMs: 2200,         // Ms between PTZ steps / radar scan ticks
    maxDurationSec: 45,           // Solar-battery safety cap (15-120s)
    homePreset: 'preset_1',       // Return to OG/Home position when done
    fixedCamScanWake: true        // Fixed JA-D300 cameras wake + show radar scan cone (honest non-motor mode)
  };
}

function loadSentryConfig() {
  ensureDirs();
  try {
    if (!fs.existsSync(SENTRY_CFG_PATH)) return defaultSentryConfig();
    const raw = JSON.parse(fs.readFileSync(SENTRY_CFG_PATH, 'utf8'));
    return {
      ...defaultSentryConfig(),
      ...raw,
      lostAfterSec: Math.max(2, Math.min(30, Number(raw.lostAfterSec) || 4)),
      pattern: SWEEP_PATTERNS[raw.pattern] ? raw.pattern : 'horizontal_pan',
      stepIntervalMs: Math.max(800, Math.min(6000, Number(raw.stepIntervalMs) || 2200)),
      maxDurationSec: Math.max(15, Math.min(120, Number(raw.maxDurationSec) || 45)),
      homePreset: /^preset_[1-4]$/.test(String(raw.homePreset || '')) ? String(raw.homePreset) : 'preset_1'
    };
  } catch {
    return defaultSentryConfig();
  }
}

function saveSentryConfig(patch = {}) {
  const cur = loadSentryConfig();
  const next = {
    ...cur,
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled,
    triggerOnLostAlert: patch.triggerOnLostAlert !== undefined ? Boolean(patch.triggerOnLostAlert) : cur.triggerOnLostAlert,
    lostAfterSec: patch.lostAfterSec !== undefined ? Math.max(2, Math.min(30, Number(patch.lostAfterSec) || 4)) : cur.lostAfterSec,
    pattern: SWEEP_PATTERNS[patch.pattern] ? patch.pattern : cur.pattern,
    stepIntervalMs: patch.stepIntervalMs !== undefined ? Math.max(800, Math.min(6000, Number(patch.stepIntervalMs) || 2200)) : cur.stepIntervalMs,
    maxDurationSec: patch.maxDurationSec !== undefined ? Math.max(15, Math.min(120, Number(patch.maxDurationSec) || 45)) : cur.maxDurationSec,
    homePreset: /^preset_[1-4]$/.test(String(patch.homePreset || '')) ? String(patch.homePreset) : cur.homePreset,
    fixedCamScanWake: patch.fixedCamScanWake !== undefined ? Boolean(patch.fixedCamScanWake) : cur.fixedCamScanWake
  };
  ensureDirs();
  fs.writeFileSync(SENTRY_CFG_PATH, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function listActiveSearches() {
  const now = Date.now();
  const out = [];
  for (const job of activeSearches.values()) {
    out.push({
      cameraId: job.cameraId,
      cameraName: job.cameraName,
      channel: job.channel,
      pattern: job.pattern,
      label: SWEEP_PATTERNS[job.pattern]?.label || job.pattern,
      physicalMove: Boolean(job.physicalMove),
      currentStep: job.currentStep || 'left',
      sweepOffsetDeg: job.sweepOffsetDeg || 0,
      stepIndex: job.stepIndex,
      reason: job.reason,
      targetLabel: job.targetLabel,
      remainingSec: Math.max(0, Math.round((job.endsAtMs - now) / 1000)),
      startedAt: job.startedAt
    });
  }
  return out;
}

function emitState(job, active, reason, broadcastSse) {
  if (!broadcastSse) return;
  broadcastSse('sentry_search', {
    active,
    cameraId: job.cameraId,
    cameraName: job.cameraName,
    channel: job.channel,
    pattern: job.pattern,
    label: SWEEP_PATTERNS[job.pattern]?.label || job.pattern,
    physicalMove: Boolean(job.physicalMove),
    currentStep: job.currentStep || 'stop',
    sweepOffsetDeg: job.sweepOffsetDeg || 0,
    targetLabel: job.targetLabel || 'Lost target',
    remainingSec: active ? Math.max(0, Math.round((job.endsAtMs - Date.now()) / 1000)) : 0,
    reason: reason || job.reason,
    timestamp: new Date().toISOString()
  });
}

function stopSentrySearch(cameraId, { sendPtzFn, broadcastSse, reason = 'manual_stop', resetHome = true } = {}) {
  const job = activeSearches.get(cameraId);
  if (!job) return { ok: true, stopped: false };
  if (job.timer) clearTimeout(job.timer);
  activeSearches.delete(cameraId);

  if (resetHome && job.physicalMove && sendPtzFn && job.camera) {
    const preset = job.homePreset || loadSentryConfig().homePreset || 'preset_1';
    sendPtzFn(job.camera, preset).catch(() => {});
    if (broadcastSse) {
      broadcastSse('ptz_event', {
        kind: 'home_reset',
        cameraId: job.cameraId,
        cameraName: job.cameraName,
        preset,
        reason: `sentry_${reason}`,
        timestamp: new Date().toISOString()
      });
    }
  }
  emitState(job, false, reason, broadcastSse);
  return { ok: true, stopped: true, cameraId: job.cameraId, reason };
}

function stopAllSentrySearches({ sendPtzFn, broadcastSse, reason = 'stop_all', resetHome = true } = {}) {
  const ids = Array.from(activeSearches.keys());
  for (const id of ids) {
    stopSentrySearch(id, { sendPtzFn, broadcastSse, reason, resetHome });
  }
  return { ok: true, stoppedCount: ids.length };
}

/**
 * Starts Sentry Search on a camera.
 * Motorized PTZ cameras physically pan/tilt along the pattern steps and reset to OG Home on finish.
 * Fixed cameras (like JA-D300) never claim physical motion — they emit a wake/radar scan cone on the map.
 */
function startSentrySearch({
  camera,
  pattern,
  maxDurationSec,
  targetLabel = 'Lost target',
  reason = 'target_lost',
  sendPtzFn,
  broadcastSse
}) {
  if (!camera) return { ok: false, error: 'Camera not found' };
  const cfg = loadSentryConfig();
  const patId = SWEEP_PATTERNS[pattern] ? pattern : cfg.pattern;
  const spec = SWEEP_PATTERNS[patId];
  const physicalMove = Boolean(camera.ptzEnabled);

  if (!physicalMove && !cfg.fixedCamScanWake) {
    return { ok: true, skipped: true, reason: 'Fixed camera scan wake disabled' };
  }

  const dur = Math.max(15, Math.min(120, Number(maxDurationSec) || cfg.maxDurationSec || 45));
  const prev = activeSearches.get(camera.id);
  if (prev?.timer) clearTimeout(prev.timer);

  const job = {
    cameraId: camera.id,
    cameraName: camera.name,
    channel: Number(camera.channel) || 0,
    camera,
    pattern: patId,
    homePreset: cfg.homePreset || 'preset_1',
    physicalMove,
    currentStep: spec.steps[0],
    sweepOffsetDeg: 0,
    stepIndex: 0,
    targetLabel: String(targetLabel || 'Lost target').slice(0, 80),
    reason,
    startedAt: new Date().toISOString(),
    endsAtMs: Date.now() + dur * 1000,
    timer: null
  };
  activeSearches.set(camera.id, job);

  const tick = () => {
    if (activeSearches.get(camera.id) !== job) return;
    if (Date.now() >= job.endsAtMs) {
      stopSentrySearch(camera.id, { sendPtzFn, broadcastSse, reason: 'timeout', resetHome: true });
      return;
    }

    const step = spec.steps[job.stepIndex % spec.steps.length];
    job.currentStep = step;
    // Sweep visual offset angle for overhead map scan cone (±38°)
    if (step === 'left') job.sweepOffsetDeg = Math.max(-38, job.sweepOffsetDeg - 19);
    else if (step === 'right') job.sweepOffsetDeg = Math.min(38, job.sweepOffsetDeg + 19);
    job.stepIndex += 1;

    if (job.physicalMove && sendPtzFn) {
      sendPtzFn(camera, step).catch(() => {});
    }
    emitState(job, true, job.reason, broadcastSse);

    const waitMs = Math.min(cfg.stepIntervalMs, Math.max(200, job.endsAtMs - Date.now()));
    job.timer = setTimeout(tick, waitMs);
    job.timer.unref?.();
  };

  tick();

  return {
    ok: true,
    cameraId: job.cameraId,
    cameraName: job.cameraName,
    pattern: patId,
    label: spec.label,
    durationSec: dur,
    physicalMove
  };
}

/**
 * Cancels sentry search on a camera when the target is reacquired!
 */
function notifyTargetReacquired(cameraId, { sendPtzFn, broadcastSse } = {}) {
  if (!activeSearches.has(cameraId)) return false;
  stopSentrySearch(cameraId, { sendPtzFn, broadcastSse, reason: 'target_reacquired', resetHome: false });
  return true;
}

module.exports = {
  SWEEP_PATTERNS,
  loadSentryConfig,
  saveSentryConfig,
  listActiveSearches,
  startSentrySearch,
  stopSentrySearch,
  stopAllSentrySearches,
  notifyTargetReacquired
};
