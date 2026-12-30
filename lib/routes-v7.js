'use strict';

const fs = require('fs');
const path = require('path');
const { loadConfig, loadMap, saveMap, appendEvent } = require('./store');
const { appendCaption, listCaptions, resolveTranscriptFile, exportTranscriptText, clearCaptions } = require('./transcripts');
const { loadRecConfig, saveRecConfig, saveRecording, listRecordings, findRecordingFile, deleteRecording } = require('./recordings');
const { getNearbyAircraft } = require('./aircraft');

const VERSION_PATH = path.join(__dirname, '..', 'version.json');

function readVersionInfo() {
  try {
    return JSON.parse(fs.readFileSync(VERSION_PATH, 'utf8'));
  } catch {
    return { name: "Auntie's Eyes", version: '7.0.0', repo: 'quinineclint-ui/aunties-eyes', assetName: 'eseeview-windows.zip' };
  }
}

async function handleV7Routes({ req, res, url, readJson, sendJson, broadcastSse }) {
  const pathname = url.pathname;
  const method = req.method;

  // ---------- Version / Auto-Update Metadata ----------
  if (pathname === '/api/version' && method === 'GET') {
    return sendJson(res, 200, readVersionInfo());
  }

  // ---------- Live Captioning & Separate Camera Transcript Archive ----------
  if (pathname === '/api/transcripts' && method === 'GET') {
    const data = listCaptions({
      dateKey: url.searchParams.get('date') || '',
      cameraId: url.searchParams.get('cameraId') || '',
      q: url.searchParams.get('q') || '',
      limit: url.searchParams.get('limit') || 150
    });
    return sendJson(res, 200, data);
  }

  if (pathname === '/api/transcripts' && method === 'POST') {
    const body = await readJson(req);
    const cfg = loadConfig();
    const cam = body.cameraId ? (cfg.cameras || []).find((c) => c.id === body.cameraId) : null;
    const entry = appendCaption({
      cameraId: cam?.id || body.cameraId || null,
      cameraName: cam?.name || body.cameraName || 'General',
      speaker: body.speaker || 'Speaker',
      source: body.source || 'mic',
      text: body.text || ''
    });
    if (!entry) return sendJson(res, 400, { error: 'Caption text is required' });
    broadcastSse('caption', { entry });
    return sendJson(res, 201, { ok: true, entry });
  }

  if (pathname === '/api/transcripts/export' && method === 'GET') {
    const dateKey = url.searchParams.get('date') || '';
    const cameraName = url.searchParams.get('cameraName') || '';
    const txt = exportTranscriptText({ dateKey, cameraName });
    const fname = `aunties-eyes-transcript${dateKey ? '-' + dateKey : ''}.txt`;
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="${fname}"`,
      'Cache-Control': 'no-store'
    });
    return res.end(txt);
  }

  if (pathname === '/api/transcripts/file' && method === 'GET') {
    const resolved = resolveTranscriptFile(url.searchParams.get('path') || '');
    if (!resolved || !fs.existsSync(resolved)) return sendJson(res, 404, { error: 'Transcript file not found' });
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    return fs.createReadStream(resolved).pipe(res);
  }

  if (pathname === '/api/transcripts' && method === 'DELETE') {
    clearCaptions();
    return sendJson(res, 200, { ok: true });
  }

  // ---------- Recordings (External Folder + Orderly Naming + JSON Sidecars) ----------
  if (pathname === '/api/recordings/config' && method === 'GET') {
    return sendJson(res, 200, { config: loadRecConfig() });
  }

  if (pathname === '/api/recordings/config' && method === 'PUT') {
    const body = await readJson(req);
    try {
      const config = saveRecConfig(body);
      return sendJson(res, 200, { ok: true, config });
    } catch (err) {
      return sendJson(res, 400, { error: `Could not use save folder: ${err.message}` });
    }
  }

  if (pathname === '/api/recordings' && method === 'GET') {
    return sendJson(res, 200, listRecordings({
      q: url.searchParams.get('q') || '',
      cameraId: url.searchParams.get('cameraId') || ''
    }));
  }

  if (pathname === '/api/recordings' && method === 'POST') {
    const body = await readJson(req);
    const cfg = loadConfig();
    const cam = body.cameraId
      ? (cfg.cameras || []).find((c) => c.id === body.cameraId)
      : (body.cameraName ? null : (cfg.cameras?.[0] || null));
    try {
      const recording = saveRecording({
        dataUrl: body.dataUrl,
        cameraId: cam?.id || body.cameraId || null,
        cameraName: cam?.name || body.cameraName || 'Camera',
        channel: cam ? Number(cam.channel) : (Number(body.channel) || 0),
        label: body.label || 'Manual Recording',
        category: body.category || 'manual',
        description: body.description || '',
        durationSec: body.durationSec || 0,
        tags: body.tags || []
      });
      appendEvent({
        type: 'system',
        cameraId: recording.cameraId,
        cameraName: recording.cameraName,
        label: recording.label,
        message: `Saved recording "${recording.label}" (${Math.max(1, Math.round(recording.sizeBytes / 1024))} KB) → ${recording.relPath}`
      });
      broadcastSse('recording_saved', { recording });
      return sendJson(res, 201, { ok: true, recording });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  const recFileMatch = pathname.match(/^\/api\/recordings\/([^/]+)\/file$/);
  if (recFileMatch && method === 'GET') {
    const found = findRecordingFile(decodeURIComponent(recFileMatch[1]));
    if (!found) return sendJson(res, 404, { error: 'Recording file not found' });
    const stat = fs.statSync(found.resolved);
    res.writeHead(200, {
      'Content-Type': found.rec.mime || 'video/webm',
      'Content-Length': stat.size,
      'Cache-Control': 'no-store'
    });
    return fs.createReadStream(found.resolved).pipe(res);
  }

  const recDelMatch = pathname.match(/^\/api\/recordings\/([^/]+)$/);
  if (recDelMatch && method === 'DELETE') {
    const ok = deleteRecording(decodeURIComponent(recDelMatch[1]));
    return sendJson(res, ok ? 200 : 404, ok ? { deleted: true } : { error: 'Recording not found' });
  }

  // ---------- Real-Time ADS-B Aircraft & Ambient Map Layer Settings ----------
  if (pathname === '/api/map/aircraft' && method === 'GET') {
    const map = loadMap();
    const lat = url.searchParams.get('lat') ?? map.lat;
    const lon = url.searchParams.get('lon') ?? map.lon;
    const rad = Number(url.searchParams.get('radiusNm') || map.ambient?.aircraftRadiusNm || 12);
    const force = url.searchParams.get('force') === '1';
    const data = await getNearbyAircraft(lat, lon, rad, force);
    return sendJson(res, 200, data);
  }

  if (pathname === '/api/map/ambient' && method === 'GET') {
    const map = loadMap();
    return sendJson(res, 200, {
      ambient: map.ambient || { showTrees: true, showBirds: true, showAircraft: true, aircraftRadiusNm: 12, trees: [] }
    });
  }

  if (pathname === '/api/map/ambient' && method === 'PUT') {
    const body = await readJson(req);
    const map = loadMap();
    const cur = map.ambient || { showTrees: true, showBirds: true, showAircraft: true, aircraftRadiusNm: 12, trees: [] };
    if (body.showTrees !== undefined) cur.showTrees = Boolean(body.showTrees);
    if (body.showBirds !== undefined) cur.showBirds = Boolean(body.showBirds);
    if (body.showAircraft !== undefined) cur.showAircraft = Boolean(body.showAircraft);
    if (body.aircraftRadiusNm !== undefined) {
      cur.aircraftRadiusNm = Math.max(3, Math.min(50, Number(body.aircraftRadiusNm) || 12));
    }
    if (Array.isArray(body.trees)) {
      cur.trees = body.trees.slice(0, 60).map((t) => ({
        x: Math.max(0.02, Math.min(0.98, Number(t.x) || 0.5)),
        y: Math.max(0.02, Math.min(0.98, Number(t.y) || 0.5)),
        r: Math.max(10, Math.min(48, Number(t.r) || 22))
      }));
    }
    map.ambient = cur;
    saveMap(map);
    return sendJson(res, 200, { ok: true, ambient: cur });
  }

  return false;
}

module.exports = { handleV7Routes };
