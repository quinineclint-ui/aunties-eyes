'use strict';

const PATTERNS = {
  solid: {
    id: 'solid',
    label: 'Solid ON',
    onMs: 0,
    offMs: 0,
    description: 'Steady ON for the duration, then automatically turns OFF.'
  },
  slow_pulse: {
    id: 'slow_pulse',
    label: 'Slow Pulse (3s / 2s)',
    onMs: 3000,
    offMs: 2000,
    description: 'Calm warning cadence suited for JA-D300 Wi-Fi response.'
  },
  alert_flash: {
    id: 'alert_flash',
    label: 'Alert Flash (1.5s / 1.5s)',
    onMs: 1500,
    offMs: 1500,
    description: 'Balanced warning flash for alerts and unknown visitors.'
  },
  deterrent_flash: {
    id: 'deterrent_flash',
    label: 'Deterrent Flash (1s / 1s)',
    onMs: 1000,
    offMs: 1000,
    description: 'Rapid ON/OFF burst (capped at 30s to save solar battery).'
  }
};

// Active jobs keyed by cameraId -> { cameraId, cameraName, channel, pattern, endsAtMs, currentOn, simulated, timer }
const activeJobs = new Map();

function sanitizePattern(raw) {
  return PATTERNS[raw] ? raw : 'alert_flash';
}

function listActivePatterns() {
  const now = Date.now();
  const out = [];
  for (const job of activeJobs.values()) {
    out.push({
      cameraId: job.cameraId,
      cameraName: job.cameraName,
      channel: job.channel,
      pattern: job.pattern,
      label: PATTERNS[job.pattern]?.label || job.pattern,
      currentOn: Boolean(job.currentOn),
      simulated: Boolean(job.simulated),
      remainingSec: Math.max(0, Math.round((job.endsAtMs - now) / 1000))
    });
  }
  return out;
}

function stopSpotlightPattern(cameraId, { sendControlFn, broadcastSse, isDemo = false, reason = 'manual' } = {}) {
  const job = activeJobs.get(cameraId);
  if (!job) return { ok: true, stopped: false };
  if (job.timer) clearTimeout(job.timer);
  activeJobs.delete(cameraId);

  if (!isDemo && !job.simulated && sendControlFn) {
    sendControlFn(job.channel, { action: 'spotlight', on: false, durationSec: 2 }).catch(() => {});
  }
  if (broadcastSse) {
    broadcastSse('spotlight_pattern', {
      active: false,
      cameraId: job.cameraId,
      cameraName: job.cameraName,
      pattern: job.pattern,
      currentOn: false,
      simulated: job.simulated,
      reason
    });
  }
  return { ok: true, stopped: true, cameraId: job.cameraId };
}

function stopAllSpotlightPatterns({ sendControlFn, broadcastSse, isDemo = false, reason = 'stop_all' } = {}) {
  const ids = Array.from(activeJobs.keys());
  for (const id of ids) {
    stopSpotlightPattern(id, { sendControlFn, broadcastSse, isDemo, reason });
  }
  return { ok: true, stoppedCount: ids.length };
}

/**
 * Runs a software ON/OFF cadence on a camera's spotlight via R/LightManCtrl.
 * Automatically caps duration (5-30s) to protect solar camera batteries, and turns OFF when finished.
 */
function startSpotlightPattern({ camera, pattern = 'alert_flash', durationSec = 20, mode = 'demo', sendControlFn, broadcastSse, reason = 'deterrent' }) {
  if (!camera) return { ok: false, error: 'Camera not found' };
  const patId = sanitizePattern(pattern);
  const spec = PATTERNS[patId];
  const dur = Math.max(5, Math.min(30, Number(durationSec) || 20));
  const simulated = mode !== 'live';
  const ch = Number(camera.channel) || 0;

  // Replace any existing pattern on this camera cleanly
  const prev = activeJobs.get(camera.id);
  if (prev?.timer) clearTimeout(prev.timer);

  const job = {
    cameraId: camera.id,
    cameraName: camera.name,
    channel: ch,
    pattern: patId,
    endsAtMs: Date.now() + dur * 1000,
    currentOn: true,
    simulated,
    reason,
    timer: null
  };
  activeJobs.set(camera.id, job);

  const emit = (active, onState) => {
    if (!broadcastSse) return;
    broadcastSse('spotlight_pattern', {
      active,
      cameraId: job.cameraId,
      cameraName: job.cameraName,
      pattern: job.pattern,
      label: spec.label,
      currentOn: Boolean(onState),
      simulated: job.simulated,
      remainingSec: Math.max(0, Math.round((job.endsAtMs - Date.now()) / 1000)),
      reason: job.reason
    });
  };

  const finish = (endReason = 'complete') => {
    if (activeJobs.get(camera.id) !== job) return;
    if (job.timer) clearTimeout(job.timer);
    activeJobs.delete(camera.id);
    if (!simulated && sendControlFn) {
      sendControlFn(ch, { action: 'spotlight', on: false, durationSec: 2 }).catch(() => {});
    }
    emit(false, false);
    if (endReason === 'complete') {
      // already emitted inactive
    }
  };

  if (patId === 'solid') {
    job.currentOn = true;
    if (!simulated && sendControlFn) {
      sendControlFn(ch, { action: 'spotlight', on: true, durationSec: dur }).catch(() => {});
    }
    emit(true, true);
    job.timer = setTimeout(() => finish('complete'), dur * 1000);
    job.timer.unref?.();
  } else {
    const step = (nextOn) => {
      if (activeJobs.get(camera.id) !== job) return;
      if (Date.now() >= job.endsAtMs) return finish('complete');
      job.currentOn = nextOn;
      if (!simulated && sendControlFn) {
        const sendDur = Math.max(2, Math.ceil(spec.onMs / 1000) + 1);
        sendControlFn(ch, { action: 'spotlight', on: nextOn, durationSec: sendDur }).catch(() => {});
      }
      emit(true, nextOn);
      const waitMs = Math.min(nextOn ? spec.onMs : spec.offMs, Math.max(100, job.endsAtMs - Date.now()));
      job.timer = setTimeout(() => step(!nextOn), waitMs);
      job.timer.unref?.();
    };
    step(true);
  }

  return {
    ok: true,
    cameraId: job.cameraId,
    cameraName: job.cameraName,
    pattern: patId,
    label: spec.label,
    durationSec: dur,
    simulated
  };
}

module.exports = {
  PATTERNS,
  sanitizePattern,
  listActivePatterns,
  startSpotlightPattern,
  stopSpotlightPattern,
  stopAllSpotlightPatterns
};
