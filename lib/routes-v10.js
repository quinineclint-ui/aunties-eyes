'use strict';

const fs = require('fs');
const { loadConfig, saveConfig } = require('./store');
const {
  decorateSoundboardPublic,
  createPad,
  updatePad,
  deletePad,
  getPadAsset,
  setDefaultTarget
} = require('./soundboard');
const {
  handleAudioInStream,
  playAudioFileToCamera
} = require('./kp2p-bridge');

async function handleV10Routes({ req, res, url, readJson, sendJson, broadcastSse }) {
  const pathname = url.pathname;
  const method = req.method;

  // ---------- Per-Camera Battery Telemetry / Manual Update ----------
  const battMatch = pathname.match(/^\/api\/cameras\/([^/]+)\/battery$/);
  if (battMatch && method === 'POST') {
    const camId = decodeURIComponent(battMatch[1]);
    const body = await readJson(req);
    const cfg = loadConfig();
    const cam = (cfg.cameras || []).find((c) => c.id === camId);
    if (!cam) return sendJson(res, 404, { error: 'Camera not found' });
    if (body.batteryPct === null || body.batteryPct === '') {
      cam.batteryPct = null;
      cam.batteryUpdatedAt = new Date().toISOString();
    } else {
      const pct = Math.max(0, Math.min(100, Math.round(Number(body.batteryPct))));
      if (!Number.isFinite(pct)) return sendJson(res, 400, { error: 'batteryPct must be 0-100 or null' });
      cam.batteryPct = pct;
      cam.batteryUpdatedAt = new Date().toISOString();
    }
    cam.batterySource = String(body.source || 'manual').slice(0, 24);
    saveConfig(cfg);
    const payload = { cameraId: cam.id, batteryPct: cam.batteryPct, batteryUpdatedAt: cam.batteryUpdatedAt, batterySource: cam.batterySource };
    if (broadcastSse) broadcastSse('camera_battery', payload);
    return sendJson(res, 200, { ok: true, ...payload });
  }

  // ---------- Live Camera Mic Audio Stream (ADTS AAC via kp2p.js --audio-out) ----------
  const micStreamMatch = pathname.match(/^\/api\/audio-in\/(\d+)\/stream$/);
  if (micStreamMatch && method === 'GET') {
    const ch = Number(micStreamMatch[1]) || 0;
    return handleAudioInStream(req, res, ch);
  }

  // ---------- Customizable Soundboard ----------
  if (pathname === '/api/soundboard' && method === 'GET') {
    return sendJson(res, 200, decorateSoundboardPublic());
  }

  if (pathname === '/api/soundboard/config' && method === 'PUT') {
    const body = await readJson(req);
    return sendJson(res, 200, { ok: true, ...setDefaultTarget(body.defaultTarget) });
  }

  if (pathname === '/api/soundboard/pads' && method === 'POST') {
    const body = await readJson(req);
    try {
      const pad = createPad(body);
      return sendJson(res, 201, { ok: true, pad });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  const sbAssetMatch = pathname.match(/^\/api\/soundboard\/([^/]+)\/(audio|image)$/);
  if (sbAssetMatch && method === 'GET') {
    const found = getPadAsset(decodeURIComponent(sbAssetMatch[1]), sbAssetMatch[2]);
    if (!found) return sendJson(res, 404, { error: 'Asset not found' });
    const stat = fs.statSync(found.resolved);
    res.writeHead(200, {
      'Content-Type': found.mime,
      'Content-Length': stat.size,
      'Cache-Control': 'no-store'
    });
    return fs.createReadStream(found.resolved).pipe(res);
  }

  const sbPlayCamMatch = pathname.match(/^\/api\/soundboard\/([^/]+)\/play-camera$/);
  if (sbPlayCamMatch && method === 'POST') {
    const id = decodeURIComponent(sbPlayCamMatch[1]);
    const body = await readJson(req);
    const found = getPadAsset(id, 'audio');
    if (!found) {
      return sendJson(res, 400, { ok: false, error: 'Upload or record a sound clip on this button first to beam it to the camera speaker.' });
    }
    const cfg = loadConfig();
    let ch = Number(body.channel);
    if (body.cameraId) {
      const cam = (cfg.cameras || []).find((c) => c.id === body.cameraId);
      if (cam) ch = Number(cam.channel) || 0;
    }
    if (!Number.isFinite(ch)) ch = 0;
    const out = await playAudioFileToCamera(ch, found.resolved, { maxDurationSec: 15 });
    return sendJson(res, out.ok ? 200 : 503, out);
  }

  const sbPadMatch = pathname.match(/^\/api\/soundboard\/pads\/([^/]+)$/);
  if (sbPadMatch) {
    const id = decodeURIComponent(sbPadMatch[1]);
    if (method === 'PUT') {
      const body = await readJson(req);
      try {
        const pad = updatePad(id, body);
        return sendJson(res, 200, { ok: true, pad });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }
    if (method === 'DELETE') {
      const deleted = deletePad(id);
      return sendJson(res, deleted ? 200 : 404, deleted ? { deleted: true } : { error: 'Pad not found' });
    }
  }

  return false;
}

module.exports = { handleV10Routes };
