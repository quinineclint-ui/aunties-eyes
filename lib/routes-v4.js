'use strict';

const fs = require('fs');
const path = require('path');

const {
  MAP_DIR,
  ensureDirs,
  makeId,
  loadConfig,
  saveConfig,
  loadMap,
  saveMap,
  loadIdentities,
  saveKp2pPassword,
  hasKp2pPassword
} = require('./store');
const { computeHomography, groundPointFromBbox, projectCameraPoint } = require('./homography');
const { classifyVehicleText, estimateSpeedMph } = require('./vehicle-intel');
const {
  checkFfmpeg,
  getKp2pStatus,
  handleKp2pStream,
  probeKp2pHello
} = require('./kp2p-bridge');

const VALID_STATUS_TAGS = ['ok', 'watch', 'medical', 'danger', 'restricted', 'sls'];

// In-memory live projected map objects (with short movement trails)
// Cleared automatically after TTL or when user clicks "Clear".
const OBJECT_TTL_MS = 120 * 1000;
const MAX_TRAIL_POINTS = 14;
const liveObjects = new Map();

// Emergency All-Live runtime state (persists previous batteryMode so Exit snaps back cleanly)
// Also drives automatic "All 4 Live on Detection" so rotation & Solar Eco only run when quiet.
let emergencyState = {
  active: false,
  autoDetected: false,
  previousBatteryMode: 'eco',
  reason: '',
  triggerCameraId: null,
  holdUntil: null,
  activatedAt: null
};
let autoRevertTimer = null;

function getEmergencyState() {
  return { ...emergencyState };
}

function clearAutoAllLive(broadcastSse, reason = 'quiet') {
  if (autoRevertTimer) {
    clearTimeout(autoRevertTimer);
    autoRevertTimer = null;
  }
  if (!emergencyState.active || !emergencyState.autoDetected) return false;
  const cfg = loadConfig();
  cfg.solar = cfg.solar || { batteryMode: 'eco', balancedRefreshSec: 300, idleSleepSec: 300 };
  const restoreMode = emergencyState.previousBatteryMode || 'eco';
  cfg.solar.batteryMode = restoreMode;
  saveConfig(cfg);
  emergencyState = {
    active: false,
    autoDetected: false,
    previousBatteryMode: restoreMode,
    reason: '',
    triggerCameraId: null,
    holdUntil: null,
    activatedAt: null
  };
  if (broadcastSse) {
    broadcastSse('emergency', {
      emergency: getEmergencyState(),
      batteryMode: restoreMode,
      endedReason: reason
    });
  }
  return true;
}

function triggerAutoAllLiveForDetection({ cameraId, cameraName, label, holdSec = 20 }, broadcastSse) {
  const sec = Math.max(5, Math.min(300, Number(holdSec) || 20));
  const holdUntilMs = Date.now() + sec * 1000;
  const holdUntilIso = new Date(holdUntilMs).toISOString();
  const cfg = loadConfig();
  cfg.solar = cfg.solar || { batteryMode: 'eco', balancedRefreshSec: 300, idleSleepSec: 300 };

  // If user already latched manual Emergency Live, just keep it active and record trigger camera
  if (emergencyState.active && !emergencyState.autoDetected) {
    emergencyState.triggerCameraId = cameraId || emergencyState.triggerCameraId;
    emergencyState.holdUntil = holdUntilIso;
    if (broadcastSse) {
      broadcastSse('emergency', {
        emergency: getEmergencyState(),
        batteryMode: cfg.solar.batteryMode
      });
    }
    return getEmergencyState();
  }

  const wasActive = emergencyState.active;
  const prevMode = wasActive ? (emergencyState.previousBatteryMode || 'eco') : (cfg.solar.batteryMode || 'eco');
  emergencyState = {
    active: true,
    autoDetected: true,
    previousBatteryMode: prevMode,
    reason: `${label || 'Detection'} on ${cameraName || 'camera'}`.slice(0, 120),
    triggerCameraId: cameraId || null,
    holdUntil: holdUntilIso,
    activatedAt: wasActive ? emergencyState.activatedAt : new Date().toISOString()
  };
  if (cfg.solar.batteryMode !== 'all_live') {
    cfg.solar.batteryMode = 'all_live';
    saveConfig(cfg);
  }

  if (autoRevertTimer) clearTimeout(autoRevertTimer);
  autoRevertTimer = setTimeout(() => {
    clearAutoAllLive(broadcastSse, 'quiet_timeout');
  }, sec * 1000 + 250);
  autoRevertTimer.unref?.();

  if (broadcastSse) {
    broadcastSse('emergency', {
      emergency: getEmergencyState(),
      batteryMode: 'all_live'
    });
  }
  return getEmergencyState();
}

function pruneLiveObjects() {
  const cutoff = Date.now() - OBJECT_TTL_MS;
  const map = loadMap();
  const pinAlerts = map.pinAlerts !== false;
  for (const [id, obj] of liveObjects.entries()) {
    const isPinnedAlert = pinAlerts && (obj.statusTag === 'danger' || obj.statusTag === 'restricted' || obj.alertTier === 'alert');
    if (obj.updatedAtMs < cutoff && !isPinnedAlert) {
      liveObjects.delete(id);
    }
  }
}

function findIdentityForObject(obj, identities) {
  if (!Array.isArray(identities) || !identities.length) return null;
  if (obj.identityId) {
    const byId = identities.find((i) => i.id === obj.identityId);
    if (byId) return byId;
  }
  const needle = String(obj.identityName || obj.label || '').trim().toLowerCase();
  if (needle) {
    return identities.find((i) => String(i.name || '').trim().toLowerCase() === needle) || null;
  }
  return null;
}

function serializeEnrichedObject(o, identities) {
  const ident = findIdentityForObject(o, identities);
  const firstPhoto = ident?.photos?.[0]?.filename;
  const identThumb = firstPhoto
    ? `/api/identities/${encodeURIComponent(ident.id)}/photos/${encodeURIComponent(firstPhoto)}`
    : null;
  const statusTag = ident
    ? (VALID_STATUS_TAGS.includes(ident.statusTag) ? ident.statusTag : 'ok')
    : (VALID_STATUS_TAGS.includes(o.statusTag) ? o.statusTag : 'ok');
  const alertTier = (statusTag === 'danger' || statusTag === 'restricted')
    ? 'alert'
    : (ident?.alertTier || o.alertTier || 'known');
  const ocrText = String(o.ocrText || ident?.ocrText || '').trim();
  const fleet = o.fleet || (ocrText ? classifyVehicleText(ocrText) : null);

  return {
    id: o.id,
    trackKey: o.trackKey,
    cameraId: o.cameraId,
    category: ident?.category || o.category,
    label: ident?.name || o.label,
    identityId: ident?.id || o.identityId || null,
    role: ident?.role || o.role || '',
    plate: ident?.plate || o.plate || '',
    thumbnailUrl: identThumb || o.cropUrl || o.thumbnailUrl || null,
    cropUrl: o.cropUrl || null,
    isIdentified: Boolean(ident),
    statusTag,
    statusLabel: ident ? String(ident.statusLabel || '') : String(o.statusLabel || ''),
    infoPacket: ident ? String(ident.infoPacket || ident.notes || '') : String(o.infoPacket || ''),
    notes: ident ? String(ident.notes || '') : String(o.notes || ''),
    infoUpdatedAt: ident ? (ident.infoUpdatedAt || ident.createdAt || null) : (o.infoUpdatedAt || null),
    ocrText,
    fleet,
    speedMph: typeof o.speedMph === 'number' ? o.speedMph : null,
    vehicleColor: String(ident?.color || o.vehicleColor || ''),
    vehicleMake: String(ident?.make || o.vehicleMake || ''),
    vehicleModel: String(ident?.model || o.vehicleModel || ''),
    yearRange: String(ident?.yearRange || o.yearRange || ''),
    expectedFactory: String(ident?.expectedFactory || o.expectedFactory || ''),
    nonStockTraits: Array.isArray(ident?.nonStockTraits) && ident.nonStockTraits.length
      ? ident.nonStockTraits
      : (Array.isArray(o.nonStockTraits) ? o.nonStockTraits : []),
    alertTier,
    action: o.action,
    x: o.x,
    y: o.y,
    calibrated: o.calibrated,
    simulated: Boolean(o.simulated),
    updatedAt: o.updatedAt,
    updatedAtMs: o.updatedAtMs,
    trail: o.trail
  };
}

function listLiveObjects() {
  pruneLiveObjects();
  const identities = loadIdentities();
  return Array.from(liveObjects.values())
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
    .map((o) => serializeEnrichedObject(o, identities));
}

function upsertMapObjectFromEvent(event, broadcastSse) {
  if (!event || !event.cameraId) return null;
  const map = loadMap();
  const placement = map.cameras?.[event.cameraId];
  if (!placement) return null;

  const framePt = event.bbox
    ? groundPointFromBbox(event.bbox)
    : (event.framePt || { x: 0.5, y: 0.65 });
  const projected = projectCameraPoint(placement, framePt);
  if (!projected) return null;

  const identities = loadIdentities();
  const ident = findIdentityForObject(event, identities);

  const category = ['person', 'pet', 'vehicle'].includes(ident?.category || event.category)
    ? (ident?.category || event.category)
    : 'person';
  const label = ident?.name || event.identityName || event.label || (category === 'vehicle' ? 'Vehicle' : category === 'pet' ? 'Pet' : 'Person');
  const trackKey = `${event.cameraId}:${event.trackId || ident?.id || event.identityId || category}:${label}`;

  pruneLiveObjects();
  let existing = null;
  for (const obj of liveObjects.values()) {
    if (obj.trackKey === trackKey) {
      existing = obj;
      break;
    }
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const cfg = loadConfig();
  const customKeywords = Array.isArray(cfg.vision?.customKeywords) ? cfg.vision.customKeywords : [];
  const nextOcr = String(event.ocrText || '').trim().slice(0, 240);
  const nextFleet = nextOcr ? classifyVehicleText(nextOcr, customKeywords) : null;
  const incomingTraits = Array.isArray(event.nonStockTraits)
    ? event.nonStockTraits.map((s) => String(s).trim().slice(0, 80)).filter(Boolean).slice(0, 12)
    : null;

  if (existing) {
    existing.trail.push({ x: projected.x, y: projected.y, t: nowMs });
    if (existing.trail.length > MAX_TRAIL_POINTS) existing.trail.shift();
    existing.x = projected.x;
    existing.y = projected.y;
    existing.calibrated = projected.calibrated;
    existing.identityId = ident?.id || event.identityId || existing.identityId || null;
    existing.identityName = ident?.name || event.identityName || existing.identityName || '';
    if (event.plate) existing.plate = String(event.plate).toUpperCase().slice(0, 16);
    if (event.cropUrl) existing.cropUrl = event.cropUrl;
    if (event.thumbnailUrl) existing.thumbnailUrl = event.thumbnailUrl;
    if (event.statusTag) existing.statusTag = event.statusTag;
    if (event.statusLabel) existing.statusLabel = event.statusLabel;
    if (event.infoPacket) existing.infoPacket = event.infoPacket;
    if (nextOcr) {
      existing.ocrText = nextOcr;
      existing.fleet = nextFleet;
    }
    if (event.vehicleColor) existing.vehicleColor = String(event.vehicleColor).slice(0, 40);
    if (event.vehicleMake) existing.vehicleMake = String(event.vehicleMake).slice(0, 40);
    if (event.vehicleModel) existing.vehicleModel = String(event.vehicleModel).slice(0, 40);
    if (event.yearRange) existing.yearRange = String(event.yearRange).slice(0, 24);
    if (event.expectedFactory) existing.expectedFactory = String(event.expectedFactory).slice(0, 240);
    if (incomingTraits && incomingTraits.length) existing.nonStockTraits = incomingTraits;
    if (category === 'vehicle' && projected.calibrated) {
      const spd = estimateSpeedMph(existing.trail, map.lotWidthFt, map.lotHeightFt, projected.calibrated);
      if (spd !== null) existing.speedMph = spd;
    } else if (typeof event.speedMph === 'number' && projected.calibrated) {
      existing.speedMph = event.speedMph;
    }
    existing.alertTier = event.alertTier || (event.action === 'full_alarm' ? 'alert' : existing.alertTier || 'known');
    existing.action = event.action || existing.action || 'quiet_log';
    existing.updatedAtMs = nowMs;
    existing.updatedAt = nowIso;
  } else {
    existing = {
      id: makeId('obj'),
      trackKey,
      cameraId: event.cameraId,
      category,
      label,
      identityId: ident?.id || event.identityId || null,
      identityName: ident?.name || event.identityName || '',
      plate: event.plate ? String(event.plate).toUpperCase().slice(0, 16) : '',
      cropUrl: event.cropUrl || null,
      thumbnailUrl: event.thumbnailUrl || null,
      statusTag: event.statusTag || null,
      statusLabel: event.statusLabel || '',
      infoPacket: event.infoPacket || '',
      ocrText: nextOcr,
      fleet: nextFleet,
      speedMph: (category === 'vehicle' && projected.calibrated && typeof event.speedMph === 'number') ? event.speedMph : null,
      vehicleColor: String(event.vehicleColor || '').slice(0, 40),
      vehicleMake: String(event.vehicleMake || '').slice(0, 40),
      vehicleModel: String(event.vehicleModel || '').slice(0, 40),
      yearRange: String(event.yearRange || '').slice(0, 24),
      expectedFactory: String(event.expectedFactory || '').slice(0, 240),
      nonStockTraits: incomingTraits || [],
      alertTier: event.alertTier || (event.action === 'full_alarm' ? 'alert' : (ident || event.identityId ? (ident?.alertTier || 'trusted') : 'alert')),
      action: event.action || 'quiet_log',
      x: projected.x,
      y: projected.y,
      calibrated: projected.calibrated,
      simulated: Boolean(event.simulated),
      updatedAtMs: nowMs,
      updatedAt: nowIso,
      trail: [{ x: projected.x, y: projected.y, t: nowMs }]
    };
    liveObjects.set(existing.id, existing);
  }

  const enriched = serializeEnrichedObject(existing, identities);
  if (broadcastSse) {
    broadcastSse('map_object', { object: enriched });
  }
  return enriched;
}

function safeMapFilePath(filename) {
  const clean = path.basename(String(filename || ''));
  if (!/^[a-zA-Z0-9._-]+$/.test(clean)) return null;
  const resolved = path.resolve(MAP_DIR, clean);
  if (!resolved.startsWith(MAP_DIR + path.sep)) return null;
  return { clean, resolved };
}

function decorateMapPublic(map) {
  return {
    ...map,
    backgroundUrl: map.backgroundFilename
      ? `/api/map/background/${encodeURIComponent(map.backgroundFilename)}`
      : null,
    objects: listLiveObjects()
  };
}

function sanitizeCameraPlacement(raw, prev = {}) {
  const clamp = (v, min, max, fallback) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  };
  const out = {
    x: clamp(raw.x, 0.02, 0.98, prev.x ?? 0.5),
    y: clamp(raw.y, 0.02, 0.98, prev.y ?? 0.5),
    headingDeg: Number.isFinite(Number(raw.headingDeg)) ? ((Number(raw.headingDeg) % 360) + 360) % 360 : (prev.headingDeg ?? 0),
    fovDeg: clamp(raw.fovDeg, 20, 160, prev.fovDeg ?? 75),
    rangePct: clamp(raw.rangePct, 0.1, 0.85, prev.rangePct ?? 0.32),
    calibration: prev.calibration || null
  };
  if (raw.calibration === null) {
    out.calibration = null;
  } else if (raw.calibration && Array.isArray(raw.calibration.srcPoints) && Array.isArray(raw.calibration.dstPoints)) {
    const matrix = computeHomography(raw.calibration.srcPoints, raw.calibration.dstPoints);
    if (matrix) {
      out.calibration = {
        srcPoints: raw.calibration.srcPoints,
        dstPoints: raw.calibration.dstPoints,
        matrix,
        updatedAt: new Date().toISOString()
      };
    }
  }
  return out;
}

async function handleV4Routes({ req, res, url, readJson, sendJson, serveStaticFile, broadcastSse }) {
  const pathname = url.pathname;
  const method = req.method;

  // ---------- KP2P On-Demand Stream Relay (for go2rtc) ----------
  const kp2pStreamMatch = pathname.match(/^\/api\/kp2p\/stream\/(\d+)\/(\d+)$/);
  if (kp2pStreamMatch && method === 'GET') {
    await handleKp2pStream(req, res, Number(kp2pStreamMatch[1]), Number(kp2pStreamMatch[2]));
    return true;
  }

  if (pathname === '/api/kp2p/status' && method === 'GET') {
    await checkFfmpeg();
    return sendJson(res, 200, getKp2pStatus());
  }

  if (pathname === '/api/kp2p/password' && method === 'POST') {
    const body = await readJson(req);
    const saved = saveKp2pPassword(body.password || '');
    return sendJson(res, 200, { ok: true, hasPassword: saved });
  }

  if (pathname === '/api/kp2p/test' && method === 'POST') {
    const body = await readJson(req);
    const cfg = loadConfig();
    const host = String(body.host || cfg.nvr?.host || '').trim();
    const port = Number(body.port || cfg.nvr?.kp2pPort || 10000);
    if (!host) return sendJson(res, 400, { error: 'Enter your HomeBase IP address first' });
    const [hello, ff] = await Promise.all([probeKp2pHello(host, port), checkFfmpeg(true)]);
    return sendJson(res, 200, {
      host,
      port,
      hello,
      ffmpeg: { available: ff.available, version: ff.version },
      hasPassword: hasKp2pPassword()
    });
  }

  // ---------- Emergency All-Live Mode ----------
  if (pathname === '/api/emergency' && method === 'GET') {
    return sendJson(res, 200, getEmergencyState());
  }

  if (pathname === '/api/emergency' && method === 'POST') {
    const body = await readJson(req);
    const cfg = loadConfig();
    cfg.solar = cfg.solar || { batteryMode: 'eco', balancedRefreshSec: 300, idleSleepSec: 300 };
    const wantActive = Boolean(body.active);

    if (wantActive && (!emergencyState.active || emergencyState.autoDetected)) {
      if (autoRevertTimer) {
        clearTimeout(autoRevertTimer);
        autoRevertTimer = null;
      }
      const prevMode = emergencyState.active ? (emergencyState.previousBatteryMode || 'eco') : (cfg.solar.batteryMode || 'eco');
      emergencyState = {
        active: true,
        autoDetected: false,
        previousBatteryMode: prevMode,
        reason: String(body.reason || 'Manual emergency view').slice(0, 120),
        triggerCameraId: null,
        holdUntil: null,
        activatedAt: new Date().toISOString()
      };
      cfg.solar.batteryMode = 'all_live';
      saveConfig(cfg);
    } else if (!wantActive && emergencyState.active) {
      if (autoRevertTimer) {
        clearTimeout(autoRevertTimer);
        autoRevertTimer = null;
      }
      cfg.solar.batteryMode = emergencyState.previousBatteryMode || 'eco';
      saveConfig(cfg);
      emergencyState = {
        active: false,
        autoDetected: false,
        previousBatteryMode: cfg.solar.batteryMode,
        reason: '',
        triggerCameraId: null,
        holdUntil: null,
        activatedAt: null
      };
    }

    broadcastSse('emergency', {
      emergency: getEmergencyState(),
      batteryMode: cfg.solar.batteryMode
    });
    return sendJson(res, 200, {
      ok: true,
      emergency: getEmergencyState(),
      batteryMode: cfg.solar.batteryMode
    });
  }

  // ---------- Overhead Property Map ----------
  if (pathname === '/api/map' && method === 'GET') {
    const map = loadMap();
    return sendJson(res, 200, decorateMapPublic(map));
  }

  if (pathname === '/api/map' && method === 'PUT') {
    const body = await readJson(req);
    const map = loadMap();
    if (body.sideBySide !== undefined) map.sideBySide = Boolean(body.sideBySide);
    if (body.showTrails !== undefined) map.showTrails = Boolean(body.showTrails);
    if (body.showFovCones !== undefined) map.showFovCones = Boolean(body.showFovCones);
    if (body.showLabels !== undefined) map.showLabels = Boolean(body.showLabels);
    if (body.pinAlerts !== undefined) map.pinAlerts = Boolean(body.pinAlerts);
    if (['auto', 'sun', 'shade', 'night', 'rain', 'snow', 'fog', 'off'].includes(body.weatherFilter)) {
      map.weatherFilter = body.weatherFilter;
    }
    if (body.lat === null || body.lat === '') map.lat = null;
    else if (Number.isFinite(Number(body.lat))) map.lat = Math.max(-90, Math.min(90, Number(body.lat)));
    if (body.lon === null || body.lon === '') map.lon = null;
    else if (Number.isFinite(Number(body.lon))) map.lon = Math.max(-180, Math.min(180, Number(body.lon)));
    if (Number.isFinite(Number(body.speedLimitMph))) {
      map.speedLimitMph = Math.max(3, Math.min(80, Number(body.speedLimitMph)));
    }
    if (Number.isFinite(Number(body.lotWidthFt))) map.lotWidthFt = Math.max(10, Math.min(5000, Number(body.lotWidthFt)));
    if (Number.isFinite(Number(body.lotHeightFt))) map.lotHeightFt = Math.max(10, Math.min(5000, Number(body.lotHeightFt)));
    if (body.cameras && typeof body.cameras === 'object') {
      for (const [camId, raw] of Object.entries(body.cameras)) {
        if (!raw || typeof raw !== 'object') continue;
        map.cameras[camId] = sanitizeCameraPlacement(raw, map.cameras[camId] || {});
      }
    }
    saveMap(map);
    const decorated = decorateMapPublic(map);
    broadcastSse('map_updated', { map: decorated });
    return sendJson(res, 200, decorated);
  }

  if (pathname === '/api/map/background' && method === 'POST') {
    ensureDirs();
    const body = await readJson(req);
    const match = String(body.dataUrl || '').match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/);
    if (!match) return sendJson(res, 400, { error: 'Expected PNG, JPEG, or WebP image dataUrl' });
    const buf = Buffer.from(match[2], 'base64');
    if (buf.length > 10 * 1024 * 1024) {
      return sendJson(res, 400, { error: 'Map background image must be under 10 MB' });
    }
    const ext = match[1] === 'jpeg' || match[1] === 'jpg' ? 'jpg' : match[1];
    const filename = `property-map-${Date.now()}.${ext}`;
    const map = loadMap();
    if (map.backgroundFilename) {
      const prev = safeMapFilePath(map.backgroundFilename);
      if (prev && fs.existsSync(prev.resolved)) fs.unlinkSync(prev.resolved);
    }
    fs.writeFileSync(path.join(MAP_DIR, filename), buf);
    map.backgroundFilename = filename;
    saveMap(map);
    const decorated = decorateMapPublic(map);
    broadcastSse('map_updated', { map: decorated });
    return sendJson(res, 200, decorated);
  }

  if (pathname === '/api/map/background' && method === 'DELETE') {
    const map = loadMap();
    if (map.backgroundFilename) {
      const prev = safeMapFilePath(map.backgroundFilename);
      if (prev && fs.existsSync(prev.resolved)) fs.unlinkSync(prev.resolved);
      map.backgroundFilename = null;
      saveMap(map);
    }
    const decorated = decorateMapPublic(map);
    broadcastSse('map_updated', { map: decorated });
    return sendJson(res, 200, decorated);
  }

  const bgMatch = pathname.match(/^\/api\/map\/background\/([^/]+)$/);
  if (bgMatch && method === 'GET') {
    const info = safeMapFilePath(decodeURIComponent(bgMatch[1]));
    if (!info || !fs.existsSync(info.resolved)) return sendJson(res, 404, { error: 'Map background not found' });
    return serveStaticFile(res, info.resolved);
  }

  const calMatch = pathname.match(/^\/api\/map\/calibrate\/([^/]+)$/);
  if (calMatch) {
    const camId = decodeURIComponent(calMatch[1]);
    const map = loadMap();
    if (!map.cameras[camId]) {
      map.cameras[camId] = sanitizeCameraPlacement({});
    }
    if (method === 'POST') {
      const body = await readJson(req);
      const matrix = computeHomography(body.srcPoints, body.dstPoints);
      if (!matrix) {
        return sendJson(res, 400, { error: 'Pick 4 distinct, non-collinear landmark points on both the camera view and the overhead map.' });
      }
      map.cameras[camId].calibration = {
        srcPoints: body.srcPoints.map((p) => ({ x: Number(p.x), y: Number(p.y) })),
        dstPoints: body.dstPoints.map((p) => ({ x: Number(p.x), y: Number(p.y) })),
        matrix,
        updatedAt: new Date().toISOString()
      };
      saveMap(map);
      const decorated = decorateMapPublic(map);
      broadcastSse('map_updated', { map: decorated });
      return sendJson(res, 200, decorated);
    }
    if (method === 'DELETE') {
      map.cameras[camId].calibration = null;
      saveMap(map);
      const decorated = decorateMapPublic(map);
      broadcastSse('map_updated', { map: decorated });
      return sendJson(res, 200, decorated);
    }
  }

  if (pathname === '/api/map/objects' && method === 'GET') {
    return sendJson(res, 200, { objects: listLiveObjects() });
  }

  if (pathname === '/api/map/objects' && method === 'DELETE') {
    liveObjects.clear();
    broadcastSse('map_objects_cleared', {});
    return sendJson(res, 200, { ok: true, objects: [] });
  }

  if (pathname === '/api/map/test-object' && method === 'POST') {
    const body = await readJson(req);
    const cfg = loadConfig();
    const camId = body.cameraId || cfg.cameras?.[0]?.id || 'cam_driveway';
    const category = ['person', 'pet', 'vehicle'].includes(body.category) ? body.category : 'person';
    const label = String(body.label || (category === 'pet' ? 'Buddy' : category === 'vehicle' ? 'Unknown Car' : 'Visitor')).slice(0, 48);
    const framePt = body.framePt || {
      x: 0.2 + Math.random() * 0.6,
      y: 0.35 + Math.random() * 0.5
    };
    const obj = upsertMapObjectFromEvent({
      cameraId: camId,
      category,
      label,
      identityId: body.identityId || null,
      identityName: body.identityName || '',
      thumbnailUrl: typeof body.thumbnailUrl === 'string' ? body.thumbnailUrl : null,
      statusTag: VALID_STATUS_TAGS.includes(body.statusTag) ? body.statusTag : undefined,
      statusLabel: typeof body.statusLabel === 'string' ? body.statusLabel.slice(0, 60) : '',
      infoPacket: typeof body.infoPacket === 'string' ? body.infoPacket.slice(0, 2000) : '',
      trackId: body.trackId || body.identityId || `sim_${category}`,
      alertTier: body.alertTier || (category === 'pet' ? 'trusted' : 'alert'),
      action: body.action || (category === 'pet' ? 'suppress' : 'notify'),
      framePt,
      simulated: true
    }, broadcastSse);
    if (!obj) return sendJson(res, 404, { error: 'Camera placement not found on map' });
    return sendJson(res, 201, { ok: true, object: obj });
  }

  return false;
}

module.exports = {
  getEmergencyState,
  triggerAutoAllLiveForDetection,
  clearAutoAllLive,
  listLiveObjects,
  upsertMapObjectFromEvent,
  decorateMapPublic,
  handleV4Routes
};
