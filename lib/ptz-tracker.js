'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, ensureDirs, loadConfig, loadMap } = require('./store');

const PTZ_CFG_PATH = path.join(DATA_DIR, 'ptz-tracking.json');

// Runtime timers for returning each PTZ camera cleanly to its OG / Home position (preset_1)
const homeTimers = new Map();
const lastCommandAt = new Map();
let activeHandoff = null; // { fromCameraId, toCameraId, bearingDeg, predictedPt, expiresAt, label, physicalMove }

function defaultPtzConfig() {
  return {
    autoTrackEnabled: false,      // Global switch (only moves cameras marked ptzEnabled === true)
    predictiveHandoff: true,      // Predicts & rotates/wakes next camera over along motion vector
    homePreset: 'preset_1',       // OG / Home position preset to reset back to
    returnDelaySec: 15,           // Quiet seconds after object stops before resetting to OG position
    deadzonePct: 0.14,            // Ignore tiny center jitter inside ±14% of frame center
    stepCooldownMs: 900,          // Min ms between physical PTZ pan/tilt pulses
    lookaheadSec: 3.0,            // Seconds ahead to extrapolate object path on the Overhead Property Map
    // Optional manual neighbor links: { [camId]: { leftCamId, rightCamId } }
    manualNeighbors: {}
  };
}

function loadPtzConfig() {
  ensureDirs();
  try {
    if (!fs.existsSync(PTZ_CFG_PATH)) return defaultPtzConfig();
    const raw = JSON.parse(fs.readFileSync(PTZ_CFG_PATH, 'utf8'));
    return {
      ...defaultPtzConfig(),
      ...raw,
      returnDelaySec: Math.max(5, Math.min(180, Number(raw.returnDelaySec) || 15)),
      deadzonePct: Math.max(0.05, Math.min(0.35, Number(raw.deadzonePct) || 0.14)),
      stepCooldownMs: Math.max(300, Math.min(5000, Number(raw.stepCooldownMs) || 900)),
      lookaheadSec: Math.max(1, Math.min(10, Number(raw.lookaheadSec) || 3)),
      manualNeighbors: raw.manualNeighbors && typeof raw.manualNeighbors === 'object' ? raw.manualNeighbors : {}
    };
  } catch {
    return defaultPtzConfig();
  }
}

function savePtzConfig(patch = {}) {
  const cur = loadPtzConfig();
  const next = {
    ...cur,
    autoTrackEnabled: patch.autoTrackEnabled !== undefined ? Boolean(patch.autoTrackEnabled) : cur.autoTrackEnabled,
    predictiveHandoff: patch.predictiveHandoff !== undefined ? Boolean(patch.predictiveHandoff) : cur.predictiveHandoff,
    homePreset: /^preset_[1-4]$/.test(String(patch.homePreset || '')) ? String(patch.homePreset) : cur.homePreset,
    returnDelaySec: patch.returnDelaySec !== undefined ? Math.max(5, Math.min(180, Number(patch.returnDelaySec) || 15)) : cur.returnDelaySec,
    deadzonePct: patch.deadzonePct !== undefined ? Math.max(0.05, Math.min(0.35, Number(patch.deadzonePct) || 0.14)) : cur.deadzonePct,
    stepCooldownMs: patch.stepCooldownMs !== undefined ? Math.max(300, Math.min(5000, Number(patch.stepCooldownMs) || 900)) : cur.stepCooldownMs,
    lookaheadSec: patch.lookaheadSec !== undefined ? Math.max(1, Math.min(10, Number(patch.lookaheadSec) || 3)) : cur.lookaheadSec,
    manualNeighbors: patch.manualNeighbors && typeof patch.manualNeighbors === 'object' ? patch.manualNeighbors : cur.manualNeighbors
  };
  ensureDirs();
  fs.writeFileSync(PTZ_CFG_PATH, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

/**
 * Computes pan/tilt step direction from a normalized bbox { x, y, w, h }.
 * Returns null if object sits within deadzone around frame center.
 */
function computeTrackCommand(bbox, deadzonePct = 0.14) {
  if (!bbox || typeof bbox !== 'object') return null;
  const cx = Number(bbox.x) + Number(bbox.w || 0) / 2;
  const cy = Number(bbox.y) + Number(bbox.h || 0) / 2;
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) return null;

  const dx = cx - 0.5;
  const dy = cy - 0.5;
  if (Math.abs(dx) < deadzonePct && Math.abs(dy) < deadzonePct) return null;

  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx > 0 ? 'right' : 'left';
  }
  return dy > 0 ? 'down' : 'up';
}

function normAngleDelta(targetDeg, currentDeg) {
  let d = ((targetDeg - currentDeg) % 360 + 540) % 360 - 180;
  return d;
}

/**
 * Predicts which neighboring camera should pre-rotate / wake next based on
 * the moving object's Overhead Map trail velocity (or bbox edge direction fallback).
 */
function predictNeighborHandoff({ cameraId, trail, bbox, map, cameras, ptzCfg }) {
  if (!map?.cameras || !Array.isArray(cameras) || cameras.length < 2) return null;
  const srcPlacement = map.cameras[cameraId];
  const others = cameras.filter((c) => c.id !== cameraId && c.enabled !== false);
  if (!others.length) return null;

  let predictedPt = null;
  let velocityDx = 0;
  let velocityDy = 0;

  // 1. Prefer real map trail velocity when at least 2 points exist
  if (Array.isArray(trail) && trail.length >= 2) {
    const a = trail[trail.length - 2];
    const b = trail[trail.length - 1];
    const dtSec = Math.max(0.2, Math.min(10, (Number(b.t) - Number(a.t)) / 1000));
    velocityDx = (Number(b.x) - Number(a.x)) / dtSec;
    velocityDy = (Number(b.y) - Number(a.y)) / dtSec;
    const speed = Math.hypot(velocityDx, velocityDy);
    if (speed > 0.008) {
      const look = Math.max(1, Math.min(10, Number(ptzCfg?.lookaheadSec) || 3));
      predictedPt = {
        x: Math.max(0.02, Math.min(0.98, Number(b.x) + velocityDx * look)),
        y: Math.max(0.02, Math.min(0.98, Number(b.y) + velocityDy * look))
      };
    }
  }

  // 2. Fallback: edge of current camera frame (left/right) using manual neighbor link or map heading
  if (!predictedPt && bbox && srcPlacement) {
    const cx = Number(bbox.x) + Number(bbox.w || 0) / 2;
    const manual = ptzCfg?.manualNeighbors?.[cameraId];
    if (cx < 0.3 && manual?.leftCamId) {
      const targetCam = others.find((c) => c.id === manual.leftCamId);
      const tPos = targetCam ? map.cameras[targetCam.id] : null;
      if (targetCam && tPos) {
        const bearing = (Math.atan2(srcPlacement.y - tPos.y, srcPlacement.x - tPos.x) * 180) / Math.PI;
        const delta = normAngleDelta(bearing, Number(tPos.headingDeg || 0));
        return {
          fromCameraId: cameraId,
          toCameraId: targetCam.id,
          toCameraName: targetCam.name,
          toChannel: Number(targetCam.channel) + 1,
          predictedPt: { x: srcPlacement.x, y: srcPlacement.y },
          bearingDeg: Math.round((bearing + 360) % 360),
          turnDirection: Math.abs(delta) < 12 ? 'hold' : (delta > 0 ? 'right' : 'left'),
          turnAngleDeg: Math.round(delta),
          physicalMove: Boolean(targetCam.ptzEnabled),
          reason: 'Object exited left edge → linked left neighbor'
        };
      }
    }
    if (cx > 0.7 && manual?.rightCamId) {
      const targetCam = others.find((c) => c.id === manual.rightCamId);
      const tPos = targetCam ? map.cameras[targetCam.id] : null;
      if (targetCam && tPos) {
        const bearing = (Math.atan2(srcPlacement.y - tPos.y, srcPlacement.x - tPos.x) * 180) / Math.PI;
        const delta = normAngleDelta(bearing, Number(tPos.headingDeg || 0));
        return {
          fromCameraId: cameraId,
          toCameraId: targetCam.id,
          toCameraName: targetCam.name,
          toChannel: Number(targetCam.channel) + 1,
          predictedPt: { x: srcPlacement.x, y: srcPlacement.y },
          bearingDeg: Math.round((bearing + 360) % 360),
          turnDirection: Math.abs(delta) < 12 ? 'hold' : (delta > 0 ? 'right' : 'left'),
          turnAngleDeg: Math.round(delta),
          physicalMove: Boolean(targetCam.ptzEnabled),
          reason: 'Object exited right edge → linked right neighbor'
        };
      }
    }
    return null;
  }

  if (!predictedPt) return null;

  // Pick nearest neighboring camera to the predicted point
  let best = null;
  let bestDist = Infinity;
  for (const cam of others) {
    const pos = map.cameras[cam.id];
    if (!pos) continue;
    const d = Math.hypot(pos.x - predictedPt.x, pos.y - predictedPt.y);
    if (d < bestDist) {
      bestDist = d;
      best = { cam, pos };
    }
  }
  if (!best) return null;

  // Map-space angle (0 = East, 90 = South, matching map-v4.js cone math!)
  const bearingDeg = ((Math.atan2(predictedPt.y - best.pos.y, predictedPt.x - best.pos.x) * 180) / Math.PI + 360) % 360;
  const delta = normAngleDelta(bearingDeg, Number(best.pos.headingDeg || 0));
  const turnDirection = Math.abs(delta) < 10 ? 'hold' : (delta > 0 ? 'right' : 'left');

  return {
    fromCameraId: cameraId,
    toCameraId: best.cam.id,
    toCameraName: best.cam.name,
    toChannel: Number(best.cam.channel) + 1,
    predictedPt,
    bearingDeg: Math.round(bearingDeg),
    turnDirection,
    turnAngleDeg: Math.round(delta),
    physicalMove: Boolean(best.cam.ptzEnabled),
    reason: `Predicted trajectory → ${best.cam.name} (${Math.round(bearingDeg)}°)`
  };
}

function getActiveHandoff() {
  if (activeHandoff && Date.now() > activeHandoff.expiresAtMs) {
    activeHandoff = null;
  }
  return activeHandoff;
}

/**
 * Orchestrates active camera PTZ step + Home (OG position) reset timer + Neighbor predictive handoff.
 * Never claims a fixed (non-PTZ) camera physically rotated — instead broadcasts map wake/handoff only.
 */
async function processPtzTracking({ camera, bbox, trail, label, sendPtzFn, broadcastSse }) {
  if (!camera) return { ok: false, skipped: true };
  const cfg = loadPtzConfig();
  if (!cfg.autoTrackEnabled && !cfg.predictiveHandoff) {
    return { ok: true, skipped: true, reason: 'Tracking & handoff disabled' };
  }

  const now = Date.now();
  const result = { ok: true, cameraId: camera.id, physicalMove: false, command: null, handoff: null };

  // 1. Active camera physical PTZ step (ONLY if ptzEnabled === true)
  if (cfg.autoTrackEnabled && camera.ptzEnabled) {
    const cmd = computeTrackCommand(bbox, cfg.deadzonePct);
    const prevCmdMs = lastCommandAt.get(camera.id) || 0;
    if (cmd && now - prevCmdMs >= cfg.stepCooldownMs) {
      lastCommandAt.set(camera.id, now);
      result.command = cmd;
      result.physicalMove = true;
      if (sendPtzFn) {
        await sendPtzFn(camera, cmd).catch(() => {});
      }
      // Schedule stop + OG Home return reset after object leaves / stays quiet
      if (homeTimers.has(camera.id)) clearTimeout(homeTimers.get(camera.id));
      const t = setTimeout(async () => {
        homeTimers.delete(camera.id);
        if (sendPtzFn) await sendPtzFn(camera, cfg.homePreset || 'preset_1').catch(() => {});
        if (broadcastSse) {
          broadcastSse('ptz_event', {
            kind: 'home_reset',
            cameraId: camera.id,
            cameraName: camera.name,
            preset: cfg.homePreset || 'preset_1',
            timestamp: new Date().toISOString()
          });
        }
      }, cfg.returnDelaySec * 1000);
      t.unref?.();
      homeTimers.set(camera.id, t);
    }
  }

  // 2. Neighbor camera predictive handoff
  if (cfg.predictiveHandoff) {
    const map = loadMap();
    const allCams = loadConfig().cameras || [];
    const handoff = predictNeighborHandoff({ cameraId: camera.id, trail, bbox, map, cameras: allCams, ptzCfg: cfg });
    if (handoff) {
      result.handoff = handoff;
      activeHandoff = {
        ...handoff,
        label: label || 'Moving Object',
        expiresAtMs: now + 8000,
        timestamp: new Date().toISOString()
      };
      // If the predicted neighbor camera IS motorized PTZ, physically rotate toward the predicted bearing!
      const neighborCam = allCams.find((c) => c.id === handoff.toCameraId);
      if (neighborCam && neighborCam.ptzEnabled && handoff.turnDirection !== 'hold' && sendPtzFn) {
        const prevNbMs = lastCommandAt.get(neighborCam.id) || 0;
        if (now - prevNbMs >= cfg.stepCooldownMs) {
          lastCommandAt.set(neighborCam.id, now);
          await sendPtzFn(neighborCam, handoff.turnDirection).catch(() => {});
          // Also schedule neighbor return to its OG home position after quiet delay
          if (homeTimers.has(neighborCam.id)) clearTimeout(homeTimers.get(neighborCam.id));
          const nt = setTimeout(async () => {
            homeTimers.delete(neighborCam.id);
            await sendPtzFn(neighborCam, cfg.homePreset || 'preset_1').catch(() => {});
            if (broadcastSse) {
              broadcastSse('ptz_event', {
                kind: 'home_reset',
                cameraId: neighborCam.id,
                cameraName: neighborCam.name,
                preset: cfg.homePreset || 'preset_1',
                timestamp: new Date().toISOString()
              });
            }
          }, cfg.returnDelaySec * 1000);
          nt.unref?.();
          homeTimers.set(neighborCam.id, nt);
        }
      }
      if (broadcastSse) {
        broadcastSse('ptz_handoff', activeHandoff);
      }
    }
  }

  if (broadcastSse && result.command) {
    broadcastSse('ptz_event', {
      kind: 'track_step',
      cameraId: camera.id,
      cameraName: camera.name,
      command: result.command,
      returnDelaySec: cfg.returnDelaySec,
      timestamp: new Date().toISOString()
    });
  }

  return result;
}

module.exports = {
  loadPtzConfig,
  savePtzConfig,
  computeTrackCommand,
  predictNeighborHandoff,
  getActiveHandoff,
  processPtzTracking
};
