'use strict';

const http = require('http');
const https = require('https');
const net = require('net');
const fs = require('fs');
const path = require('path');

const {
  SNAPSHOTS_DIR,
  IDENTITIES_DIR,
  CROPS_DIR,
  ensureDirs,
  makeId,
  defaultRotation,
  loadConfig,
  saveConfig,
  loadIdentities,
  saveIdentities,
  loadSchedules,
  saveSchedules,
  loadLighting,
  saveLighting,
  loadEvents,
  saveEvents,
  appendEvent,
  clearEvents,
  sanitizeStreamKey,
  saveDataUrlImage,
  listSnapshots
} = require('./lib/store');

const {
  GO2RTC_BASE_URL,
  buildCameraUrls,
  maskUrlPassword,
  generateGo2RtcYaml,
  writeGo2RtcYaml,
  getGo2RtcStatus,
  syncGo2RtcStreams,
  testTcpPort,
  probeSnapshotUrl,
  fetchBinary
} = require('./lib/go2rtc');

const {
  isScheduleActiveAt,
  evaluateSchedules,
  sendWebhook
} = require('./lib/rules');

const { sendLightCommand } = require('./lib/lighting');
const { loadAudioProfiles, loadButler, loadMap, saveKp2pPassword, hasKp2pPassword } = require('./lib/store');
const { decorateAudio, decorateButlerPublic, lastFramePath, lastFrameMeta, triggerAudioProfile, handleV3Routes } = require('./lib/routes-v3');
const { getEmergencyState, triggerAutoAllLiveForDetection, listLiveObjects, upsertMapObjectFromEvent, decorateMapPublic, handleV4Routes } = require('./lib/routes-v4');
const { handleV5Routes } = require('./lib/routes-v5');
const { handleV6Routes } = require('./lib/routes-v6');
const { handleV7Routes } = require('./lib/routes-v7');
const { loadDeterrents, pickDeterrentForDetection } = require('./lib/deterrents');
const { processPtzTracking } = require('./lib/ptz-tracker');
const { startSpotlightPattern, stopAllSpotlightPatterns } = require('./lib/spotlight-patterns');
const { handleV8Routes } = require('./lib/routes-v8');
const { loadSentryConfig, startSentrySearch, stopAllSentrySearches, notifyTargetReacquired } = require('./lib/sentry-search');
const { verifyDetection } = require('./lib/verifier');
const { handleV9Routes } = require('./lib/routes-v9');
const { handleV10Routes } = require('./lib/routes-v10');
const { probeKp2pHello, checkFfmpeg, sendControlCommand, shutdownAll: shutdownKp2p } = require('./lib/kp2p-bridge');

// Lost-target Sentry Search timers keyed by cameraId
const sentryLostTimers = new Map();

async function sendPtzCommand(cam, command) {
  if (!cam) return { ok: false, error: 'No camera' };
  const config = loadConfig();
  if (config.mode === 'demo') {
    return { ok: true, mode: 'demo', command, simulated: true };
  }
  if (!cam.ptzEnabled) {
    return { ok: false, skipped: true, error: 'Camera is fixed (PTZ disabled)' };
  }
  const host = cam.host || config.nvr?.host;
  const httpPort = Number(cam.httpPort) || Number(config.nvr?.httpPort) || 80;
  if (!host) return { ok: false, error: 'No NVR/camera host configured for PTZ' };
  const user = encodeURIComponent(cam.username || config.nvr?.username || 'admin');
  const pass = encodeURIComponent(cam.password || config.nvr?.password || '');
  const ch = Number(cam.channel) || 0;
  const cmdMap = { up: 'up', down: 'down', left: 'left', right: 'right', zoom_in: 'zoomin', zoom_out: 'zoomout', stop: 'stop' };
  if (cmdMap[command]) {
    const ptzUrl = `http://${host}:${httpPort}/cgi-bin/hi3510/ptzctrl.cgi?-step=0&-act=${cmdMap[command]}&-chn=${ch}&-usr=${user}&-pwd=${pass}`;
    try {
      await fetchBinary(ptzUrl, 2500);
      return { ok: true, mode: 'live', command };
    } catch (err) {
      return { ok: false, error: `PTZ CGI failed (${err.message})` };
    }
  }
  if (/^preset_[1-4]$/.test(command)) {
    const pNum = command.split('_')[1];
    const presetUrl = `http://${host}:${httpPort}/cgi-bin/hi3510/preset.cgi?-act=goto&-number=${pNum}&-chn=${ch}&-usr=${user}&-pwd=${pass}`;
    try {
      await fetchBinary(presetUrl, 2500);
      return { ok: true, mode: 'live', command, preset: pNum };
    } catch (err) {
      return { ok: false, error: `PTZ preset failed (${err.message})` };
    }
  }
  return { ok: false, error: 'Unsupported PTZ command' };
}

// Active alert lighting state & auto-revert timers
let activeLightAlert = null; // { sceneId, sceneName, color, pattern, lightIds, expiresAt, reason }
let lightRevertTimer = null;

function decorateLight(light) {
  return { ...light, hasToken: Boolean(light.token), token: '' };
}

async function restoreAllLights(reason = 'manual') {
  if (lightRevertTimer) {
    clearTimeout(lightRevertTimer);
    lightRevertTimer = null;
  }
  const cfg = loadConfig();
  stopAllSpotlightPatterns({
    sendControlFn: sendControlCommand,
    broadcastSse,
    isDemo: cfg.mode !== 'live',
    reason
  });
  for (const t of sentryLostTimers.values()) clearTimeout(t);
  sentryLostTimers.clear();
  stopAllSentrySearches({
    sendPtzFn: sendPtzCommand,
    broadcastSse,
    reason,
    resetHome: true
  });
  const lighting = loadLighting();
  const prev = activeLightAlert;
  activeLightAlert = null;

  const targetIds = prev?.lightIds?.length ? new Set(prev.lightIds) : new Set(lighting.lights.map((l) => l.id));
  const targets = lighting.lights.filter((l) => targetIds.has(l.id));
  const results = await Promise.all(
    targets.map((l) => sendLightCommand(l, { turnOff: true }).catch((err) => ({ ok: false, lightId: l.id, error: err.message })))
  );
  broadcastSse('lighting', { active: null, reason, results });
  return { ok: true, results };
}

async function triggerLightScene(sceneId, reason = 'Schedule alert') {
  const lighting = loadLighting();
  const scene = lighting.scenes.find((s) => s.id === sceneId);
  if (!scene) return { ok: false, error: 'Lighting scene not found' };
  const targets = lighting.lights.filter((l) => (scene.lightIds || []).includes(l.id));
  if (targets.length === 0) return { ok: false, error: 'No lights assigned to this scene' };

  const results = await Promise.all(
    targets.map((l) => sendLightCommand(l, {
      color: scene.color,
      brightness: scene.brightness,
      pattern: scene.pattern
    }).catch((err) => ({ ok: false, lightId: l.id, name: l.name, error: err.message })))
  );

  if (lightRevertTimer) {
    clearTimeout(lightRevertTimer);
    lightRevertTimer = null;
  }

  const durationSec = Math.max(5, Math.min(3600, Number(scene.durationSec) || 30));
  activeLightAlert = {
    sceneId: scene.id,
    sceneName: scene.name,
    color: scene.color,
    brightness: scene.brightness,
    pattern: scene.pattern,
    lightIds: targets.map((l) => l.id),
    lightNames: targets.map((l) => l.name),
    reason,
    startedAt: new Date().toISOString(),
    expiresAt: scene.autoRevert ? new Date(Date.now() + durationSec * 1000).toISOString() : null
  };

  if (scene.autoRevert) {
    lightRevertTimer = setTimeout(() => {
      restoreAllLights('auto_revert').catch(() => {});
    }, durationSec * 1000);
    lightRevertTimer.unref();
  }

  broadcastSse('lighting', { active: activeLightAlert, reason, results });
  return { ok: true, active: activeLightAlert, results };
}

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.webm': 'audio/webm',
  '.ogg': 'audio/ogg',
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};

ensureDirs();
const initialConfig = loadConfig();
loadIdentities();
loadSchedules();
loadEvents();
try {
  writeGo2RtcYaml(initialConfig);
} catch (err) {
  console.warn('Could not write initial go2rtc.yaml:', err.message);
}

// ---------- Live SSE Broadcast ----------
const sseClients = new Set();

function broadcastSse(eventName, data) {
  const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

setInterval(() => {
  for (const res of sseClients) {
    try {
      res.write(': keepalive\n\n');
    } catch {
      sseClients.delete(res);
    }
  }
}, 25000).unref();

// ---------- HTTP Helpers ----------
function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store'
  });
  res.end(text);
}

function readBody(req, limitBytes = 15 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        req.destroy();
        return reject(new Error('Request body too large'));
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error('Invalid JSON body');
    err.status = 400;
    throw err;
  }
}

function safeImagePath(baseDir, filename) {
  const clean = path.basename(String(filename || ''));
  if (!/^[a-zA-Z0-9._-]+\.(png|jpe?g|webp)$/i.test(clean)) return null;
  const resolved = path.resolve(baseDir, clean);
  if (!resolved.startsWith(baseDir + path.sep)) return null;
  return { clean, resolved };
}

function decorateCamera(cam, nvr) {
  const urls = buildCameraUrls(cam, nvr);
  return {
    ...cam,
    hasPassword: Boolean(cam.password || nvr.password),
    password: '',
    streamKey: urls.streamKey,
    mainStreamName: urls.mainStreamName,
    subStreamName: urls.subStreamName,
    maskedMainUrl: maskUrlPassword(urls.mainUrl),
    maskedSubUrl: maskUrlPassword(urls.subUrl),
    maskedSnapshotUrl: maskUrlPassword(urls.snapshotUrl)
  };
}

function decorateSchedule(rule, now = new Date()) {
  return {
    ...rule,
    activeNow: isScheduleActiveAt(rule, now)
  };
}

const VALID_STATUS_TAGS = ['ok', 'watch', 'medical', 'danger', 'restricted'];

function decorateIdentity(item) {
  const photos = (item.photos || []).map((p) => ({
    filename: p.filename,
    createdAt: p.createdAt,
    source: p.source || 'upload',
    url: `/api/identities/${encodeURIComponent(item.id)}/photos/${encodeURIComponent(p.filename)}`
  }));
  const statusTag = VALID_STATUS_TAGS.includes(item.statusTag) ? item.statusTag : 'ok';
  return {
    ...item,
    statusTag,
    statusLabel: String(item.statusLabel || '').slice(0, 60),
    infoPacket: String(item.infoPacket || '').slice(0, 2000),
    infoUpdatedAt: item.infoUpdatedAt || item.createdAt || null,
    thumbnailUrl: photos[0]?.url || null,
    photos
  };
}

async function checkAiWorker(aiWorkerUrl) {
  if (!aiWorkerUrl) return { connected: false };
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL('/health', aiWorkerUrl.replace(/\/+$/, '') + '/');
    } catch {
      return resolve({ connected: false, url: aiWorkerUrl });
    }
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.get(parsed, { timeout: 1200 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          const json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          resolve({ connected: res.statusCode === 200, url: aiWorkerUrl, ...json });
        } catch {
          resolve({ connected: res.statusCode === 200, url: aiWorkerUrl });
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve({ connected: false, url: aiWorkerUrl }));
  });
}

function notifyAiWorkerReload(aiWorkerUrl) {
  if (!aiWorkerUrl) return;
  try {
    const parsed = new URL('/reload', aiWorkerUrl.replace(/\/+$/, '') + '/');
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request(parsed, { method: 'POST', timeout: 1500 }, (res) => res.resume());
    req.on('error', () => {});
    req.end();
  } catch { /* ignore */ }
}

function buildPublicState(config, go2rtcStatus, aiStatus) {
  const now = new Date();
  return {
    siteName: config.siteName || 'My Property',
    mode: config.mode === 'live' ? 'live' : 'demo',
    defaultLayout: config.defaultLayout || 'focus',
    cycleSeconds: Number(config.slideshow?.defaultDurationSec || config.cycleSeconds) || 12,
    slideshow: {
      autoStart: Boolean(config.slideshow?.autoStart),
      defaultDurationSec: Math.max(3, Math.min(180, Number(config.slideshow?.defaultDurationSec || config.cycleSeconds) || 12)),
      pauseOnInteract: config.slideshow?.pauseOnInteract !== false,
      autoSwitchOnDetect: config.slideshow?.autoSwitchOnDetect !== false,
      allLiveOnDetect: config.slideshow?.allLiveOnDetect !== false,
      detectTrigger: ['full_alarm', 'alerts', 'all'].includes(config.slideshow?.detectTrigger) ? config.slideshow.detectTrigger : 'full_alarm',
      detectHoldSec: Math.max(5, Math.min(300, Number(config.slideshow?.detectHoldSec) || 20)),
      fastPrewarm: config.slideshow?.fastPrewarm !== false,
      waitForFirstFrame: config.slideshow?.waitForFirstFrame !== false,
      prewarmLeadSec: Math.max(4, Math.min(25, Number(config.slideshow?.prewarmLeadSec) || 9)),
      warmStandbySec: Math.max(4, Math.min(45, Number(config.slideshow?.warmStandbySec) || 18)),
      maxWaitLoadSec: Math.max(10, Math.min(60, Number(config.slideshow?.maxWaitLoadSec) || 30)),
      autoHdOnDetect: config.slideshow?.autoHdOnDetect !== false,
      batteryAwareRotation: config.slideshow?.batteryAwareRotation !== false
    },
    notifications: {
      soundEnabled: config.notifications?.soundEnabled !== false,
      webhookUrl: config.notifications?.webhookUrl || '',
      webhookFormat: config.notifications?.webhookFormat || 'json',
      aiWorkerUrl: config.notifications?.aiWorkerUrl || 'http://127.0.0.1:8000'
    },
    nvr: {
      host: config.nvr?.host || '',
      port: Number(config.nvr?.port) || 10000,
      httpPort: Number(config.nvr?.httpPort) || 80,
      bubblePort: Number(config.nvr?.bubblePort) || 34567,
      kp2pPort: Number(config.nvr?.kp2pPort) || 10000,
      kp2pTranscode: config.nvr?.kp2pTranscode === 'h264' ? 'h264' : 'copy',
      eseeid: config.nvr?.eseeid || '',
      username: config.nvr?.username || 'admin',
      hasPassword: Boolean(config.nvr?.password) || hasKp2pPassword(),
      hasKp2pPassword: hasKp2pPassword(),
      protocol: config.nvr?.protocol || 'kp2p',
      channels: Number(config.nvr?.channels) || 4
    },
    solar: {
      batteryMode: ['eco', 'balanced', 'all_live'].includes(config.solar?.batteryMode) ? config.solar.batteryMode : 'eco',
      balancedRefreshSec: Math.max(30, Math.min(3600, Number(config.solar?.balancedRefreshSec) || 300)),
      idleSleepSec: Math.max(30, Math.min(3600, Number(config.solar?.idleSleepSec) || 300))
    },
    emergency: getEmergencyState(),
    map: decorateMapPublic(loadMap()),
    cameras: (config.cameras || []).map((c) => ({ ...decorateCamera(c, config.nvr || {}), lastFrame: lastFrameMeta(c.id) })),
    identities: loadIdentities().map(decorateIdentity),
    schedules: loadSchedules().map((r) => decorateSchedule(r, now)),
    lighting: (() => {
      const lt = loadLighting();
      return {
        lights: lt.lights.map(decorateLight),
        scenes: lt.scenes,
        active: activeLightAlert
      };
    })(),
    audioProfiles: loadAudioProfiles().map(decorateAudio),
    butler: decorateButlerPublic(loadButler()),
    go2rtc: go2rtcStatus,
    aiWorker: aiStatus || { connected: false }
  };
}

function proxyHttpToGo2Rtc(req, res, targetPath) {
  let targetUrl;
  try {
    targetUrl = new URL(targetPath, `${GO2RTC_BASE_URL}/`);
  } catch {
    return sendJson(res, 400, { error: 'Invalid proxy path' });
  }
  const client = targetUrl.protocol === 'https:' ? https : http;
  const headers = { ...req.headers, host: targetUrl.host };
  delete headers['accept-encoding'];

  const proxyReq = client.request(
    targetUrl,
    { method: req.method, headers, timeout: 15000 },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res, { end: true });
    }
  );
  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      sendJson(res, 502, { error: `go2rtc unreachable: ${err.message}` });
    } else {
      res.end();
    }
  });
  proxyReq.on('timeout', () => proxyReq.destroy(new Error('go2rtc request timed out')));
  req.pipe(proxyReq, { end: true });
}

function serveStaticFile(res, filePath) {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) return sendText(res, 404, 'Not found');
    const ext = path.extname(filePath).toLowerCase();
    const isCodeAsset = ext === '.html' || ext === '.js' || ext === '.css';
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': isCodeAsset ? 'no-cache' : 'public, max-age=3600'
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

// ---------- Detection Processor ----------
async function processDetection(body) {
  const config = loadConfig();
  const identities = loadIdentities();
  const schedules = loadSchedules();

  const cam = config.cameras.find((c) => c.id === body.cameraId) || config.cameras[0] || null;
  const category = ['person', 'pet', 'vehicle'].includes(body.category) ? body.category : 'person';

  let identity = null;
  if (body.identityId) {
    identity = identities.find((i) => i.id === body.identityId) || null;
  } else if (body.plate) {
    const cleanPlate = String(body.plate).toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleanPlate) {
      identity = identities.find((i) => i.plate && i.plate.toUpperCase().replace(/[^A-Z0-9]/g, '') === cleanPlate) || null;
    }
  }

  let cropUrl = null;
  if (body.cropDataUrl) {
    const saved = saveDataUrlImage(CROPS_DIR, `${cam?.streamKey || 'det'}_${category}`, body.cropDataUrl);
    if (saved) cropUrl = `/api/crops/${encodeURIComponent(saved.filename)}`;
  }

  const timestamp = body.timestamp ? new Date(body.timestamp) : new Date();
  const rawEvaluation = evaluateSchedules(
    schedules,
    { cameraId: cam?.id || body.cameraId || null, category },
    identity,
    timestamp
  );

  const label = identity
    ? identity.name
    : (body.label || `Unknown ${category}`);
  const conf = typeof body.confidence === 'number' ? Math.max(0, Math.min(1, body.confidence)) : null;

  // Multi-method verification & false-positive suppression gate
  const verification = verifyDetection({
    cameraId: cam?.id || body.cameraId || null,
    category,
    confidence: conf,
    bbox: body.bbox && typeof body.bbox === 'object' ? body.bbox : null,
    identity,
    source: body.source || (body.simulated ? 'test' : 'unknown'),
    motionScore: typeof body.motionScore === 'number' ? body.motionScore : null,
    scheduleAction: rawEvaluation.action,
    bypassForManual: Boolean(body.bypassVerifier || body.manual)
  });

  const evaluation = {
    ...rawEvaluation,
    rawAction: rawEvaluation.action,
    action: verification.effectiveAction,
    sound: rawEvaluation.sound && verification.verdict === 'full_alarm',
    webhook: rawEvaluation.webhook && (verification.verdict === 'full_alarm' || verification.verdict === 'notify'),
    lightSceneId: verification.verdict === 'full_alarm' ? rawEvaluation.lightSceneId : null,
    audioProfileId: verification.verdict === 'full_alarm' ? rawEvaluation.audioProfileId : null
  };

  // If this camera was actively running Sentry Search and we reacquired a verified target, stop scanning!
  if (cam && (verification.verdict === 'notify' || verification.verdict === 'full_alarm')) {
    notifyTargetReacquired(cam.id, { sendPtzFn: sendPtzCommand, broadcastSse });
    if (sentryLostTimers.has(cam.id)) {
      clearTimeout(sentryLostTimers.get(cam.id));
      sentryLostTimers.delete(cam.id);
    }
  }

  const actionText = verification.verdict === 'checking'
    ? 'checking'
    : ({
      full_alarm: 'FULL ALARM',
      notify: 'alert',
      quiet_log: 'quiet log',
      suppress: 'suppressed'
    }[evaluation.action] || evaluation.action);

  const event = appendEvent({
    type: 'detection',
    category,
    cameraId: cam?.id || body.cameraId || null,
    cameraName: cam?.name || body.cameraName || 'Camera',
    identityId: identity?.id || null,
    identityName: identity?.name || null,
    label,
    plate: body.plate ? String(body.plate).toUpperCase().slice(0, 16) : (identity?.plate || ''),
    ocrText: body.ocrText ? String(body.ocrText).slice(0, 240) : '',
    vehicleColor: body.vehicleColor ? String(body.vehicleColor).slice(0, 40) : (identity?.color || ''),
    vehicleMake: body.vehicleMake ? String(body.vehicleMake).slice(0, 40) : (identity?.make || ''),
    vehicleModel: body.vehicleModel ? String(body.vehicleModel).slice(0, 40) : (identity?.model || ''),
    yearRange: body.yearRange ? String(body.yearRange).slice(0, 24) : (identity?.yearRange || ''),
    expectedFactory: body.expectedFactory ? String(body.expectedFactory).slice(0, 240) : (identity?.expectedFactory || ''),
    nonStockTraits: Array.isArray(body.nonStockTraits) ? body.nonStockTraits.map((s) => String(s).trim().slice(0, 80)).filter(Boolean).slice(0, 12) : (identity?.nonStockTraits || []),
    confidence: conf,
    ruleId: evaluation.ruleId,
    ruleName: evaluation.ruleName,
    action: evaluation.action,
    verification: {
      verdict: verification.verdict,
      score: verification.score,
      framesSeen: verification.framesSeen,
      moved: verification.moved,
      dualSourceAgreed: Boolean(verification.dualSourceAgreed),
      reasons: verification.reasons.slice(0, 3)
    },
    bbox: body.bbox && typeof body.bbox === 'object' ? body.bbox : null,
    cropUrl,
    message: `${label}${conf !== null ? ` (${Math.round(conf * 100)}%)` : ''}${body.ocrText ? ` · [${String(body.ocrText).slice(0, 40)}]` : ''} · ${actionText}${verification.score < 1 ? ` [${Math.round(verification.score * 100)}%]` : ''}${evaluation.ruleName ? ` via "${evaluation.ruleName}"` : ''}`,
    timestamp: timestamp.toISOString()
  });

  // Project detection onto the Overhead Property Map (skip noise that was suppressed by verifier)
  let mapObj = null;
  if (verification.verdict !== 'suppressed') {
    try {
      mapObj = upsertMapObjectFromEvent({
        ...event,
        trackId: body.trackId || body.identityId || `${category}`,
        alertTier: identity?.alertTier || (evaluation.action === 'full_alarm' ? 'alert' : 'known'),
        simulated: Boolean(body.simulated)
      }, broadcastSse);
    } catch (err) {
      console.warn('Map projection skipped:', err.message);
    }
  }

  // Optional physical PTZ tracking + Home reset + Neighbor camera predictive handoff (only on confirmed targets)
  let ptzResult = null;
  if (verification.verdict === 'notify' || verification.verdict === 'full_alarm') {
    try {
      if (cam) {
        ptzResult = await processPtzTracking({
          camera: cam,
          bbox: event.bbox,
          trail: mapObj?.trail || [],
          label,
          sendPtzFn: sendPtzCommand,
          broadcastSse
        });
      }
    } catch (err) {
      console.warn('PTZ tracking skipped:', err.message);
    }
  }

  // Wake all 4 cameras live & pause Rotate / Solar Saver ONLY when detection passes verification & matches detectTrigger
  try {
    const triggerMode = ['full_alarm', 'alerts', 'all'].includes(config.slideshow?.detectTrigger)
      ? config.slideshow.detectTrigger
      : 'full_alarm';
    const matchesTrigger = triggerMode === 'full_alarm'
      ? evaluation.action === 'full_alarm'
      : (triggerMode === 'all' ? (verification.verdict !== 'suppressed' && verification.verdict !== 'checking') : (evaluation.action === 'full_alarm' || evaluation.action === 'notify'));
    if (config.slideshow?.allLiveOnDetect !== false && matchesTrigger) {
      triggerAutoAllLiveForDetection({
        cameraId: event.cameraId,
        cameraName: event.cameraName,
        label,
        holdSec: Math.max(5, Math.min(300, Number(config.slideshow?.detectHoldSec) || 20))
      }, broadcastSse);
    }
  } catch (err) {
    console.warn('Auto all-live trigger skipped:', err.message);
  }

  // Push live to connected browsers via SSE
  broadcastSse('detection', {
    event,
    evaluation,
    verification,
    soundEnabled: config.notifications?.soundEnabled !== false && evaluation.sound
  });

  // Optional webhook dispatch
  if (evaluation.webhook && config.notifications?.webhookUrl) {
    sendWebhook(config.notifications.webhookUrl, config.notifications.webhookFormat || 'json', {
      title: `Auntie's Eyes: ${actionText.toUpperCase()} — ${event.cameraName}`,
      message: event.message,
      camera: event.cameraName,
      category,
      identity: identity?.name || null,
      rule: evaluation.ruleName,
      action: evaluation.action,
      timestamp: event.timestamp
    }).catch((err) => console.warn('Webhook delivery failed:', err.message));
  }

  // Optional linked in-house lighting alert scene
  let lightingResult = null;
  if (evaluation.lightSceneId) {
    lightingResult = await triggerLightScene(evaluation.lightSceneId, `${event.cameraName}: ${label}`).catch((err) => ({ ok: false, error: err.message }));
  }

  // Optional synced speaker alert (klaxon / voice TTS)
  let audioResult = null;
  if (evaluation.audioProfileId) {
    audioResult = await triggerAudioProfile(
      evaluation.audioProfileId,
      { name: label, camera: event.cameraName, rule: evaluation.ruleName || 'Security alert' },
      broadcastSse
    ).catch((err) => ({ ok: false, error: err.message }));
  }

  // Optional selectable audio deterrent (only when verified — never fires on unconfirmed/checking noise!)
  let deterrentResult = null;
  if (verification.verdict === 'notify' || verification.verdict === 'full_alarm') {
    try {
      deterrentResult = pickDeterrentForDetection({
        identity,
        category,
        evaluation,
        cameraId: event.cameraId
      });
      if (deterrentResult) {
        broadcastSse('deterrent', {
          ...deterrentResult,
          cameraId: event.cameraId,
          cameraName: event.cameraName
        });
        const detCfg = loadDeterrents();
        if (detCfg.flashCameraLight && cam) {
          deterrentResult.spotlight = startSpotlightPattern({
            camera: cam,
            pattern: detCfg.spotlightPattern || 'alert_flash',
            durationSec: detCfg.spotlightDurationSec || 20,
            mode: config.mode || 'demo',
            sendControlFn: sendControlCommand,
            broadcastSse,
            reason: `deterrent:${deterrentResult.preset.name}`
          });
        }
      }
    } catch (err) {
      console.warn('Deterrent trigger skipped:', err.message);
    }
  }

  // Arm Sentry Search lost-target sweep if an alert target disappears during active alerting
  try {
    const sentryCfg = loadSentryConfig();
    if (cam && sentryCfg.enabled && sentryCfg.triggerOnLostAlert && (evaluation.action === 'full_alarm' || (getEmergencyState().active && evaluation.action === 'notify'))) {
      if (sentryLostTimers.has(cam.id)) clearTimeout(sentryLostTimers.get(cam.id));
      const t = setTimeout(() => {
        sentryLostTimers.delete(cam.id);
        startSentrySearch({
          camera: cam,
          targetLabel: label,
          reason: 'target_lost_during_alert',
          sendPtzFn: sendPtzCommand,
          broadcastSse
        });
      }, sentryCfg.lostAfterSec * 1000);
      t.unref?.();
      sentryLostTimers.set(cam.id, t);
    }
  } catch (err) {
    console.warn('Sentry search arm skipped:', err.message);
  }

  return { event, evaluation, verification, lightingResult, audioResult, deterrentResult, ptzResult };
}

// ---------- API Router ----------
async function handleApi(req, res, url) {
  const pathname = url.pathname;
  const method = req.method;

  // Proxy go2rtc HTTP API
  if (pathname.startsWith('/go2rtc/')) {
    return proxyHttpToGo2Rtc(req, res, pathname.slice('/go2rtc/'.length) + url.search);
  }

  // Live SSE events stream
  if (pathname === '/api/stream/events' && method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  // Health
  if (pathname === '/api/health' && method === 'GET') {
    const config = loadConfig();
    const [go2rtc, aiWorker] = await Promise.all([
      getGo2RtcStatus(),
      checkAiWorker(config.notifications?.aiWorkerUrl)
    ]);
    return sendJson(res, 200, { ok: true, uptimeSec: Math.round(process.uptime()), go2rtc, aiWorker });
  }

  // Stop server cleanly (loopback-only so remote LAN devices can't shut down the viewer)
  if (pathname === '/api/server/stop' && method === 'POST') {
    const remote = String(req.socket?.remoteAddress || '');
    const isLoopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    if (!isLoopback) {
      return sendJson(res, 403, { error: 'Server stop is only allowed from this computer (localhost).' });
    }
    sendJson(res, 200, { ok: true, message: "Stopping Auntie's Eyes and go2rtc..." });
    setTimeout(() => {
      try { shutdownKp2p(); } catch { /* ignore */ }
      try {
        const goPidPath = path.join(__dirname, 'data', 'go2rtc.pid');
        if (fs.existsSync(goPidPath)) {
          const goPid = Number(String(fs.readFileSync(goPidPath, 'utf8')).trim());
          if (goPid > 0) {
            try { process.kill(goPid, 'SIGTERM'); } catch { /* ignore */ }
          }
          fs.unlinkSync(goPidPath);
        }
        const selfPidPath = path.join(__dirname, 'data', 'eseeview.pid');
        if (fs.existsSync(selfPidPath)) fs.unlinkSync(selfPidPath);
      } catch { /* ignore */ }
      process.exit(0);
    }, 220);
    return;
  }

  // Full app state
  if (pathname === '/api/state' && method === 'GET') {
    const config = loadConfig();
    const [go2rtc, aiWorker] = await Promise.all([
      getGo2RtcStatus(),
      checkAiWorker(config.notifications?.aiWorkerUrl)
    ]);
    return sendJson(res, 200, buildPublicState(config, go2rtc, aiWorker));
  }

  // Update settings (site, mode, slideshow, notifications, NVR)
  if (pathname === '/api/settings' && method === 'PUT') {
    const body = await readJson(req);
    const config = loadConfig();

    if (typeof body.siteName === 'string' && body.siteName.trim()) {
      config.siteName = body.siteName.trim().slice(0, 60);
    }
    if (body.mode === 'demo' || body.mode === 'live') {
      if (config.mode !== body.mode) {
        appendEvent({
          type: 'system',
          message: `Switched view mode to ${body.mode === 'live' ? 'Live EseeCloud NVR' : 'Demo Mode'}`
        });
      }
      config.mode = body.mode;
    }
    if (['1x1', '2x2', '3x3', '4x4', 'focus'].includes(body.defaultLayout)) {
      config.defaultLayout = body.defaultLayout;
    }
    if (body.cycleSeconds !== undefined) {
      const dur = Math.max(3, Math.min(180, Number(body.cycleSeconds) || 12));
      config.cycleSeconds = dur;
      config.slideshow.defaultDurationSec = dur;
    }
    if (body.solar && typeof body.solar === 'object') {
      config.solar = config.solar || { batteryMode: 'eco', balancedRefreshSec: 300, idleSleepSec: 300 };
      if (['eco', 'balanced', 'all_live'].includes(body.solar.batteryMode)) config.solar.batteryMode = body.solar.batteryMode;
      if (body.solar.balancedRefreshSec !== undefined) config.solar.balancedRefreshSec = Math.max(30, Math.min(3600, Number(body.solar.balancedRefreshSec) || 300));
      if (body.solar.idleSleepSec !== undefined) config.solar.idleSleepSec = Math.max(30, Math.min(3600, Number(body.solar.idleSleepSec) || 300));
    }
    if (body.slideshow && typeof body.slideshow === 'object') {
      if (body.slideshow.autoStart !== undefined) config.slideshow.autoStart = Boolean(body.slideshow.autoStart);
      if (body.slideshow.pauseOnInteract !== undefined) config.slideshow.pauseOnInteract = Boolean(body.slideshow.pauseOnInteract);
      if (body.slideshow.autoSwitchOnDetect !== undefined) config.slideshow.autoSwitchOnDetect = Boolean(body.slideshow.autoSwitchOnDetect);
      if (body.slideshow.allLiveOnDetect !== undefined) config.slideshow.allLiveOnDetect = Boolean(body.slideshow.allLiveOnDetect);
      if (['full_alarm', 'alerts', 'all'].includes(body.slideshow.detectTrigger)) {
        config.slideshow.detectTrigger = body.slideshow.detectTrigger;
      }
      if (body.slideshow.detectHoldSec !== undefined) {
        config.slideshow.detectHoldSec = Math.max(5, Math.min(300, Number(body.slideshow.detectHoldSec) || 20));
      }
      if (body.slideshow.fastPrewarm !== undefined) config.slideshow.fastPrewarm = Boolean(body.slideshow.fastPrewarm);
      if (body.slideshow.waitForFirstFrame !== undefined) config.slideshow.waitForFirstFrame = Boolean(body.slideshow.waitForFirstFrame);
      if (body.slideshow.prewarmLeadSec !== undefined) {
        config.slideshow.prewarmLeadSec = Math.max(4, Math.min(25, Number(body.slideshow.prewarmLeadSec) || 9));
      }
      if (body.slideshow.warmStandbySec !== undefined) {
        config.slideshow.warmStandbySec = Math.max(4, Math.min(45, Number(body.slideshow.warmStandbySec) || 18));
      }
      if (body.slideshow.maxWaitLoadSec !== undefined) {
        config.slideshow.maxWaitLoadSec = Math.max(10, Math.min(60, Number(body.slideshow.maxWaitLoadSec) || 30));
      }
      if (body.slideshow.autoHdOnDetect !== undefined) config.slideshow.autoHdOnDetect = Boolean(body.slideshow.autoHdOnDetect);
      if (body.slideshow.batteryAwareRotation !== undefined) config.slideshow.batteryAwareRotation = Boolean(body.slideshow.batteryAwareRotation);
      if (body.slideshow.defaultDurationSec !== undefined) {
        const dur = Math.max(3, Math.min(180, Number(body.slideshow.defaultDurationSec) || 12));
        config.slideshow.defaultDurationSec = dur;
        config.cycleSeconds = dur;
      }
    }
    if (body.notifications && typeof body.notifications === 'object') {
      if (body.notifications.soundEnabled !== undefined) config.notifications.soundEnabled = Boolean(body.notifications.soundEnabled);
      if (typeof body.notifications.webhookUrl === 'string') config.notifications.webhookUrl = body.notifications.webhookUrl.trim();
      if (body.notifications.webhookFormat === 'json' || body.notifications.webhookFormat === 'ntfy') {
        config.notifications.webhookFormat = body.notifications.webhookFormat;
      }
      if (typeof body.notifications.aiWorkerUrl === 'string') config.notifications.aiWorkerUrl = body.notifications.aiWorkerUrl.trim();
    }
    if (body.nvr && typeof body.nvr === 'object') {
      const nextNvr = { ...config.nvr };
      if (typeof body.nvr.host === 'string') nextNvr.host = body.nvr.host.trim();
      if (body.nvr.port !== undefined) nextNvr.port = Number(body.nvr.port) || 554;
      if (body.nvr.httpPort !== undefined) nextNvr.httpPort = Number(body.nvr.httpPort) || 80;
      if (body.nvr.bubblePort !== undefined) nextNvr.bubblePort = Number(body.nvr.bubblePort) || 34567;
      if (typeof body.nvr.username === 'string') nextNvr.username = body.nvr.username.trim();
      if (typeof body.nvr.password === 'string' && body.nvr.password.length > 0) nextNvr.password = body.nvr.password;
      else if (body.nvr.clearPassword === true) nextNvr.password = '';
      if (['rtsp', 'bubble', 'eseecloud', 'custom'].includes(body.nvr.protocol)) nextNvr.protocol = body.nvr.protocol;
      if (body.nvr.channels !== undefined) nextNvr.channels = Math.max(1, Math.min(16, Number(body.nvr.channels) || 4));
      config.nvr = nextNvr;
    }

    saveConfig(config);
    const sync = await syncGo2RtcStreams(config);
    const [go2rtc, aiWorker] = await Promise.all([
      getGo2RtcStatus(),
      checkAiWorker(config.notifications?.aiWorkerUrl)
    ]);
    return sendJson(res, 200, { ...buildPublicState(config, go2rtc, aiWorker), sync });
  }

  // Test webhook notification
  if (pathname === '/api/settings/test-webhook' && method === 'POST') {
    const body = await readJson(req);
    const config = loadConfig();
    const webhookUrl = String(body.webhookUrl || config.notifications?.webhookUrl || '').trim();
    const format = body.webhookFormat || config.notifications?.webhookFormat || 'json';
    if (!webhookUrl) return sendJson(res, 400, { error: 'Enter a webhook URL first' });
    const result = await sendWebhook(webhookUrl, format, {
      title: "Auntie's Eyes Test Alert",
      message: "Test notification from your local Auntie's Eyes camera system.",
      action: 'notify',
      timestamp: new Date().toISOString()
    });
    return sendJson(res, 200, { ok: result.ok, status: result.status });
  }

  // Save per-camera slideshow rotation config in bulk
  if (pathname === '/api/rotation' && method === 'PUT') {
    const body = await readJson(req);
    const config = loadConfig();
    if (body.slideshow && typeof body.slideshow === 'object') {
      if (body.slideshow.autoStart !== undefined) config.slideshow.autoStart = Boolean(body.slideshow.autoStart);
      if (body.slideshow.pauseOnInteract !== undefined) config.slideshow.pauseOnInteract = Boolean(body.slideshow.pauseOnInteract);
      if (body.slideshow.autoSwitchOnDetect !== undefined) config.slideshow.autoSwitchOnDetect = Boolean(body.slideshow.autoSwitchOnDetect);
      if (body.slideshow.allLiveOnDetect !== undefined) config.slideshow.allLiveOnDetect = Boolean(body.slideshow.allLiveOnDetect);
      if (['full_alarm', 'alerts', 'all'].includes(body.slideshow.detectTrigger)) {
        config.slideshow.detectTrigger = body.slideshow.detectTrigger;
      }
      if (body.slideshow.detectHoldSec !== undefined) {
        config.slideshow.detectHoldSec = Math.max(5, Math.min(300, Number(body.slideshow.detectHoldSec) || 20));
      }
      if (body.slideshow.fastPrewarm !== undefined) config.slideshow.fastPrewarm = Boolean(body.slideshow.fastPrewarm);
      if (body.slideshow.waitForFirstFrame !== undefined) config.slideshow.waitForFirstFrame = Boolean(body.slideshow.waitForFirstFrame);
      if (body.slideshow.prewarmLeadSec !== undefined) {
        config.slideshow.prewarmLeadSec = Math.max(4, Math.min(25, Number(body.slideshow.prewarmLeadSec) || 9));
      }
      if (body.slideshow.warmStandbySec !== undefined) {
        config.slideshow.warmStandbySec = Math.max(4, Math.min(45, Number(body.slideshow.warmStandbySec) || 18));
      }
      if (body.slideshow.maxWaitLoadSec !== undefined) {
        config.slideshow.maxWaitLoadSec = Math.max(10, Math.min(60, Number(body.slideshow.maxWaitLoadSec) || 30));
      }
      if (body.slideshow.autoHdOnDetect !== undefined) config.slideshow.autoHdOnDetect = Boolean(body.slideshow.autoHdOnDetect);
      if (body.slideshow.batteryAwareRotation !== undefined) config.slideshow.batteryAwareRotation = Boolean(body.slideshow.batteryAwareRotation);
      if (body.slideshow.defaultDurationSec !== undefined) {
        const dur = Math.max(3, Math.min(180, Number(body.slideshow.defaultDurationSec) || 12));
        config.slideshow.defaultDurationSec = dur;
        config.cycleSeconds = dur;
      }
    }
    if (Array.isArray(body.cameras)) {
      const byId = new Map(body.cameras.map((r) => [r.id, r]));
      for (const cam of config.cameras) {
        const update = byId.get(cam.id);
        if (!update) continue;
        cam.rotation = {
          enabled: update.enabled !== false,
          durationSec: Math.max(3, Math.min(180, Number(update.durationSec) || 12)),
          frequency: Math.max(1, Math.min(10, Number(update.frequency) || 1))
        };
      }
    }
    saveConfig(config);
    const [go2rtc, aiWorker] = await Promise.all([
      getGo2RtcStatus(),
      checkAiWorker(config.notifications?.aiWorkerUrl)
    ]);
    return sendJson(res, 200, buildPublicState(config, go2rtc, aiWorker));
  }

  // Bulk-create NVR channels
  if (pathname === '/api/nvr/apply' && method === 'POST') {
    const body = await readJson(req);
    const config = loadConfig();
    const host = String(body.host || '').trim();
    if (!host) return sendJson(res, 400, { error: 'NVR IP address or hostname is required' });

    const protocol = ['kp2p', 'rtsp', 'bubble', 'eseecloud'].includes(body.protocol) ? body.protocol : 'kp2p';
    const port = Number(body.port) || (protocol === 'kp2p' ? 10000 : protocol === 'bubble' ? 34567 : protocol === 'eseecloud' ? 80 : 554);
    const httpPort = Number(body.httpPort) || 80;
    const username = String(body.username ?? config.nvr.username ?? 'admin').trim();
    const eseeid = String(body.eseeid ?? config.nvr.eseeid ?? '').trim().replace(/[^a-zA-Z0-9]/g, '').slice(0, 32);
    const kp2pTranscode = body.kp2pTranscode === 'h264' ? 'h264' : 'copy';
    const incomingPw = typeof body.password === 'string' && body.password.length > 0 ? body.password : null;

    let storedConfigPassword = '';
    if (protocol === 'kp2p') {
      // Keep KP2P device password exclusively in data/kp2p.pass (never in config.json or go2rtc.yaml)
      if (incomingPw !== null) saveKp2pPassword(incomingPw);
      else if (body.clearPassword) saveKp2pPassword('');
      storedConfigPassword = '';
    } else {
      storedConfigPassword = incomingPw !== null
        ? incomingPw
        : (body.clearPassword ? '' : (config.nvr.password || ''));
    }

    const channels = Math.max(1, Math.min(16, Number(body.channels) || 4));
    const names = Array.isArray(body.names) ? body.names : [];
    const demoFallbacks = ['/demo/driveway.jpg', '/demo/porch.jpg', '/demo/backyard.jpg', '/demo/sidegate.jpg'];

    config.nvr = {
      host, port, httpPort,
      bubblePort: protocol === 'bubble' ? port : (config.nvr.bubblePort || 34567),
      kp2pPort: protocol === 'kp2p' ? port : (config.nvr.kp2pPort || 10000),
      kp2pTranscode,
      eseeid,
      username,
      password: storedConfigPassword,
      protocol,
      channels
    };

    const existingByCh = new Map(config.cameras.map((c) => [Number(c.channel), c]));
    const nextCameras = [];
    for (let ch = 0; ch < channels; ch += 1) {
      const prev = existingByCh.get(ch);
      const label = (names[ch] && String(names[ch]).trim()) || prev?.name || `Camera ${ch + 1}`;
      nextCameras.push({
        id: prev?.id || makeId('cam'),
        name: label.slice(0, 50),
        location: prev?.location || `Channel ${ch + 1}`,
        channel: ch,
        streamKey: sanitizeStreamKey(label, `ch${ch + 1}`),
        protocol, host, port, httpPort, username,
        password: protocol === 'kp2p' ? '' : storedConfigPassword,
        customMainUrl: '', customSubUrl: '', snapshotUrl: '',
        enabled: true,
        ptzEnabled: prev?.ptzEnabled ?? false,
        audioEnabled: prev?.audioEnabled ?? true,
        nightVision: false,
        preferredQuality: ch < 4 ? 'main' : 'sub',
        rotation: prev?.rotation || defaultRotation(12, 1, true),
        demoImage: prev?.demoImage || demoFallbacks[ch % demoFallbacks.length],
        demoResolution: prev?.demoResolution || (protocol === 'kp2p' ? '2560x1440' : '1920x1080'),
        demoCodec: prev?.demoCodec || (protocol === 'kp2p' ? 'H.265' : 'H.264'),
        demoBitrate: prev?.demoBitrate || '2.8 Mbps',
        demoFps: prev?.demoFps || 15,
        createdAt: prev?.createdAt || new Date().toISOString()
      });
    }

    config.cameras = nextCameras;
    if (body.switchToLive !== false) config.mode = 'live';

    saveConfig(config);
    const sync = await syncGo2RtcStreams(config);
    appendEvent({ type: 'system', message: `Applied ${channels}-channel ${protocol.toUpperCase()} NVR preset (${host}:${port})` });
    const [go2rtc, aiWorker] = await Promise.all([
      getGo2RtcStatus(),
      checkAiWorker(config.notifications?.aiWorkerUrl)
    ]);
    return sendJson(res, 200, { ...buildPublicState(config, go2rtc, aiWorker), sync });
  }

  // Test NVR reachability
  if (pathname === '/api/nvr/test' && method === 'POST') {
    const body = await readJson(req);
    const config = loadConfig();
    const host = String(body.host || config.nvr.host || '').trim();
    const protocol = body.protocol || config.nvr.protocol || 'kp2p';
    const port = Number(body.port) || (protocol === 'kp2p' ? 10000 : protocol === 'bubble' ? 34567 : protocol === 'eseecloud' ? 80 : 554);
    const httpPort = Number(body.httpPort) || config.nvr.httpPort || 80;
    const username = body.username !== undefined ? String(body.username) : (config.nvr.username || 'admin');
    const password = typeof body.password === 'string' && body.password.length > 0
      ? body.password
      : (config.nvr.password || '');

    if (!host) return sendJson(res, 400, { error: 'Enter an NVR IP address or hostname to test' });
    let streamPortResult;
    let ffmpegInfo = null;
    if (protocol === 'kp2p') {
      const [hello, ff] = await Promise.all([probeKp2pHello(host, port, 4500), checkFfmpeg(true)]);
      streamPortResult = hello;
      ffmpegInfo = { available: ff.available, version: ff.version };
    } else {
      streamPortResult = await testTcpPort(host, port, 2500);
    }
    const httpPortResult = httpPort !== port ? await testTcpPort(host, httpPort, 2000) : streamPortResult;
    let snapshotResult = null;
    if (httpPortResult.ok && protocol !== 'kp2p') {
      const snapUrl = `http://${host}:${httpPort}/cgi-bin/snapshot.cgi?chn=0&u=${encodeURIComponent(username)}&p=${encodeURIComponent(password)}`;
      snapshotResult = await probeSnapshotUrl(snapUrl, 3000);
    }
    const preview = buildCameraUrls({ channel: 0, protocol, host, port, httpPort, username, password }, config.nvr);
    return sendJson(res, 200, {
      host, protocol, port,
      streamPort: streamPortResult,
      httpPort: httpPortResult,
      snapshot: snapshotResult,
      ffmpeg: ffmpegInfo,
      hasKp2pPassword: hasKp2pPassword(),
      previewMainUrl: maskUrlPassword(preview.mainUrl),
      previewSubUrl: maskUrlPassword(preview.subUrl)
    });
  }

  // Export generated go2rtc.yaml
  if (pathname === '/api/go2rtc/config' && method === 'GET') {
    const config = loadConfig();
    const yaml = generateGo2RtcYaml(config);
    if (url.searchParams.get('format') === 'json') {
      const status = await getGo2RtcStatus();
      return sendJson(res, 200, { yaml, status });
    }
    res.writeHead(200, {
      'Content-Type': 'text/yaml; charset=utf-8',
      'Content-Disposition': 'inline; filename="go2rtc.yaml"',
      'Cache-Control': 'no-store'
    });
    return res.end(yaml);
  }

  // ---------- Identities Library ----------
  if (pathname === '/api/identities' && method === 'GET') {
    return sendJson(res, 200, { identities: loadIdentities().map(decorateIdentity) });
  }

  if (pathname === '/api/identities' && method === 'POST') {
    const body = await readJson(req);
    const name = String(body.name || '').trim();
    if (!name) return sendJson(res, 400, { error: 'Identity name is required' });
    const category = ['person', 'pet', 'vehicle'].includes(body.category) ? body.category : 'person';
    const alertTier = ['trusted', 'known', 'alert'].includes(body.alertTier) ? body.alertTier : 'trusted';

    const list = loadIdentities();
    const item = {
      id: makeId('id'),
      name: name.slice(0, 60),
      category,
      role: String(body.role || (category === 'pet' ? 'dog' : category === 'vehicle' ? 'mine' : 'family')).slice(0, 30),
      alertTier,
      plate: String(body.plate || '').trim().toUpperCase().slice(0, 16),
      color: String(body.color || '').trim().slice(0, 40),
      make: String(body.make || '').trim().slice(0, 40),
      model: String(body.model || '').trim().slice(0, 40),
      yearRange: String(body.yearRange || '').trim().slice(0, 24),
      expectedFactory: String(body.expectedFactory || '').trim().slice(0, 240),
      nonStockTraits: Array.isArray(body.nonStockTraits) ? body.nonStockTraits.map((s) => String(s).trim().slice(0, 80)).filter(Boolean).slice(0, 12) : [],
      deterrentId: typeof body.deterrentId === 'string' ? body.deterrentId.trim().slice(0, 60) : '',
      notes: String(body.notes || '').trim().slice(0, 240),
      statusTag: VALID_STATUS_TAGS.includes(body.statusTag) ? body.statusTag : 'ok',
      statusLabel: String(body.statusLabel || '').trim().slice(0, 60),
      infoPacket: String(body.infoPacket || '').trim().slice(0, 2000),
      infoUpdatedAt: new Date().toISOString(),
      photos: [],
      createdAt: new Date().toISOString()
    };

    if (Array.isArray(body.photos)) {
      for (const dataUrl of body.photos.slice(0, 8)) {
        const saved = saveDataUrlImage(IDENTITIES_DIR, item.id, dataUrl);
        if (saved) item.photos.push({ filename: saved.filename, source: 'upload', createdAt: new Date().toISOString() });
      }
    }

    list.push(item);
    saveIdentities(list);
    notifyAiWorkerReload(loadConfig().notifications?.aiWorkerUrl);
    broadcastSse('map_objects_refresh', { objects: listLiveObjects() });
    return sendJson(res, 201, { identity: decorateIdentity(item) });
  }

  const idPhotoMatch = pathname.match(/^\/api\/identities\/([^/]+)\/photos(?:\/([^/]+))?$/);
  if (idPhotoMatch) {
    const id = decodeURIComponent(idPhotoMatch[1]);
    const filename = idPhotoMatch[2] ? decodeURIComponent(idPhotoMatch[2]) : '';
    const list = loadIdentities();
    const item = list.find((i) => i.id === id);
    if (!item) return sendJson(res, 404, { error: 'Identity not found' });

    if (!filename && method === 'POST') {
      const body = await readJson(req);
      const saved = saveDataUrlImage(IDENTITIES_DIR, item.id, body.dataUrl);
      if (!saved) return sendJson(res, 400, { error: 'Expected base64 image dataUrl' });
      item.photos = item.photos || [];
      item.photos.push({
        filename: saved.filename,
        source: body.source || 'upload',
        createdAt: new Date().toISOString()
      });
      saveIdentities(list);
      notifyAiWorkerReload(loadConfig().notifications?.aiWorkerUrl);
      broadcastSse('map_objects_refresh', { objects: listLiveObjects() });
      return sendJson(res, 201, { identity: decorateIdentity(item) });
    }

    if (filename && method === 'GET') {
      const info = safeImagePath(IDENTITIES_DIR, filename);
      if (!info) return sendJson(res, 400, { error: 'Invalid photo filename' });
      return serveStaticFile(res, info.resolved);
    }

    if (filename && method === 'DELETE') {
      const info = safeImagePath(IDENTITIES_DIR, filename);
      if (!info) return sendJson(res, 400, { error: 'Invalid photo filename' });
      item.photos = (item.photos || []).filter((p) => p.filename !== info.clean);
      if (fs.existsSync(info.resolved)) fs.unlinkSync(info.resolved);
      saveIdentities(list);
      notifyAiWorkerReload(loadConfig().notifications?.aiWorkerUrl);
      broadcastSse('map_objects_refresh', { objects: listLiveObjects() });
      return sendJson(res, 200, { identity: decorateIdentity(item) });
    }
  }

  const idMatch = pathname.match(/^\/api\/identities\/([^/]+)$/);
  if (idMatch) {
    const id = decodeURIComponent(idMatch[1]);
    const list = loadIdentities();
    const idx = list.findIndex((i) => i.id === id);
    if (idx === -1) return sendJson(res, 404, { error: 'Identity not found' });
    const item = list[idx];

    if (method === 'PUT') {
      const body = await readJson(req);
      let infoChanged = false;
      if (typeof body.name === 'string' && body.name.trim()) item.name = body.name.trim().slice(0, 60);
      if (['person', 'pet', 'vehicle'].includes(body.category)) item.category = body.category;
      if (typeof body.role === 'string' && body.role.trim()) item.role = body.role.trim().slice(0, 30);
      if (['trusted', 'known', 'alert'].includes(body.alertTier)) item.alertTier = body.alertTier;
      if (typeof body.plate === 'string') item.plate = body.plate.trim().toUpperCase().slice(0, 16);
      if (typeof body.color === 'string') { item.color = body.color.trim().slice(0, 40); infoChanged = true; }
      if (typeof body.make === 'string') { item.make = body.make.trim().slice(0, 40); infoChanged = true; }
      if (typeof body.model === 'string') { item.model = body.model.trim().slice(0, 40); infoChanged = true; }
      if (typeof body.yearRange === 'string') { item.yearRange = body.yearRange.trim().slice(0, 24); infoChanged = true; }
      if (typeof body.expectedFactory === 'string') { item.expectedFactory = body.expectedFactory.trim().slice(0, 240); infoChanged = true; }
      if (Array.isArray(body.nonStockTraits)) {
        item.nonStockTraits = body.nonStockTraits.map((s) => String(s).trim().slice(0, 80)).filter(Boolean).slice(0, 12);
        infoChanged = true;
      }
      if (typeof body.deterrentId === 'string') { item.deterrentId = body.deterrentId.trim().slice(0, 60); infoChanged = true; }
      if (typeof body.notes === 'string') { item.notes = body.notes.trim().slice(0, 240); infoChanged = true; }
      if (VALID_STATUS_TAGS.includes(body.statusTag)) { item.statusTag = body.statusTag; infoChanged = true; }
      if (typeof body.statusLabel === 'string') { item.statusLabel = body.statusLabel.trim().slice(0, 60); infoChanged = true; }
      if (typeof body.infoPacket === 'string') { item.infoPacket = body.infoPacket.trim().slice(0, 2000); infoChanged = true; }
      if (infoChanged) item.infoUpdatedAt = new Date().toISOString();
      list[idx] = item;
      saveIdentities(list);
      notifyAiWorkerReload(loadConfig().notifications?.aiWorkerUrl);
      broadcastSse('map_objects_refresh', { objects: listLiveObjects() });
      return sendJson(res, 200, { identity: decorateIdentity(item) });
    }

    if (method === 'DELETE') {
      for (const p of item.photos || []) {
        const info = safeImagePath(IDENTITIES_DIR, p.filename);
        if (info && fs.existsSync(info.resolved)) fs.unlinkSync(info.resolved);
      }
      list.splice(idx, 1);
      saveIdentities(list);
      notifyAiWorkerReload(loadConfig().notifications?.aiWorkerUrl);
      broadcastSse('map_objects_refresh', { objects: listLiveObjects() });
      return sendJson(res, 200, { deleted: true });
    }
  }

  // ---------- Behavior Schedules ----------
  if (pathname === '/api/schedules' && method === 'GET') {
    const now = new Date();
    return sendJson(res, 200, { schedules: loadSchedules().map((r) => decorateSchedule(r, now)) });
  }

  if (pathname === '/api/schedules/test' && method === 'POST') {
    const body = await readJson(req);
    const schedules = loadSchedules();
    const identities = loadIdentities();
    const identity = body.identityId ? identities.find((i) => i.id === body.identityId) : null;
    const category = body.category || identity?.category || 'person';
    const day = Number.isInteger(Number(body.day)) ? Number(body.day) : new Date().getDay();
    const [hh, mm] = String(body.time || '23:00').split(':').map(Number);

    const testDate = new Date();
    const deltaDays = (day - testDate.getDay() + 7) % 7;
    testDate.setDate(testDate.getDate() + deltaDays);
    testDate.setHours(Number.isFinite(hh) ? hh : 23, Number.isFinite(mm) ? mm : 0, 0, 0);

    const result = evaluateSchedules(
      schedules,
      { cameraId: body.cameraId || null, category },
      identity,
      testDate
    );
    return sendJson(res, 200, result);
  }

  if (pathname === '/api/schedules' && method === 'POST') {
    const body = await readJson(req);
    const name = String(body.name || '').trim();
    if (!name) return sendJson(res, 400, { error: 'Rule name is required' });
    const list = loadSchedules();
    const rule = {
      id: makeId('sch'),
      name: name.slice(0, 60),
      enabled: body.enabled !== false,
      priority: Math.max(1, Math.min(100, Number(body.priority) || 50)),
      days: Array.isArray(body.days) ? body.days.map(Number).filter((d) => d >= 0 && d <= 6) : [0, 1, 2, 3, 4, 5, 6],
      startTime: String(body.startTime || '22:00'),
      endTime: String(body.endTime || '06:00'),
      cameraIds: Array.isArray(body.cameraIds) ? body.cameraIds.filter(Boolean) : [],
      target: String(body.target || 'any'),
      action: ['full_alarm', 'notify', 'quiet_log', 'suppress'].includes(body.action) ? body.action : 'notify',
      sound: Boolean(body.sound),
      snapshot: Boolean(body.snapshot),
      webhook: Boolean(body.webhook),
      lightSceneId: body.lightSceneId ? String(body.lightSceneId) : null,
      audioProfileId: body.audioProfileId ? String(body.audioProfileId) : null,
      butlerEnabled: Boolean(body.butlerEnabled),
      notes: String(body.notes || '').trim().slice(0, 200)
    };
    list.push(rule);
    saveSchedules(list);
    return sendJson(res, 201, { schedule: decorateSchedule(rule) });
  }

  const schMatch = pathname.match(/^\/api\/schedules\/([^/]+)$/);
  if (schMatch) {
    const id = decodeURIComponent(schMatch[1]);
    const list = loadSchedules();
    const idx = list.findIndex((r) => r.id === id);
    if (idx === -1) return sendJson(res, 404, { error: 'Schedule not found' });
    const rule = list[idx];

    if (method === 'PUT') {
      const body = await readJson(req);
      if (typeof body.name === 'string' && body.name.trim()) rule.name = body.name.trim().slice(0, 60);
      if (body.enabled !== undefined) rule.enabled = Boolean(body.enabled);
      if (body.priority !== undefined) rule.priority = Math.max(1, Math.min(100, Number(body.priority) || 50));
      if (Array.isArray(body.days)) rule.days = body.days.map(Number).filter((d) => d >= 0 && d <= 6);
      if (typeof body.startTime === 'string') rule.startTime = body.startTime;
      if (typeof body.endTime === 'string') rule.endTime = body.endTime;
      if (Array.isArray(body.cameraIds)) rule.cameraIds = body.cameraIds.filter(Boolean);
      if (typeof body.target === 'string') rule.target = body.target;
      if (['full_alarm', 'notify', 'quiet_log', 'suppress'].includes(body.action)) rule.action = body.action;
      if (body.sound !== undefined) rule.sound = Boolean(body.sound);
      if (body.snapshot !== undefined) rule.snapshot = Boolean(body.snapshot);
      if (body.webhook !== undefined) rule.webhook = Boolean(body.webhook);
      if (body.lightSceneId !== undefined) rule.lightSceneId = body.lightSceneId ? String(body.lightSceneId) : null;
      if (body.audioProfileId !== undefined) rule.audioProfileId = body.audioProfileId ? String(body.audioProfileId) : null;
      if (body.butlerEnabled !== undefined) rule.butlerEnabled = Boolean(body.butlerEnabled);
      if (typeof body.notes === 'string') rule.notes = body.notes.trim().slice(0, 200);
      list[idx] = rule;
      saveSchedules(list);
      return sendJson(res, 200, { schedule: decorateSchedule(rule) });
    }

    if (method === 'DELETE') {
      list.splice(idx, 1);
      saveSchedules(list);
      return sendJson(res, 200, { deleted: true });
    }
  }

  // ---------- In-House Lighting Sync ----------
  if (pathname === '/api/lights' && method === 'GET') {
    const data = loadLighting();
    return sendJson(res, 200, { lights: data.lights.map(decorateLight), scenes: data.scenes, active: activeLightAlert });
  }

  if (pathname === '/api/lights/restore' && method === 'POST') {
    const result = await restoreAllLights('manual');
    return sendJson(res, 200, result);
  }

  if (pathname === '/api/lights' && method === 'POST') {
    const body = await readJson(req);
    const name = String(body.name || '').trim();
    if (!name) return sendJson(res, 400, { error: 'Light name is required' });
    const data = loadLighting();
    const light = {
      id: makeId('lt'),
      name: name.slice(0, 60),
      room: String(body.room || 'Indoor').trim().slice(0, 40),
      type: ['demo', 'home_assistant', 'hue', 'wled', 'bond_bridge', 'sonoff_rf', 'broadlink_rm', 'http'].includes(body.type) ? body.type : 'demo',
      host: String(body.host || '').trim(),
      entityId: String(body.entityId || '').trim(),
      token: String(body.token || '').trim(),
      onUrl: String(body.onUrl || '').trim(),
      offUrl: String(body.offUrl || '').trim(),
      httpMethod: String(body.httpMethod || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET'
    };
    data.lights.push(light);
    saveLighting(data);
    return sendJson(res, 201, { light: decorateLight(light) });
  }

  if (pathname === '/api/lights/scenes' && method === 'POST') {
    const body = await readJson(req);
    const name = String(body.name || '').trim();
    if (!name) return sendJson(res, 400, { error: 'Scene name is required' });
    const data = loadLighting();
    const scene = {
      id: makeId('lsc'),
      name: name.slice(0, 60),
      pattern: ['solid', 'pulse', 'flash'].includes(body.pattern) ? body.pattern : 'flash',
      color: String(body.color || '#ef4444'),
      brightness: Math.max(1, Math.min(100, Number(body.brightness) || 100)),
      durationSec: Math.max(5, Math.min(3600, Number(body.durationSec) || 30)),
      autoRevert: body.autoRevert !== false,
      lightIds: Array.isArray(body.lightIds) ? body.lightIds.filter(Boolean) : []
    };
    data.scenes.push(scene);
    saveLighting(data);
    return sendJson(res, 201, { scene });
  }

  const sceneTriggerMatch = pathname.match(/^\/api\/lights\/scenes\/([^/]+)\/trigger$/);
  if (sceneTriggerMatch && method === 'POST') {
    const id = decodeURIComponent(sceneTriggerMatch[1]);
    const result = await triggerLightScene(id, 'Manual test');
    if (!result.ok) return sendJson(res, 400, result);
    return sendJson(res, 200, result);
  }

  const sceneMatch = pathname.match(/^\/api\/lights\/scenes\/([^/]+)$/);
  if (sceneMatch) {
    const id = decodeURIComponent(sceneMatch[1]);
    const data = loadLighting();
    const idx = data.scenes.findIndex((s) => s.id === id);
    if (idx === -1) return sendJson(res, 404, { error: 'Scene not found' });
    if (method === 'PUT') {
      const body = await readJson(req);
      const s = data.scenes[idx];
      if (typeof body.name === 'string' && body.name.trim()) s.name = body.name.trim().slice(0, 60);
      if (['solid', 'pulse', 'flash'].includes(body.pattern)) s.pattern = body.pattern;
      if (typeof body.color === 'string') s.color = body.color;
      if (body.brightness !== undefined) s.brightness = Math.max(1, Math.min(100, Number(body.brightness) || 100));
      if (body.durationSec !== undefined) s.durationSec = Math.max(5, Math.min(3600, Number(body.durationSec) || 30));
      if (body.autoRevert !== undefined) s.autoRevert = Boolean(body.autoRevert);
      if (Array.isArray(body.lightIds)) s.lightIds = body.lightIds.filter(Boolean);
      saveLighting(data);
      return sendJson(res, 200, { scene: s });
    }
    if (method === 'DELETE') {
      data.scenes.splice(idx, 1);
      saveLighting(data);
      return sendJson(res, 200, { deleted: true });
    }
  }

  const lightTestMatch = pathname.match(/^\/api\/lights\/([^/]+)\/test$/);
  if (lightTestMatch && method === 'POST') {
    const id = decodeURIComponent(lightTestMatch[1]);
    const body = await readJson(req);
    const data = loadLighting();
    const light = data.lights.find((l) => l.id === id);
    if (!light) return sendJson(res, 404, { error: 'Light not found' });
    const result = await sendLightCommand(light, {
      turnOff: Boolean(body.turnOff),
      color: body.color || '#ef4444',
      brightness: body.brightness || 100,
      pattern: body.pattern || 'pulse'
    });
    return sendJson(res, 200, result);
  }

  const lightMatch = pathname.match(/^\/api\/lights\/([^/]+)$/);
  if (lightMatch) {
    const id = decodeURIComponent(lightMatch[1]);
    const data = loadLighting();
    const idx = data.lights.findIndex((l) => l.id === id);
    if (idx === -1) return sendJson(res, 404, { error: 'Light not found' });
    if (method === 'PUT') {
      const body = await readJson(req);
      const l = data.lights[idx];
      if (typeof body.name === 'string' && body.name.trim()) l.name = body.name.trim().slice(0, 60);
      if (typeof body.room === 'string') l.room = body.room.trim().slice(0, 40);
      if (['demo', 'home_assistant', 'hue', 'wled', 'bond_bridge', 'sonoff_rf', 'broadlink_rm', 'http'].includes(body.type)) l.type = body.type;
      if (typeof body.host === 'string') l.host = body.host.trim();
      if (typeof body.entityId === 'string') l.entityId = body.entityId.trim();
      if (typeof body.token === 'string' && body.token.length > 0) l.token = body.token.trim();
      if (body.clearToken === true) l.token = '';
      if (typeof body.onUrl === 'string') l.onUrl = body.onUrl.trim();
      if (typeof body.offUrl === 'string') l.offUrl = body.offUrl.trim();
      if (body.httpMethod) l.httpMethod = String(body.httpMethod).toUpperCase() === 'POST' ? 'POST' : 'GET';
      saveLighting(data);
      return sendJson(res, 200, { light: decorateLight(l) });
    }
    if (method === 'DELETE') {
      data.lights.splice(idx, 1);
      for (const s of data.scenes) s.lightIds = (s.lightIds || []).filter((lid) => lid !== id);
      saveLighting(data);
      return sendJson(res, 200, { deleted: true });
    }
  }

  // ---------- Detections & Tagging ----------
  if (pathname === '/api/detections' && method === 'POST') {
    const body = await readJson(req);
    const result = await processDetection(body);
    return sendJson(res, 201, result);
  }

  const tagMatch = pathname.match(/^\/api\/detections\/([^/]+)\/tag$/);
  if (tagMatch && method === 'POST') {
    const eventId = decodeURIComponent(tagMatch[1]);
    const body = await readJson(req);
    const events = loadEvents();
    const evtIdx = events.findIndex((e) => e.id === eventId);
    if (evtIdx === -1) return sendJson(res, 404, { error: 'Detection event not found' });

    const identities = loadIdentities();
    let identity = body.identityId ? identities.find((i) => i.id === body.identityId) : null;

    // Optionally create a new identity on the fly while tagging
    if (!identity && body.newIdentity && body.newIdentity.name) {
      const cat = ['person', 'pet', 'vehicle'].includes(body.newIdentity.category) ? body.newIdentity.category : (events[evtIdx].category || 'person');
      identity = {
        id: makeId('id'),
        name: String(body.newIdentity.name).trim().slice(0, 60),
        category: cat,
        role: String(body.newIdentity.role || (cat === 'pet' ? 'dog' : cat === 'vehicle' ? 'mine' : 'family')).slice(0, 30),
        alertTier: ['trusted', 'known', 'alert'].includes(body.newIdentity.alertTier) ? body.newIdentity.alertTier : 'trusted',
        plate: String(body.newIdentity.plate || '').trim().toUpperCase().slice(0, 16),
        notes: 'Created from camera detection tag',
        photos: [],
        createdAt: new Date().toISOString()
      };
      identities.push(identity);
    }

    if (!identity) return sendJson(res, 400, { error: 'Select an identity or enter a new name' });

    // Add detection crop or submitted cropDataUrl to identity reference photos
    if (body.addPhoto !== false) {
      if (body.cropDataUrl) {
        const saved = saveDataUrlImage(IDENTITIES_DIR, identity.id, body.cropDataUrl);
        if (saved) {
          identity.photos.push({ filename: saved.filename, source: 'tag', createdAt: new Date().toISOString() });
        }
      } else if (events[evtIdx].cropUrl) {
        const cropFile = path.basename(events[evtIdx].cropUrl);
        const info = safeImagePath(CROPS_DIR, cropFile);
        if (info && fs.existsSync(info.resolved)) {
          const ext = path.extname(info.clean);
          const destName = `${identity.id}__tag_${Date.now()}${ext}`;
          fs.copyFileSync(info.resolved, path.join(IDENTITIES_DIR, destName));
          identity.photos.push({ filename: destName, source: 'tag', createdAt: new Date().toISOString() });
        }
      }
    }

    saveIdentities(identities);
    events[evtIdx].identityId = identity.id;
    events[evtIdx].identityName = identity.name;
    events[evtIdx].label = identity.name;
    events[evtIdx].category = identity.category;
    events[evtIdx].message = `Tagged as ${identity.name} (${identity.role})`;
    saveEvents(events);
    notifyAiWorkerReload(loadConfig().notifications?.aiWorkerUrl);

    return sendJson(res, 200, { event: events[evtIdx], identity: decorateIdentity(identity) });
  }

  // Serve detection crops
  const cropMatch = pathname.match(/^\/api\/crops\/([^/]+)$/);
  if (cropMatch && method === 'GET') {
    const info = safeImagePath(CROPS_DIR, decodeURIComponent(cropMatch[1]));
    if (!info) return sendJson(res, 400, { error: 'Invalid crop filename' });
    return serveStaticFile(res, info.resolved);
  }

  // ---------- Cameras ----------
  if (pathname === '/api/cameras' && method === 'POST') {
    const body = await readJson(req);
    const config = loadConfig();
    const name = String(body.name || '').trim();
    if (!name) return sendJson(res, 400, { error: 'Camera name is required' });

    const channel = Number.isInteger(Number(body.channel)) ? Number(body.channel) : config.cameras.length;
    const protocol = ['rtsp', 'bubble', 'eseecloud', 'custom'].includes(body.protocol) ? body.protocol : (config.nvr.protocol || 'rtsp');
    const demoFallbacks = ['/demo/driveway.jpg', '/demo/porch.jpg', '/demo/backyard.jpg', '/demo/sidegate.jpg'];

    const cam = {
      id: makeId('cam'),
      name: name.slice(0, 50),
      location: String(body.location || `Channel ${channel + 1}`).trim().slice(0, 60),
      channel,
      streamKey: sanitizeStreamKey(body.streamKey || name, `ch${channel + 1}`),
      protocol,
      host: String(body.host || '').trim(),
      port: Number(body.port) || 0,
      httpPort: Number(body.httpPort) || 0,
      username: String(body.username || '').trim(),
      password: String(body.password || ''),
      customMainUrl: String(body.customMainUrl || '').trim(),
      customSubUrl: String(body.customSubUrl || '').trim(),
      snapshotUrl: String(body.snapshotUrl || '').trim(),
      enabled: body.enabled !== false,
      ptzEnabled: Boolean(body.ptzEnabled),
      audioEnabled: body.audioEnabled !== false,
      nightVision: false,
      preferredQuality: body.preferredQuality === 'sub' ? 'sub' : 'main',
      rotation: defaultRotation(12, 1, true),
      demoImage: demoFallbacks[config.cameras.length % demoFallbacks.length],
      demoResolution: '1920x1080',
      demoCodec: 'H.264',
      demoBitrate: '2.6 Mbps',
      demoFps: 20,
      createdAt: new Date().toISOString()
    };

    config.cameras.push(cam);
    saveConfig(config);
    const sync = await syncGo2RtcStreams(config);
    appendEvent({ type: 'system', cameraId: cam.id, cameraName: cam.name, message: `Added camera (${protocol.toUpperCase()} ch ${channel + 1})` });
    return sendJson(res, 201, { camera: decorateCamera(cam, config.nvr), sync });
  }

  const camMatch = pathname.match(/^\/api\/cameras\/([^/]+)(?:\/([^/]+))?$/);
  if (camMatch) {
    const camId = decodeURIComponent(camMatch[1]);
    const action = camMatch[2] || '';
    const config = loadConfig();
    const idx = config.cameras.findIndex((c) => c.id === camId);
    if (idx === -1) return sendJson(res, 404, { error: 'Camera not found' });
    const cam = config.cameras[idx];

    if (!action && method === 'PUT') {
      const body = await readJson(req);
      if (typeof body.name === 'string' && body.name.trim()) cam.name = body.name.trim().slice(0, 50);
      if (typeof body.location === 'string') cam.location = body.location.trim().slice(0, 60);
      if (body.channel !== undefined) cam.channel = Math.max(0, Math.min(31, Number(body.channel) || 0));
      if (typeof body.streamKey === 'string' && body.streamKey.trim()) cam.streamKey = sanitizeStreamKey(body.streamKey, `ch${cam.channel + 1}`);
      if (['rtsp', 'bubble', 'eseecloud', 'custom'].includes(body.protocol)) cam.protocol = body.protocol;
      if (typeof body.host === 'string') cam.host = body.host.trim();
      if (body.port !== undefined) cam.port = Number(body.port) || 0;
      if (body.httpPort !== undefined) cam.httpPort = Number(body.httpPort) || 0;
      if (typeof body.username === 'string') cam.username = body.username.trim();
      if (typeof body.password === 'string' && body.password.length > 0) cam.password = body.password;
      if (body.clearPassword === true) cam.password = '';
      if (typeof body.customMainUrl === 'string') cam.customMainUrl = body.customMainUrl.trim();
      if (typeof body.customSubUrl === 'string') cam.customSubUrl = body.customSubUrl.trim();
      if (typeof body.snapshotUrl === 'string') cam.snapshotUrl = body.snapshotUrl.trim();
      if (body.enabled !== undefined) cam.enabled = Boolean(body.enabled);
      if (body.ptzEnabled !== undefined) cam.ptzEnabled = Boolean(body.ptzEnabled);
      if (body.audioEnabled !== undefined) cam.audioEnabled = Boolean(body.audioEnabled);
      if (body.nightVision !== undefined) cam.nightVision = Boolean(body.nightVision);
      if (body.preferredQuality === 'main' || body.preferredQuality === 'sub') cam.preferredQuality = body.preferredQuality;
      if (body.batteryPct !== undefined) {
        if (body.batteryPct === null || body.batteryPct === '') {
          cam.batteryPct = null;
          cam.batteryUpdatedAt = new Date().toISOString();
        } else {
          const pct = Math.max(0, Math.min(100, Math.round(Number(body.batteryPct))));
          if (Number.isFinite(pct)) {
            cam.batteryPct = pct;
            cam.batteryUpdatedAt = new Date().toISOString();
          }
        }
      }
      if (body.rotation && typeof body.rotation === 'object') {
        cam.rotation = {
          enabled: body.rotation.enabled !== false,
          durationSec: Math.max(3, Math.min(180, Number(body.rotation.durationSec) || 12)),
          frequency: Math.max(1, Math.min(10, Number(body.rotation.frequency) || 1))
        };
      }
      config.cameras[idx] = cam;
      saveConfig(config);
      const sync = await syncGo2RtcStreams(config);
      return sendJson(res, 200, { camera: decorateCamera(cam, config.nvr), sync });
    }

    if (!action && method === 'DELETE') {
      config.cameras.splice(idx, 1);
      saveConfig(config);
      const sync = await syncGo2RtcStreams(config);
      appendEvent({ type: 'system', cameraName: cam.name, message: 'Removed camera' });
      return sendJson(res, 200, { deleted: true, sync });
    }

    if (action === 'frame' && method === 'GET') {
      const urls = buildCameraUrls(cam, config.nvr);
      if (config.mode === 'demo') {
        const demoFile = path.join(PUBLIC_DIR, (cam.demoImage || '/demo/driveway.jpg').replace(/^\//, ''));
        return serveStaticFile(res, demoFile);
      }
      const persistLastFrame = (img) => {
        if (!img || !img.buffer || img.buffer.length < 512) return;
        if (!/^image\/(jpeg|jpg|png|webp)/i.test(String(img.contentType || ''))) return;
        try {
          ensureDirs();
          fs.writeFileSync(lastFramePath(cam.id), img.buffer);
        } catch { /* ignore cache write errors */ }
      };
      try {
        const quality = url.searchParams.get('q') === 'sub' ? urls.subStreamName : urls.mainStreamName;
        const frameUrl = `${GO2RTC_BASE_URL}/api/frame.jpeg?src=${encodeURIComponent(quality)}`;
        const img = await fetchBinary(frameUrl, 4500);
        persistLastFrame(img);
        res.writeHead(200, { 'Content-Type': img.contentType, 'Cache-Control': 'no-store' });
        return res.end(img.buffer);
      } catch {
        if (urls.snapshotUrl) {
          try {
            const img = await fetchBinary(urls.snapshotUrl, 4500);
            persistLastFrame(img);
            res.writeHead(200, { 'Content-Type': img.contentType, 'Cache-Control': 'no-store' });
            return res.end(img.buffer);
          } catch (err) {
            return sendJson(res, 502, { error: `Snapshot unavailable: ${err.message}` });
          }
        }
        return sendJson(res, 502, { error: 'Stream frame unavailable' });
      }
    }

    if (action === 'ptz' && method === 'POST') {
      const body = await readJson(req);
      const command = String(body.command || '').toLowerCase();
      const allowed = ['up', 'down', 'left', 'right', 'zoom_in', 'zoom_out', 'stop', 'preset_1', 'preset_2', 'preset_3', 'preset_4'];
      if (!allowed.includes(command)) return sendJson(res, 400, { error: 'Invalid PTZ command' });
      if (config.mode === 'demo') {
        return sendJson(res, 200, { ok: true, mode: 'demo', command, message: `PTZ ${command.replace('_', ' ')} simulated` });
      }
      const urls = buildCameraUrls(cam, config.nvr);
      const host = cam.host || config.nvr.host;
      const httpPort = Number(cam.httpPort) || Number(config.nvr.httpPort) || 80;
      if (!host) return sendJson(res, 400, { error: 'No NVR/camera host configured for PTZ' });
      const user = encodeURIComponent(cam.username || config.nvr.username || 'admin');
      const pass = encodeURIComponent(cam.password || config.nvr.password || '');
      const ch = Number(cam.channel) || 0;
      const cmdMap = { up: 'up', down: 'down', left: 'left', right: 'right', zoom_in: 'zoomin', zoom_out: 'zoomout', stop: 'stop' };
      if (cmdMap[command]) {
        const ptzUrl = `http://${host}:${httpPort}/cgi-bin/hi3510/ptzctrl.cgi?-step=0&-act=${cmdMap[command]}&-chn=${ch}&-usr=${user}&-pwd=${pass}`;
        try {
          await fetchBinary(ptzUrl, 2500);
          return sendJson(res, 200, { ok: true, mode: 'live', command, protocol: urls.protocol });
        } catch (err) {
          return sendJson(res, 502, { ok: false, error: `PTZ CGI request failed (${err.message}).` });
        }
      }
      return sendJson(res, 200, { ok: true, mode: 'live', command, note: 'Preset queued' });
    }
  }

  // ---------- Snapshots ----------
  if (pathname === '/api/snapshots' && method === 'GET') {
    return sendJson(res, 200, { snapshots: listSnapshots() });
  }

  if (pathname === '/api/snapshots' && method === 'POST') {
    const body = await readJson(req);
    const saved = saveDataUrlImage(SNAPSHOTS_DIR, body.cameraKey || body.cameraName || 'camera', body.dataUrl);
    if (!saved) return sendJson(res, 400, { error: 'Expected base64 image dataUrl' });
    const cameraKey = sanitizeStreamKey(body.cameraKey || body.cameraName || 'camera');
    const event = appendEvent({
      type: 'snapshot',
      cameraId: body.cameraId || null,
      cameraName: body.cameraName || cameraKey.replace(/_/g, ' '),
      message: `Saved snapshot (${Math.max(1, Math.round(saved.sizeBytes / 1024))} KB)`
    });
    return sendJson(res, 201, {
      snapshot: {
        filename: saved.filename,
        cameraKey,
        label: cameraKey.replace(/_/g, ' '),
        sizeBytes: saved.sizeBytes,
        createdAt: new Date().toISOString(),
        url: `/api/snapshots/${encodeURIComponent(saved.filename)}`
      },
      event
    });
  }

  const snapMatch = pathname.match(/^\/api\/snapshots\/([^/]+)$/);
  if (snapMatch) {
    const info = safeImagePath(SNAPSHOTS_DIR, decodeURIComponent(snapMatch[1]));
    if (!info) return sendJson(res, 400, { error: 'Invalid snapshot filename' });
    if (method === 'GET') return serveStaticFile(res, info.resolved);
    if (method === 'DELETE') {
      if (fs.existsSync(info.resolved)) fs.unlinkSync(info.resolved);
      return sendJson(res, 200, { deleted: true });
    }
  }

  // ---------- Activity Events ----------
  if (pathname === '/api/events' && method === 'GET') {
    return sendJson(res, 200, { events: loadEvents() });
  }
  if (pathname === '/api/events' && method === 'POST') {
    const body = await readJson(req);
    return sendJson(res, 201, { event: appendEvent(body) });
  }
  if (pathname === '/api/events' && method === 'DELETE') {
    clearEvents();
    return sendJson(res, 200, { cleared: true });
  }

  const v3Handled = await handleV3Routes({
    req, res, url, readJson, sendJson, serveStaticFile, broadcastSse, triggerLightScene, restoreAllLights
  });
  if (v3Handled !== false) return;

  const v4Handled = await handleV4Routes({
    req, res, url, readJson, sendJson, serveStaticFile, broadcastSse
  });
  if (v4Handled !== false) return;

  const v5Handled = await handleV5Routes({
    req, res, url, readJson, sendJson, broadcastSse
  });
  if (v5Handled !== false) return;

  const v6Handled = await handleV6Routes({
    req, res, url, readJson, sendJson, serveStaticFile, broadcastSse, triggerLightScene, restoreAllLights
  });
  if (v6Handled !== false) return;

  const v7Handled = await handleV7Routes({
    req, res, url, readJson, sendJson, broadcastSse
  });
  if (v7Handled !== false) return;

  const v8Handled = await handleV8Routes({
    req, res, url, readJson, sendJson, broadcastSse, sendPtzCommand
  });
  if (v8Handled !== false) return;

  const v9Handled = await handleV9Routes({
    req, res, url, readJson, sendJson, broadcastSse, sendPtzCommand, getGo2RtcStatus
  });
  if (v9Handled !== false) return;

  const v10Handled = await handleV10Routes({
    req, res, url, readJson, sendJson, broadcastSse
  });
  if (v10Handled !== false) return;

  return sendJson(res, 404, { error: `Unknown endpoint: ${method} ${pathname}` });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/go2rtc/')) {
      return await handleApi(req, res, url);
    }
    if (url.pathname === '/homography.js') {
      return serveStaticFile(res, path.join(__dirname, 'lib', 'homography.js'));
    }
    if (url.pathname === '/kiosk' || url.pathname === '/kiosk/') {
      return serveStaticFile(res, path.join(PUBLIC_DIR, 'kiosk.html'));
    }
    const reqPath = url.pathname === '/' ? '/index.html' : url.pathname;
    const safePath = path.normalize(decodeURIComponent(reqPath)).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.resolve(PUBLIC_DIR, `.${safePath}`);
    if (!fullPath.startsWith(PUBLIC_DIR + path.sep) && fullPath !== path.join(PUBLIC_DIR, 'index.html')) {
      return sendText(res, 403, 'Forbidden');
    }
    fs.stat(fullPath, (err, stat) => {
      if (!err && stat.isFile()) return serveStaticFile(res, fullPath);
      return serveStaticFile(res, path.join(PUBLIC_DIR, 'index.html'));
    });
  } catch (err) {
    console.error('Request error:', err);
    if (!res.headersSent) sendJson(res, err.status || 500, { error: err.message || 'Internal server error' });
  }
});

// Proxy WebSocket upgrades for go2rtc MSE/WebRTC
server.on('upgrade', (req, clientSocket, head) => {
  if (!req.url || !req.url.startsWith('/go2rtc/')) return clientSocket.destroy();
  let targetUrl;
  try {
    targetUrl = new URL(req.url.slice('/go2rtc/'.length), `${GO2RTC_BASE_URL}/`);
  } catch {
    return clientSocket.destroy();
  }
  const targetPort = Number(targetUrl.port) || (targetUrl.protocol === 'https:' ? 443 : 80);
  const upstream = net.connect(targetPort, targetUrl.hostname, () => {
    const rawHeaders = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      rawHeaders.push(req.rawHeaders[i].toLowerCase() === 'host'
        ? `Host: ${targetUrl.host}`
        : `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    }
    upstream.write(`${req.method} ${targetUrl.pathname}${targetUrl.search} HTTP/${req.httpVersion}\r\n`);
    upstream.write(`${rawHeaders.join('\r\n')}\r\n\r\n`);
    if (head && head.length) upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });
  upstream.on('error', () => clientSocket.destroy());
  clientSocket.on('error', () => upstream.destroy());
});

  server.listen(PORT, HOST, () => {
    console.log(`Auntie's Eyes listening on http://localhost:${PORT} (mode: ${initialConfig.mode}, defaultLayout: ${initialConfig.defaultLayout})`);
  });

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    shutdownKp2p();
    process.exit(0);
  });
}
