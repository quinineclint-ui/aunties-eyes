'use strict';

const { loadConfig } = require('./store');
const { upsertMapObjectFromEvent } = require('./routes-v4');
const { talkCall, talkAudio, talkHangup, talkStatus } = require('./kp2p-bridge');

function isLoopback(req) {
  const addr = String(req.socket?.remoteAddress || '');
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

async function handleV5Routes({ req, res, url, readJson, sendJson, broadcastSse }) {
  const pathname = url.pathname;
  const method = req.method;

  // ---------- Smooth Real-Time Map Position Tracking (no Event/Alarm spam) ----------
  if (pathname === '/api/map/track' && method === 'POST') {
    const body = await readJson(req);
    const cfg = loadConfig();
    const camId = body.cameraId || cfg.cameras?.[0]?.id;
    if (!camId) return sendJson(res, 400, { error: 'cameraId is required' });
    const category = ['person', 'pet', 'vehicle'].includes(body.category) ? body.category : 'person';
    const obj = upsertMapObjectFromEvent({
      cameraId: camId,
      category,
      label: String(body.label || (category === 'pet' ? 'Pet' : category === 'vehicle' ? 'Vehicle' : 'Person')).slice(0, 48),
      identityId: body.identityId || null,
      identityName: body.identityName || '',
      plate: body.plate || '',
      ocrText: body.ocrText || '',
      vehicleColor: body.vehicleColor || '',
      vehicleMake: body.vehicleMake || '',
      vehicleModel: body.vehicleModel || '',
      yearRange: body.yearRange || '',
      expectedFactory: body.expectedFactory || '',
      nonStockTraits: Array.isArray(body.nonStockTraits) ? body.nonStockTraits : undefined,
      cropUrl: typeof body.cropUrl === 'string' && body.cropUrl.startsWith('data:image/') ? body.cropUrl : null,
      bbox: body.bbox && typeof body.bbox === 'object' ? body.bbox : null,
      framePt: body.framePt && typeof body.framePt === 'object' ? body.framePt : null,
      trackId: body.trackId || `trk_${category}`,
      alertTier: body.alertTier || (body.identityId ? undefined : 'known'),
      action: body.action || 'quiet_log',
      simulated: Boolean(body.simulated)
    }, broadcastSse);
    if (!obj) return sendJson(res, 404, { error: 'Camera placement not found on map' });
    return sendJson(res, 200, { ok: true, object: obj });
  }

  // ---------- Experimental SLS / Gait Visual Marker (never triggers real alarms/lights) ----------
  if (pathname === '/api/sls/figure' && method === 'POST') {
    const body = await readJson(req);
    const cfg = loadConfig();
    const camId = body.cameraId || cfg.cameras?.[0]?.id;
    if (!camId) return sendJson(res, 400, { error: 'cameraId is required' });
    const obj = upsertMapObjectFromEvent({
      cameraId: camId,
      category: 'person',
      label: String(body.label || 'SLS Figure').slice(0, 48),
      trackId: body.trackId || 'sls_figure',
      bbox: body.bbox && typeof body.bbox === 'object' ? body.bbox : null,
      framePt: body.framePt || { x: 0.5, y: 0.65 },
      statusTag: 'sls',
      statusLabel: 'Experimental 2D',
      infoPacket: 'Visual-only 2D stick-figure pose detected while SLS Mode was enabled. Not a scientific depth or paranormal reading — shadows, IR reflections, or people can trigger poses.',
      alertTier: 'known',
      action: 'quiet_log',
      simulated: true
    }, broadcastSse);
    if (!obj) return sendJson(res, 404, { error: 'Camera placement not found on map' });
    return sendJson(res, 200, { ok: true, object: obj });
  }

  // ---------- Two-Way Camera Talkback (VOP2P via kp2p.js named pipe / Unix socket) ----------
  const talkMatch = pathname.match(/^\/api\/talk\/(\d+)\/(call|audio|hangup|status)$/);
  if (talkMatch) {
    if (!isLoopback(req)) {
      return sendJson(res, 403, { error: 'Camera talkback is restricted to localhost.' });
    }
    const ch = Math.max(0, Math.min(15, Number(talkMatch[1]) || 0));
    const op = talkMatch[2];
    if (op === 'status' && method === 'GET') {
      const status = await talkStatus(ch);
      return sendJson(res, 200, status);
    }
    if (op === 'call' && method === 'POST') {
      const body = await readJson(req);
      const result = await talkCall(ch, {
        priority: body.priority === 'tts' ? 'tts' : 'normal',
        timeoutSec: Math.max(5, Math.min(60, Number(body.timeoutSec) || 30))
      });
      return sendJson(res, result.ok ? 200 : 503, result);
    }
    if (op === 'audio' && method === 'POST') {
      const body = await readJson(req);
      const b64 = String(body.alawBase64 || '');
      if (!b64) return sendJson(res, 400, { error: 'alawBase64 is required' });
      const buf = Buffer.from(b64, 'base64');
      if (buf.length > 32768) return sendJson(res, 413, { error: 'Audio chunk too large' });
      const result = await talkAudio(ch, buf);
      return sendJson(res, result.ok ? 200 : 503, result);
    }
    if (op === 'hangup' && method === 'POST') {
      const result = await talkHangup(ch);
      return sendJson(res, 200, result);
    }
  }

  return false;
}

module.exports = { handleV5Routes };
