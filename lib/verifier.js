'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, ensureDirs, makeId } = require('./store');

const VERIFIER_CFG_PATH = path.join(DATA_DIR, 'verifier-config.json');
const FP_MEMORY_PATH = path.join(DATA_DIR, 'fp-memory.json');

// Rolling detection history per `${cameraId}:${category}` for temporal consensus & displacement checks
const recentSightings = new Map();
const HISTORY_TTL_MS = 25000;
const MAX_HISTORY_PER_KEY = 12;

function defaultVerifierConfig() {
  return {
    enabled: true,
    minFramesToConfirm: 3,        // Require 3+ sightings inside the window before alerting
    confirmWindowSec: 12,         // Rolling window for counting consecutive sightings
    minConfidencePerson: 0.62,    // Higher floor than raw 0.45 to kill shadow/mailbox guesses
    minConfidencePet: 0.58,
    minConfidenceVehicle: 0.60,
    minVerifyScoreAlert: 0.62,    // Composite multi-method score required for 'notify'
    minVerifyScoreEmergency: 0.80,// Composite score required to allow 'full_alarm' / Emergency
    requireMotionForStatic: true, // Reject completely motionless boxes unless confirmed real
    minDisplacementPct: 0.015,    // Centroid shift >= 1.5% of frame counts as real movement
    minBoxArea: 0.0025,           // Reject tiny bugs / rain specks (<0.25% of frame)
    maxBoxArea: 0.82,             // Reject full-frame glare / headlight wash (>82% of frame)
    fpSuppressThreshold: 0.52,    // IoU overlap with learned False Positive spot to suppress
    emergencyCooldownSec: 30      // Prevent back-to-back emergency storms on the same camera
  };
}

function loadVerifierConfig() {
  ensureDirs();
  try {
    if (!fs.existsSync(VERIFIER_CFG_PATH)) return defaultVerifierConfig();
    const raw = JSON.parse(fs.readFileSync(VERIFIER_CFG_PATH, 'utf8'));
    return {
      ...defaultVerifierConfig(),
      ...raw,
      minFramesToConfirm: Math.max(1, Math.min(8, Number(raw.minFramesToConfirm) || 3)),
      confirmWindowSec: Math.max(4, Math.min(60, Number(raw.confirmWindowSec) || 12)),
      minConfidencePerson: Math.max(0.35, Math.min(0.95, Number(raw.minConfidencePerson) || 0.62)),
      minConfidencePet: Math.max(0.35, Math.min(0.95, Number(raw.minConfidencePet) || 0.58)),
      minConfidenceVehicle: Math.max(0.35, Math.min(0.95, Number(raw.minConfidenceVehicle) || 0.60)),
      minVerifyScoreAlert: Math.max(0.3, Math.min(0.95, Number(raw.minVerifyScoreAlert) || 0.62)),
      minVerifyScoreEmergency: Math.max(0.5, Math.min(0.98, Number(raw.minVerifyScoreEmergency) || 0.80)),
      minDisplacementPct: Math.max(0.005, Math.min(0.15, Number(raw.minDisplacementPct) || 0.015)),
      fpSuppressThreshold: Math.max(0.25, Math.min(0.9, Number(raw.fpSuppressThreshold) || 0.52)),
      emergencyCooldownSec: Math.max(5, Math.min(300, Number(raw.emergencyCooldownSec) || 30))
    };
  } catch {
    return defaultVerifierConfig();
  }
}

function saveVerifierConfig(patch = {}) {
  const cur = loadVerifierConfig();
  const next = {
    ...cur,
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled,
    minFramesToConfirm: patch.minFramesToConfirm !== undefined ? Math.max(1, Math.min(8, Number(patch.minFramesToConfirm) || 3)) : cur.minFramesToConfirm,
    confirmWindowSec: patch.confirmWindowSec !== undefined ? Math.max(4, Math.min(60, Number(patch.confirmWindowSec) || 12)) : cur.confirmWindowSec,
    minConfidencePerson: patch.minConfidencePerson !== undefined ? Math.max(0.35, Math.min(0.95, Number(patch.minConfidencePerson) || 0.62)) : cur.minConfidencePerson,
    minConfidencePet: patch.minConfidencePet !== undefined ? Math.max(0.35, Math.min(0.95, Number(patch.minConfidencePet) || 0.58)) : cur.minConfidencePet,
    minConfidenceVehicle: patch.minConfidenceVehicle !== undefined ? Math.max(0.35, Math.min(0.95, Number(patch.minConfidenceVehicle) || 0.60)) : cur.minConfidenceVehicle,
    minVerifyScoreAlert: patch.minVerifyScoreAlert !== undefined ? Math.max(0.3, Math.min(0.95, Number(patch.minVerifyScoreAlert) || 0.62)) : cur.minVerifyScoreAlert,
    minVerifyScoreEmergency: patch.minVerifyScoreEmergency !== undefined ? Math.max(0.5, Math.min(0.98, Number(patch.minVerifyScoreEmergency) || 0.80)) : cur.minVerifyScoreEmergency,
    requireMotionForStatic: patch.requireMotionForStatic !== undefined ? Boolean(patch.requireMotionForStatic) : cur.requireMotionForStatic,
    minDisplacementPct: patch.minDisplacementPct !== undefined ? Math.max(0.005, Math.min(0.15, Number(patch.minDisplacementPct) || 0.015)) : cur.minDisplacementPct,
    fpSuppressThreshold: patch.fpSuppressThreshold !== undefined ? Math.max(0.25, Math.min(0.9, Number(patch.fpSuppressThreshold) || 0.52)) : cur.fpSuppressThreshold,
    emergencyCooldownSec: patch.emergencyCooldownSec !== undefined ? Math.max(5, Math.min(300, Number(patch.emergencyCooldownSec) || 30)) : cur.emergencyCooldownSec
  };
  ensureDirs();
  fs.writeFileSync(VERIFIER_CFG_PATH, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function defaultMemory() {
  return {
    hotspots: [], // { id, cameraId, category, bbox, aspect, kind: 'false_positive'|'confirmed_real', count, note, createdAt, updatedAt }
    stats: {
      totalEvaluated: 0,
      suppressed: 0,
      checking: 0,
      confirmedNotify: 0,
      confirmedEmergency: 0,
      falsePositiveReports: 0,
      realConfirmations: 0
    }
  };
}

function loadMemory() {
  ensureDirs();
  try {
    if (!fs.existsSync(FP_MEMORY_PATH)) return defaultMemory();
    const raw = JSON.parse(fs.readFileSync(FP_MEMORY_PATH, 'utf8'));
    return {
      hotspots: Array.isArray(raw.hotspots) ? raw.hotspots : [],
      stats: { ...defaultMemory().stats, ...(raw.stats || {}) }
    };
  } catch {
    return defaultMemory();
  }
}

function saveMemory(mem) {
  ensureDirs();
  if (mem.hotspots.length > 200) mem.hotspots = mem.hotspots.slice(0, 200);
  fs.writeFileSync(FP_MEMORY_PATH, JSON.stringify(mem, null, 2), 'utf8');
  return mem;
}

function computeIoU(a, b) {
  if (!a || !b) return 0;
  const ax1 = Number(a.x) || 0, ay1 = Number(a.y) || 0;
  const ax2 = ax1 + Math.max(0, Number(a.w) || 0), ay2 = ay1 + Math.max(0, Number(a.h) || 0);
  const bx1 = Number(b.x) || 0, by1 = Number(b.y) || 0;
  const bx2 = bx1 + Math.max(0, Number(b.w) || 0), by2 = by1 + Math.max(0, Number(b.h) || 0);
  const ix1 = Math.max(ax1, bx1), iy1 = Math.max(ay1, by1);
  const ix2 = Math.min(ax2, bx2), iy2 = Math.min(ay2, by2);
  const iw = Math.max(0, ix2 - ix1), ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(0, ax2 - ax1) * Math.max(0, ay2 - ay1);
  const areaB = Math.max(0, bx2 - bx1) * Math.max(0, by2 - by1);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

function bboxCenter(b) {
  return {
    cx: (Number(b?.x) || 0) + (Number(b?.w) || 0) / 2,
    cy: (Number(b?.y) || 0) + (Number(b?.h) || 0) / 2,
    area: Math.max(0, Number(b?.w) || 0) * Math.max(0, Number(b?.h) || 0),
    aspect: (Number(b?.h) || 0) > 0 ? (Number(b?.w) || 0) / Number(b.h) : 1
  };
}

const lastEmergencyByCam = new Map();

/**
 * Multi-method verification protocol:
 * 1. Learned False-Positive Hotspot check (IoU + category + cameraId)
 * 2. Geometry & Aspect-Ratio sanity check (kills bugs/rain/full-frame flashes/weird shapes)
 * 3. Temporal consensus (rolling consecutive frame count)
 * 4. Motion & centroid displacement check (kills static mailboxes/bushes/shadows/parked cars)
 * 5. Multi-signal cross-check (confidence + identity/face/plate + dual-source agreement)
 *
 * Returns: {
 *   verdict: 'suppressed' | 'checking' | 'notify' | 'full_alarm',
 *   score: 0..1,
 *   framesSeen: number,
 *   moved: boolean,
 *   checks: { ... },
 *   reasons: string[],
 *   effectiveAction: 'suppress' | 'quiet_log' | 'notify' | 'full_alarm'
 * }
 */
function verifyDetection({
  cameraId,
  category = 'person',
  confidence = null,
  bbox = null,
  identity = null,
  source = 'unknown', // 'python_yolo' | 'browser_coco' | 'manual' | 'test'
  motionScore = null,
  scheduleAction = 'notify',
  nowMs = Date.now(),
  bypassForManual = false
}) {
  const cfg = loadVerifierConfig();
  const mem = loadMemory();
  mem.stats.totalEvaluated += 1;

  if (!cfg.enabled || bypassForManual || source === 'manual' || source === 'test') {
    saveMemory(mem);
    return {
      verdict: scheduleAction === 'full_alarm' ? 'full_alarm' : (scheduleAction === 'suppress' ? 'suppressed' : scheduleAction),
      score: 1,
      framesSeen: 1,
      moved: true,
      checks: { bypassed: true },
      reasons: [bypassForManual || source === 'manual' || source === 'test' ? 'Manual/test trigger bypassed multi-frame gate' : 'Verifier disabled'],
      effectiveAction: scheduleAction
    };
  }

  const reasons = [];
  const checks = {};

  // Method 1: Geometry & Aspect-Ratio sanity check
  let geometryOk = true;
  let geoInfo = null;
  if (bbox && typeof bbox === 'object') {
    geoInfo = bboxCenter(bbox);
    if (geoInfo.area < cfg.minBoxArea) {
      geometryOk = false;
      reasons.push(`Tiny box (${(geoInfo.area * 100).toFixed(2)}% of frame — likely bug/rain/noise)`);
    } else if (geoInfo.area > cfg.maxBoxArea) {
      geometryOk = false;
      reasons.push(`Oversized box (${(geoInfo.area * 100).toFixed(0)}% of frame — likely glare/headlight wash)`);
    } else if (category === 'person' && (geoInfo.aspect > 1.85 || geoInfo.aspect < 0.14)) {
      geometryOk = false;
      reasons.push(`Unusual person shape (aspect ${geoInfo.aspect.toFixed(2)})`);
    }
  }
  checks.geometryOk = geometryOk;

  // Method 2: Learned False-Positive & Real Confirmation Hotspot Memory
  let matchedFp = null;
  let matchedReal = null;
  let bestFpIoU = 0;
  let bestRealIoU = 0;
  if (bbox) {
    for (const h of mem.hotspots) {
      if (h.cameraId !== cameraId || h.category !== category) continue;
      const iou = computeIoU(bbox, h.bbox);
      if (h.kind === 'false_positive' && iou > bestFpIoU) {
        bestFpIoU = iou;
        matchedFp = h;
      } else if (h.kind === 'confirmed_real' && iou > bestRealIoU) {
        bestRealIoU = iou;
        matchedReal = h;
      }
    }
  }
  const hitFpSpot = Boolean(matchedFp && bestFpIoU >= cfg.fpSuppressThreshold);
  checks.falsePositiveOverlap = Number(bestFpIoU.toFixed(2));
  checks.confirmedRealBoost = Boolean(matchedReal && bestRealIoU >= 0.45);

  // Record sighting in rolling history for Temporal Consensus + Motion/Displacement + Dual-Source agreement
  const key = `${cameraId || 'cam'}:${category}`;
  const list = (recentSightings.get(key) || []).filter((s) => nowMs - s.t <= Math.max(HISTORY_TTL_MS, cfg.confirmWindowSec * 1000));
  list.push({
    t: nowMs,
    bbox,
    cx: geoInfo?.cx ?? 0.5,
    cy: geoInfo?.cy ?? 0.5,
    conf: typeof confidence === 'number' ? confidence : 0.65,
    source,
    motionScore
  });
  if (list.length > MAX_HISTORY_PER_KEY) list.splice(0, list.length - MAX_HISTORY_PER_KEY);
  recentSightings.set(key, list);

  // Count matching sightings inside the confirmation window
  const windowStart = nowMs - cfg.confirmWindowSec * 1000;
  const recent = list.filter((s) => s.t >= windowStart);
  const matchingRegion = bbox
    ? recent.filter((s) => !s.bbox || computeIoU(bbox, s.bbox) >= 0.15 || Math.hypot(s.cx - geoInfo.cx, s.cy - geoInfo.cy) < 0.28)
    : recent;
  const framesSeen = matchingRegion.length;
  const distinctSources = new Set(matchingRegion.map((s) => s.source).filter(Boolean));
  const dualSourceAgreed = distinctSources.size >= 2;
  checks.framesSeen = framesSeen;
  checks.dualSourceAgreed = dualSourceAgreed;

  // Method 3: Motion & Centroid Displacement check
  let maxDisp = 0;
  if (matchingRegion.length >= 2) {
    const first = matchingRegion[0];
    for (const s of matchingRegion) {
      const d = Math.hypot(s.cx - first.cx, s.cy - first.cy);
      if (d > maxDisp) maxDisp = d;
    }
  }
  const hasPixelMotion = typeof motionScore === 'number' ? motionScore >= 0.02 : null;
  const moved = maxDisp >= cfg.minDisplacementPct || hasPixelMotion === true || Boolean(identity && identity.id);
  checks.displacement = Number(maxDisp.toFixed(4));
  checks.hasPixelMotion = hasPixelMotion;
  checks.moved = moved;

  // Method 4: Confidence threshold by class
  const minConf = category === 'person'
    ? cfg.minConfidencePerson
    : (category === 'pet' ? cfg.minConfidencePet : cfg.minConfidenceVehicle);
  const confVal = typeof confidence === 'number' ? confidence : 0.6;
  const confOk = confVal >= minConf;
  checks.confidence = Number(confVal.toFixed(3));
  checks.minConfidence = minConf;
  checks.confOk = confOk;

  // Composite Multi-Method Score (0..1)
  let score = 0;
  score += Math.min(0.35, Math.max(0, (confVal - 0.30) / 0.65) * 0.35);           // Detector confidence (35%)
  score += Math.min(0.28, (framesSeen / Math.max(1, cfg.minFramesToConfirm)) * 0.28); // Temporal persistence (28%)
  score += moved ? 0.20 : 0.0;                                                    // Real movement (20%)
  score += geometryOk ? 0.10 : -0.25;                                             // Shape sanity (10%)
  score += dualSourceAgreed ? 0.12 : 0.0;                                         // Cross-detector bonus (+12%)
  score += identity?.id ? 0.18 : 0.0;                                             // Matched face/plate/appearance (+18%)
  score += checks.confirmedRealBoost ? 0.08 : 0.0;                                // Previously confirmed real spot (+8%)
  if (hitFpSpot) {
    // Allow override ONLY if strong movement + very high confidence + multiple frames
    const strongOverride = moved && confVal >= 0.85 && framesSeen >= cfg.minFramesToConfirm + 1;
    score -= strongOverride ? 0.15 : 0.55;
    reasons.push(strongOverride
      ? `Overrode learned false-positive spot (${matchedFp.count}×) due to strong motion & ${(confVal * 100).toFixed(0)}% conf`
      : `Matched learned false-positive spot (${Math.round(bestFpIoU * 100)}% overlap, marked ${matchedFp.count}×)`);
  }
  score = Math.max(0, Math.min(1, Number(score.toFixed(3))));

  // Decide Verdict & Effective Action (Escalation Ladder!)
  let verdict = 'checking';
  let effectiveAction = 'quiet_log';

  if (scheduleAction === 'suppress' || !geometryOk || (hitFpSpot && score < cfg.minVerifyScoreAlert)) {
    verdict = 'suppressed';
    effectiveAction = 'suppress';
    mem.stats.suppressed += 1;
    if (!reasons.length) reasons.push('Suppressed by schedule or sanity check');
  } else if (framesSeen < cfg.minFramesToConfirm && !identity?.id && !dualSourceAgreed) {
    verdict = 'checking';
    effectiveAction = 'quiet_log';
    mem.stats.checking += 1;
    reasons.push(`Checking (${framesSeen}/${cfg.minFramesToConfirm} frames) — holding alarm until confirmed`);
  } else if (cfg.requireMotionForStatic && !moved && !identity?.id && confVal < 0.88) {
    verdict = 'checking';
    effectiveAction = 'quiet_log';
    mem.stats.checking += 1;
    reasons.push('Static object (no real movement detected) — suppressing alarm');
  } else if (score < cfg.minVerifyScoreAlert) {
    verdict = 'checking';
    effectiveAction = 'quiet_log';
    mem.stats.checking += 1;
    reasons.push(`Low verification score (${Math.round(score * 100)}% < ${Math.round(cfg.minVerifyScoreAlert * 100)}%)`);
  } else if (scheduleAction === 'full_alarm') {
    const prevEmg = lastEmergencyByCam.get(cameraId) || 0;
    const cooling = nowMs - prevEmg < cfg.emergencyCooldownSec * 1000;
    const isDangerIdentity = identity?.statusTag === 'danger' || identity?.statusTag === 'restricted';
    if ((score >= cfg.minVerifyScoreEmergency || isDangerIdentity || dualSourceAgreed) && !cooling) {
      verdict = 'full_alarm';
      effectiveAction = 'full_alarm';
      lastEmergencyByCam.set(cameraId, nowMs);
      mem.stats.confirmedEmergency += 1;
      reasons.push(`Verified emergency (${Math.round(score * 100)}% multi-method score, ${framesSeen} frames${dualSourceAgreed ? ', dual-AI confirmed' : ''})`);
    } else {
      verdict = 'notify';
      effectiveAction = 'notify';
      mem.stats.confirmedNotify += 1;
      reasons.push(cooling
        ? `Emergency cooldown active — downgraded to calm alert`
        : `Confirmed alert (${Math.round(score * 100)}% < ${Math.round(cfg.minVerifyScoreEmergency * 100)}% emergency bar)`);
    }
  } else if (scheduleAction === 'quiet_log') {
    verdict = 'notify';
    effectiveAction = 'quiet_log';
    mem.stats.confirmedNotify += 1;
    reasons.push(`Verified (${Math.round(score * 100)}%) — quiet log per schedule`);
  } else {
    verdict = 'notify';
    effectiveAction = 'notify';
    mem.stats.confirmedNotify += 1;
    reasons.push(`Verified alert (${Math.round(score * 100)}%, ${framesSeen} frames${moved ? ', moving' : ''})`);
  }

  saveMemory(mem);
  return { verdict, score, framesSeen, moved, dualSourceAgreed, checks, reasons, effectiveAction };
}

/**
 * Records Nephew/Niece feedback ('false_positive' or 'confirmed_real') so Auntie learns over time.
 */
function recordFeedback({ cameraId, category = 'person', bbox = null, kind = 'false_positive', note = '' }) {
  const mem = loadMemory();
  const normKind = kind === 'confirmed_real' ? 'confirmed_real' : 'false_positive';
  if (normKind === 'false_positive') mem.stats.falsePositiveReports += 1;
  else mem.stats.realConfirmations += 1;

  const cleanBox = bbox && typeof bbox === 'object'
    ? {
      x: Math.max(0, Math.min(1, Number(bbox.x) || 0)),
      y: Math.max(0, Math.min(1, Number(bbox.y) || 0)),
      w: Math.max(0.02, Math.min(1, Number(bbox.w) || 0.15)),
      h: Math.max(0.02, Math.min(1, Number(bbox.h) || 0.2))
    }
    : null;

  let entry = null;
  if (cleanBox && cameraId) {
    entry = mem.hotspots.find((h) => h.cameraId === cameraId && h.category === category && h.kind === normKind && computeIoU(h.bbox, cleanBox) >= 0.4);
  }
  if (entry) {
    entry.count += 1;
    entry.updatedAt = new Date().toISOString();
    if (note) entry.note = String(note).slice(0, 140);
  } else if (cleanBox && cameraId) {
    entry = {
      id: makeId('fp'),
      cameraId,
      category,
      kind: normKind,
      bbox: cleanBox,
      aspect: Number((cleanBox.w / Math.max(0.01, cleanBox.h)).toFixed(2)),
      count: 1,
      note: String(note || (normKind === 'false_positive' ? 'Marked false positive' : 'Confirmed real target')).slice(0, 140),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    mem.hotspots.unshift(entry);
  }

  saveMemory(mem);
  return { ok: true, entry, stats: mem.stats, totalHotspots: mem.hotspots.length };
}

function listMemory() {
  return loadMemory();
}

function deleteHotspot(id) {
  const mem = loadMemory();
  const before = mem.hotspots.length;
  mem.hotspots = mem.hotspots.filter((h) => h.id !== id);
  saveMemory(mem);
  return mem.hotspots.length < before;
}

function resetMemory() {
  const fresh = defaultMemory();
  saveMemory(fresh);
  recentSightings.clear();
  lastEmergencyByCam.clear();
  return fresh;
}

module.exports = {
  loadVerifierConfig,
  saveVerifierConfig,
  verifyDetection,
  recordFeedback,
  listMemory,
  deleteHotspot,
  resetMemory,
  computeIoU
};
