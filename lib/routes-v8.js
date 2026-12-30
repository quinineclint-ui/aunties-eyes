'use strict';

const fs = require('fs');
const { loadConfig, loadMap } = require('./store');
const {
  loadDeterrents,
  saveDeterrents,
  decorateDeterrentsPublic,
  saveRealAudioForPreset,
  clearRealAudioForPreset,
  createCustomPreset,
  deleteCustomPreset,
  getDeterrentAudioFile
} = require('./deterrents');
const {
  loadPtzConfig,
  savePtzConfig,
  getActiveHandoff,
  processPtzTracking
} = require('./ptz-tracker');

async function handleV8Routes({ req, res, url, readJson, sendJson, broadcastSse, sendPtzCommand }) {
  const pathname = url.pathname;
  const method = req.method;

  // ---------- Selectable Audio Deterrents ----------
  if (pathname === '/api/deterrents' && method === 'GET') {
    return sendJson(res, 200, decorateDeterrentsPublic());
  }

  if (pathname === '/api/deterrents/config' && method === 'PUT') {
    const body = await readJson(req);
    const state = loadDeterrents();
    if (body.enabled !== undefined) state.enabled = Boolean(body.enabled);
    if (body.cooldownSec !== undefined) state.cooldownSec = Math.max(3, Math.min(300, Number(body.cooldownSec) || 25));
    if (body.respectQuietHours !== undefined) state.respectQuietHours = Boolean(body.respectQuietHours);
    if (typeof body.quietStart === 'string') state.quietStart = body.quietStart.slice(0, 5);
    if (typeof body.quietEnd === 'string') state.quietEnd = body.quietEnd.slice(0, 5);
    if (body.assignments && typeof body.assignments === 'object') {
      for (const k of ['wildlife', 'unknown_person', 'trespasser', 'restricted', 'danger', 'unknown_vehicle']) {
        if (typeof body.assignments[k] === 'string') state.assignments[k] = body.assignments[k].trim();
      }
    }
    saveDeterrents(state);
    return sendJson(res, 200, { ok: true, ...decorateDeterrentsPublic(state) });
  }

  if (pathname === '/api/deterrents/presets' && method === 'POST') {
    const body = await readJson(req);
    try {
      const preset = createCustomPreset({
        name: body.name,
        category: body.category,
        description: body.description,
        defaultVolume: body.defaultVolume,
        durationSec: body.durationSec,
        dataUrl: body.dataUrl || null
      });
      return sendJson(res, 201, { ok: true, preset });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  const detAudioMatch = pathname.match(/^\/api\/deterrents\/([^/]+)\/audio$/);
  if (detAudioMatch) {
    const presetId = decodeURIComponent(detAudioMatch[1]);
    if (method === 'GET') {
      const found = getDeterrentAudioFile(presetId);
      if (!found) return sendJson(res, 404, { error: 'No uploaded real audio file for this preset yet' });
      const stat = fs.statSync(found.resolved);
      res.writeHead(200, {
        'Content-Type': found.preset.audioMime || 'audio/mpeg',
        'Content-Length': stat.size,
        'Cache-Control': 'no-store'
      });
      return fs.createReadStream(found.resolved).pipe(res);
    }
    if (method === 'POST') {
      const body = await readJson(req);
      try {
        const preset = saveRealAudioForPreset(presetId, body.dataUrl);
        return sendJson(res, 200, { ok: true, preset });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }
    if (method === 'DELETE') {
      try {
        const preset = clearRealAudioForPreset(presetId);
        return sendJson(res, 200, { ok: true, preset });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }
  }

  const detPlayMatch = pathname.match(/^\/api\/deterrents\/([^/]+)\/play$/);
  if (detPlayMatch && method === 'POST') {
    const presetId = decodeURIComponent(detPlayMatch[1]);
    const body = await readJson(req);
    const pub = decorateDeterrentsPublic();
    const preset = pub.presets.find((p) => p.id === presetId);
    if (!preset) return sendJson(res, 404, { error: 'Deterrent preset not found' });
    broadcastSse('deterrent', {
      preset,
      cameraId: body.cameraId || null,
      reason: body.reason || 'Manual deterrent test',
      triggeredAt: new Date().toISOString()
    });
    return sendJson(res, 200, { ok: true, preset });
  }

  const detDelMatch = pathname.match(/^\/api\/deterrents\/presets\/([^/]+)$/);
  if (detDelMatch && method === 'DELETE') {
    try {
      const deleted = deleteCustomPreset(decodeURIComponent(detDelMatch[1]));
      return sendJson(res, deleted ? 200 : 404, deleted ? { deleted: true } : { error: 'Preset not found' });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // ---------- PTZ Auto-Tracking, OG Home Reset & Neighbor Predictive Handoff ----------
  if (pathname === '/api/ptz/tracking' && method === 'GET') {
    const cfg = loadConfig();
    const map = loadMap();
    return sendJson(res, 200, {
      config: loadPtzConfig(),
      activeHandoff: getActiveHandoff(),
      cameras: (cfg.cameras || []).map((c) => ({
        id: c.id,
        name: c.name,
        channel: Number(c.channel) + 1,
        ptzEnabled: Boolean(c.ptzEnabled),
        headingDeg: map.cameras?.[c.id]?.headingDeg ?? 0
      }))
    });
  }

  if (pathname === '/api/ptz/tracking' && method === 'PUT') {
    const body = await readJson(req);
    const config = savePtzConfig(body);
    return sendJson(res, 200, { ok: true, config });
  }

  if (pathname === '/api/ptz/track-test' && method === 'POST') {
    const body = await readJson(req);
    const cfg = loadConfig();
    const cam = (cfg.cameras || []).find((c) => c.id === body.cameraId) || cfg.cameras?.[0];
    if (!cam) return sendJson(res, 404, { error: 'No camera found' });
    const now = Date.now();
    const bbox = body.bbox || { x: 0.72, y: 0.4, w: 0.14, h: 0.25 };
    const trail = Array.isArray(body.trail) ? body.trail : [
      { x: 0.32, y: 0.46, t: now - 1500 },
      { x: 0.48, y: 0.48, t: now }
    ];
    const result = await processPtzTracking({
      camera: cam,
      bbox,
      trail,
      label: body.label || 'Test Target',
      sendPtzFn: sendPtzCommand,
      broadcastSse
    });
    return sendJson(res, 200, { ok: true, ...result });
  }

  const ptzHomeMatch = pathname.match(/^\/api\/ptz\/home\/([^/]+)$/);
  if (ptzHomeMatch && method === 'POST') {
    const camId = decodeURIComponent(ptzHomeMatch[1]);
    const cfg = loadConfig();
    const cam = (cfg.cameras || []).find((c) => c.id === camId);
    if (!cam) return sendJson(res, 404, { error: 'Camera not found' });
    const ptzCfg = loadPtzConfig();
    const preset = ptzCfg.homePreset || 'preset_1';
    if (sendPtzCommand) await sendPtzCommand(cam, preset);
    broadcastSse('ptz_event', {
      kind: 'home_reset',
      cameraId: cam.id,
      cameraName: cam.name,
      preset,
      timestamp: new Date().toISOString()
    });
    return sendJson(res, 200, { ok: true, cameraName: cam.name, preset, physicalMove: Boolean(cam.ptzEnabled) });
  }

  return false;
}

module.exports = { handleV8Routes };
