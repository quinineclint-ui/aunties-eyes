'use strict';

const fs = require('fs');
const path = require('path');

const {
  CACHE_DIR,
  DOCS_DIR,
  ensureDirs,
  makeId,
  loadConfig,
  saveConfig,
  loadAudioProfiles,
  saveAudioProfiles,
  loadButler,
  saveButler,
  appendEvent,
  sanitizeStreamKey,
  saveDataUrlImage
} = require('./store');

const { renderTemplate, triggerNetworkSpeaker } = require('./audio');
const { ATTITUDES, extractTextFromFile, generateButlerReply } = require('./butler');

function decorateAudio(p) {
  return { ...p, hasToken: Boolean(p.token), token: '' };
}

function decorateButlerPublic(butler) {
  const cfg = { ...butler.config };
  cfg.hasLlmApiKey = Boolean(cfg.llmApiKey);
  cfg.llmApiKey = '';
  return {
    config: cfg,
    attitudes: Object.values(ATTITUDES),
    docs: (butler.docs || []).map((d) => ({
      id: d.id,
      title: d.title,
      category: d.category,
      quotable: Boolean(d.quotable),
      showOnKiosk: Boolean(d.showOnKiosk),
      summary: d.summary || '',
      filename: d.filename || null,
      sizeBytes: d.sizeBytes || 0,
      hasExtractedText: Boolean(d.extractedText && d.extractedText.trim()),
      fileUrl: d.filename ? `/api/butler/docs/${encodeURIComponent(d.id)}/file` : null,
      createdAt: d.createdAt
    })),
    transcripts: (butler.transcripts || []).slice(0, 50)
  };
}

function safeDocPath(filename) {
  const clean = path.basename(String(filename || ''));
  if (!/^[a-zA-Z0-9._-]+$/.test(clean)) return null;
  const resolved = path.resolve(DOCS_DIR, clean);
  if (!resolved.startsWith(DOCS_DIR + path.sep)) return null;
  return { clean, resolved };
}

function lastFramePath(cameraId) {
  const clean = sanitizeStreamKey(cameraId, 'cam');
  return path.join(CACHE_DIR, `${clean}__last.jpg`);
}

function lastFrameMeta(cameraId) {
  const f = lastFramePath(cameraId);
  if (!fs.existsSync(f)) return null;
  try {
    const stat = fs.statSync(f);
    return {
      url: `/api/cameras/${encodeURIComponent(cameraId)}/last-frame?t=${Math.floor(stat.mtimeMs)}`,
      updatedAt: stat.mtime.toISOString(),
      sizeBytes: stat.size
    };
  } catch {
    return null;
  }
}

async function triggerAudioProfile(profileId, vars, broadcastSse) {
  const profiles = loadAudioProfiles();
  const profile = profiles.find((p) => p.id === profileId);
  if (!profile) return { ok: false, error: 'Audio profile not found' };
  const renderedText = renderTemplate(profile.voiceText, vars);
  const netResult = await triggerNetworkSpeaker(profile, renderedText).catch((err) => ({ ok: false, error: err.message }));
  broadcastSse('audio', {
    profile: decorateAudio(profile),
    renderedText,
    reason: vars?.camera || 'Alert'
  });
  return { ok: true, profile: decorateAudio(profile), renderedText, netResult };
}

async function handleV3Routes({ req, res, url, readJson, sendJson, serveStaticFile, broadcastSse, triggerLightScene, restoreAllLights }) {
  const pathname = url.pathname;
  const method = req.method;

  // ---------- Solar Last-Frame Cache ----------
  const cacheMatch = pathname.match(/^\/api\/cameras\/([^/]+)\/(cache-frame|last-frame)$/);
  if (cacheMatch) {
    ensureDirs();
    const camId = decodeURIComponent(cacheMatch[1]);
    const op = cacheMatch[2];
    const targetFile = lastFramePath(camId);

    if (op === 'cache-frame' && method === 'POST') {
      const body = await readJson(req);
      const match = String(body.dataUrl || '').match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);
      if (!match) return sendJson(res, 400, { error: 'Expected base64 image dataUrl' });
      fs.writeFileSync(targetFile, Buffer.from(match[2], 'base64'));
      return sendJson(res, 200, { ok: true, lastFrame: lastFrameMeta(camId) });
    }

    if (op === 'last-frame' && method === 'GET') {
      if (!fs.existsSync(targetFile)) {
        const cfg = loadConfig();
        const cam = cfg.cameras.find((c) => c.id === camId);
        // Only show demo stock photos in Demo Mode — never masquerade them as real cameras in Live Mode
        if (cfg.mode === 'demo' && cam?.demoImage) {
          const demoPath = path.join(__dirname, '..', 'public', cam.demoImage.replace(/^\//, ''));
          return serveStaticFile(res, demoPath);
        }
        const safeLabel = String(cam?.name || 'Camera').replace(/[<>&"']/g, '');
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180">
  <rect width="320" height="180" fill="#0d121a"/>
  <rect x="8" y="8" width="304" height="164" rx="8" fill="none" stroke="rgba(148,163,184,0.22)" stroke-dasharray="6 4"/>
  <text x="160" y="84" text-anchor="middle" fill="#cbd5e1" font-family="Inter,sans-serif" font-size="14" font-weight="600">${safeLabel}</text>
  <text x="160" y="106" text-anchor="middle" fill="#64748b" font-family="Inter,sans-serif" font-size="11">Waiting for first live frame · click to view</text>
</svg>`;
        res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
        return res.end(svg);
      }
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
      return fs.createReadStream(targetFile).pipe(res);
    }
  }

  // ---------- Synced Alarm Stop / Restore All ----------
  if (pathname === '/api/alarms/stop-all' && method === 'POST') {
    const lightRes = await restoreAllLights('stop_all');
    broadcastSse('audio_stop', { reason: 'stop_all' });
    return sendJson(res, 200, { ok: true, lights: lightRes });
  }

  // ---------- Speaker / Audio Alerts ----------
  if (pathname === '/api/audio' && method === 'GET') {
    return sendJson(res, 200, { profiles: loadAudioProfiles().map(decorateAudio) });
  }

  if (pathname === '/api/audio/stop' && method === 'POST') {
    broadcastSse('audio_stop', { reason: 'manual' });
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/audio' && method === 'POST') {
    const body = await readJson(req);
    const name = String(body.name || '').trim();
    if (!name) return sendJson(res, 400, { error: 'Audio profile name is required' });
    const list = loadAudioProfiles();
    const item = {
      id: makeId('aud'),
      name: name.slice(0, 60),
      mode: body.mode === 'voice' ? 'voice' : 'tone',
      sound: ['klaxon', 'beep', 'chime', 'warning'].includes(body.sound) ? body.sound : 'klaxon',
      voiceText: String(body.voiceText || '').slice(0, 240),
      volume: Math.max(5, Math.min(100, Number(body.volume) || 80)),
      repeat: Math.max(1, Math.min(10, Number(body.repeat) || 1)),
      speakerTarget: ['browser', 'home_assistant', 'http'].includes(body.speakerTarget) ? body.speakerTarget : 'browser',
      host: String(body.host || '').trim(),
      entityId: String(body.entityId || '').trim(),
      ttsEntityId: String(body.ttsEntityId || 'tts.google_en_com').trim(),
      mediaUrl: String(body.mediaUrl || '').trim(),
      token: String(body.token || '').trim()
    };
    list.push(item);
    saveAudioProfiles(list);
    return sendJson(res, 201, { profile: decorateAudio(item) });
  }

  const audTrigMatch = pathname.match(/^\/api\/audio\/([^/]+)\/trigger$/);
  if (audTrigMatch && method === 'POST') {
    const id = decodeURIComponent(audTrigMatch[1]);
    const body = await readJson(req);
    const result = await triggerAudioProfile(id, {
      name: body.name || 'Alex',
      camera: body.camera || 'Front Porch',
      rule: body.rule || 'Manual test'
    }, broadcastSse);
    if (!result.ok) return sendJson(res, 404, result);
    return sendJson(res, 200, result);
  }

  const audMatch = pathname.match(/^\/api\/audio\/([^/]+)$/);
  if (audMatch) {
    const id = decodeURIComponent(audMatch[1]);
    const list = loadAudioProfiles();
    const idx = list.findIndex((p) => p.id === id);
    if (idx === -1) return sendJson(res, 404, { error: 'Audio profile not found' });
    if (method === 'PUT') {
      const body = await readJson(req);
      const p = list[idx];
      if (typeof body.name === 'string' && body.name.trim()) p.name = body.name.trim().slice(0, 60);
      if (body.mode === 'voice' || body.mode === 'tone') p.mode = body.mode;
      if (['klaxon', 'beep', 'chime', 'warning'].includes(body.sound)) p.sound = body.sound;
      if (typeof body.voiceText === 'string') p.voiceText = body.voiceText.slice(0, 240);
      if (body.volume !== undefined) p.volume = Math.max(5, Math.min(100, Number(body.volume) || 80));
      if (body.repeat !== undefined) p.repeat = Math.max(1, Math.min(10, Number(body.repeat) || 1));
      if (['browser', 'home_assistant', 'http'].includes(body.speakerTarget)) p.speakerTarget = body.speakerTarget;
      if (typeof body.host === 'string') p.host = body.host.trim();
      if (typeof body.entityId === 'string') p.entityId = body.entityId.trim();
      if (typeof body.ttsEntityId === 'string') p.ttsEntityId = body.ttsEntityId.trim();
      if (typeof body.mediaUrl === 'string') p.mediaUrl = body.mediaUrl.trim();
      if (typeof body.token === 'string' && body.token.length > 0) p.token = body.token.trim();
      if (body.clearToken === true) p.token = '';
      saveAudioProfiles(list);
      return sendJson(res, 200, { profile: decorateAudio(p) });
    }
    if (method === 'DELETE') {
      list.splice(idx, 1);
      saveAudioProfiles(list);
      return sendJson(res, 200, { deleted: true });
    }
  }

  // ---------- Butler / Doorman AI & Property Docs Vault ----------
  if (pathname === '/api/butler' && method === 'GET') {
    return sendJson(res, 200, decorateButlerPublic(loadButler()));
  }

  if (pathname === '/api/butler' && method === 'PUT') {
    const body = await readJson(req);
    const butler = loadButler();
    const c = butler.config;
    if (body.enabled !== undefined) c.enabled = Boolean(body.enabled);
    if (typeof body.cameraId === 'string') c.cameraId = body.cameraId;
    if (ATTITUDES[body.attitude]) c.attitude = body.attitude;
    if (typeof body.customGreeting === 'string') c.customGreeting = body.customGreeting.trim().slice(0, 320);
    if (body.speakReply !== undefined) c.speakReply = Boolean(body.speakReply);
    if (body.autoEscalate !== undefined) c.autoEscalate = Boolean(body.autoEscalate);
    if (body.escalateLightSceneId !== undefined) c.escalateLightSceneId = body.escalateLightSceneId || null;
    if (body.escalateAudioProfileId !== undefined) c.escalateAudioProfileId = body.escalateAudioProfileId || null;
    if (body.llmEnabled !== undefined) c.llmEnabled = Boolean(body.llmEnabled);
    if (typeof body.llmEndpoint === 'string') c.llmEndpoint = body.llmEndpoint.trim();
    if (typeof body.llmModel === 'string') c.llmModel = body.llmModel.trim();
    if (typeof body.llmApiKey === 'string' && body.llmApiKey.length > 0) c.llmApiKey = body.llmApiKey.trim();
    if (body.clearLlmApiKey === true) c.llmApiKey = '';
    if (typeof body.keyFacts === 'string') c.keyFacts = body.keyFacts.slice(0, 8000);
    saveButler(butler);
    return sendJson(res, 200, decorateButlerPublic(butler));
  }

  if (pathname === '/api/butler/respond' && method === 'POST') {
    const body = await readJson(req);
    const butler = loadButler();
    const cfg = loadConfig();
    const cam = cfg.cameras.find((c) => c.id === (body.cameraId || butler.config.cameraId)) || cfg.cameras[0] || null;
    const visitorMessage = String(body.visitorMessage || '').trim();

    const result = await generateButlerReply({
      butlerConfig: butler.config,
      docs: butler.docs,
      visitorMessage,
      attitudeOverride: body.attitude,
      cameraName: cam?.name || 'Front Porch'
    });

    const entry = {
      id: makeId('btl'),
      cameraId: cam?.id || null,
      cameraName: cam?.name || 'Front Porch',
      attitude: result.attitude,
      visitorMessage: visitorMessage || '(Approached camera)',
      reply: result.reply,
      citations: result.citations,
      escalated: result.escalate,
      source: result.source,
      timestamp: new Date().toISOString()
    };

    butler.transcripts.unshift(entry);
    if (butler.transcripts.length > 80) butler.transcripts.length = 80;
    saveButler(butler);

    appendEvent({
      type: 'detection',
      category: 'person',
      cameraId: cam?.id || null,
      cameraName: cam?.name || 'Front Porch',
      label: result.escalate ? 'Butler ESCALATED' : 'Butler Interaction',
      action: result.escalate ? 'full_alarm' : 'notify',
      message: `${visitorMessage ? `Visitor: "${visitorMessage.slice(0, 80)}" → ` : ''}Butler: "${result.reply.slice(0, 110)}"`
    });

    if (result.escalate) {
      if (butler.config.escalateLightSceneId) {
        await triggerLightScene(butler.config.escalateLightSceneId, `Butler escalated on ${cam?.name || 'entrance'}`).catch(() => {});
      }
      if (butler.config.escalateAudioProfileId) {
        await triggerAudioProfile(butler.config.escalateAudioProfileId, { name: 'Visitor', camera: cam?.name || 'entrance' }, broadcastSse).catch(() => {});
      }
    }

    if (butler.config.speakReply) {
      broadcastSse('butler_speak', { text: result.reply, attitude: result.attitude, cameraId: cam?.id || null });
    }

    return sendJson(res, 200, { entry, ...result });
  }

  // Property Documents Vault
  if (pathname === '/api/butler/docs' && method === 'GET') {
    return sendJson(res, 200, { docs: decorateButlerPublic(loadButler()).docs });
  }

  if (pathname === '/api/butler/docs' && method === 'POST') {
    ensureDirs();
    const body = await readJson(req);
    const title = String(body.title || '').trim();
    if (!title) return sendJson(res, 400, { error: 'Document title is required' });
    const category = ['deed', 'survey', 'court_order', 'easement', 'rule'].includes(body.category) ? body.category : 'rule';
    const butler = loadButler();
    const docId = makeId('doc');

    let filename = null;
    let sizeBytes = 0;
    let extractedText = '';

    if (body.fileDataUrl) {
      const m = String(body.fileDataUrl).match(/^data:([^;]+);base64,([A-Za-z0-9+/=]+)$/);
      if (!m) return sendJson(res, 400, { error: 'Invalid file upload payload' });
      const origExt = path.extname(String(body.originalName || '')).toLowerCase().replace(/[^a-z0-9.]/g, '') || '.bin';
      const safeExt = ['.pdf', '.txt', '.md', '.csv', '.png', '.jpg', '.jpeg', '.webp'].includes(origExt) ? origExt : '.bin';
      const buf = Buffer.from(m[2], 'base64');
      filename = `${docId}${safeExt}`;
      const fullPath = path.join(DOCS_DIR, filename);
      fs.writeFileSync(fullPath, buf);
      sizeBytes = buf.length;
      extractedText = extractTextFromFile(fullPath, safeExt);
    }

    const doc = {
      id: docId,
      title: title.slice(0, 80),
      category,
      quotable: Boolean(body.quotable),
      summary: String(body.summary || '').slice(0, 4000),
      filename,
      sizeBytes,
      extractedText,
      createdAt: new Date().toISOString()
    };
    butler.docs.unshift(doc);
    saveButler(butler);
    return sendJson(res, 201, { doc: decorateButlerPublic({ ...butler, docs: [doc] }).docs[0] });
  }

  const docFileMatch = pathname.match(/^\/api\/butler\/docs\/([^/]+)\/file$/);
  if (docFileMatch && method === 'GET') {
    const id = decodeURIComponent(docFileMatch[1]);
    const butler = loadButler();
    const doc = butler.docs.find((d) => d.id === id);
    if (!doc || !doc.filename) return sendJson(res, 404, { error: 'Document file not found' });
    const info = safeDocPath(doc.filename);
    if (!info) return sendJson(res, 400, { error: 'Invalid filename' });
    return serveStaticFile(res, info.resolved);
  }

  const docMatch = pathname.match(/^\/api\/butler\/docs\/([^/]+)$/);
  if (docMatch) {
    const id = decodeURIComponent(docMatch[1]);
    const butler = loadButler();
    const idx = butler.docs.findIndex((d) => d.id === id);
    if (idx === -1) return sendJson(res, 404, { error: 'Document not found' });
    if (method === 'PUT') {
      const body = await readJson(req);
      const d = butler.docs[idx];
      if (typeof body.title === 'string' && body.title.trim()) d.title = body.title.trim().slice(0, 80);
      if (['deed', 'survey', 'court_order', 'easement', 'rule'].includes(body.category)) d.category = body.category;
      if (body.quotable !== undefined) d.quotable = Boolean(body.quotable);
      if (body.showOnKiosk !== undefined) d.showOnKiosk = Boolean(body.showOnKiosk);
      if (typeof body.summary === 'string') d.summary = body.summary.slice(0, 4000);
      saveButler(butler);
      return sendJson(res, 200, { doc: decorateButlerPublic({ ...butler, docs: [d] }).docs[0] });
    }
    if (method === 'DELETE') {
      const d = butler.docs[idx];
      if (d.filename) {
        const info = safeDocPath(d.filename);
        if (info && fs.existsSync(info.resolved)) fs.unlinkSync(info.resolved);
      }
      butler.docs.splice(idx, 1);
      saveButler(butler);
      return sendJson(res, 200, { deleted: true });
    }
  }

  // ---------- Auto-Detect EseeCloud NVR Ports ----------
  if (pathname === '/api/nvr/detect' && method === 'POST') {
    const { testTcpPort, probeSnapshotUrl } = require('./go2rtc');
    const { probeKp2pHello } = require('./kp2p-bridge');
    const body = await readJson(req);
    const cfg = loadConfig();
    const host = String(body.host || cfg.nvr?.host || '').trim();
    const username = body.username !== undefined ? String(body.username).trim() : (cfg.nvr?.username || 'admin');
    const password = typeof body.password === 'string' ? body.password : (cfg.nvr?.password || '');
    if (!host) return sendJson(res, 400, { error: 'Enter your NVR IP address first' });

    const candidates = [
      { port: 10000, protocol: 'kp2p', label: 'KP2P (JA-D300 / EseeCloud)' },
      { port: 554, protocol: 'rtsp', label: 'RTSP (standard)' },
      { port: 34567, protocol: 'bubble', label: 'Bubble / dvr163' },
      { port: 80, protocol: 'eseecloud', label: 'EseeCloud HTTP' },
      { port: 8080, protocol: 'eseecloud', label: 'HTTP Alt (8080)' },
      { port: 8000, protocol: 'eseecloud', label: 'Device / HTTP (8000)' },
      { port: 5543, protocol: 'rtsp', label: 'RTSP Alt (5543)' },
      { port: 8554, protocol: 'rtsp', label: 'RTSP Alt (8554)' }
    ];

    const checks = await Promise.all(candidates.map(async (c) => {
      const tcp = await testTcpPort(host, c.port, 1600);
      return { ...c, open: tcp.ok, latencyMs: tcp.latencyMs, detail: tcp.detail };
    }));

    const openPorts = checks.filter((c) => c.open);
    const openKp2p = openPorts.find((c) => c.protocol === 'kp2p');
    let kp2pHello = null;
    if (openKp2p) {
      kp2pHello = await probeKp2pHello(host, openKp2p.port, 3500);
      openKp2p.detail = kp2pHello.detail;
    }

    const openHttp = openPorts.find((c) => c.protocol === 'eseecloud');
    let snapshot = null;
    if (openHttp && !openKp2p) {
      const snapUrl = `http://${host}:${openHttp.port}/cgi-bin/snapshot.cgi?chn=0&u=${encodeURIComponent(username)}&p=${encodeURIComponent(password)}`;
      snapshot = await probeSnapshotUrl(snapUrl, 2200);
    }

    // Prefer RTSP -> confirmed KP2P -> Bubble -> EseeCloud HTTP
    const bestStream = openPorts.find((c) => c.protocol === 'rtsp')
      || (kp2pHello?.ok ? openKp2p : null)
      || openPorts.find((c) => c.protocol === 'bubble')
      || openKp2p
      || openPorts.find((c) => c.protocol === 'eseecloud')
      || null;

    return sendJson(res, 200, {
      host,
      checks,
      openPorts,
      kp2pHello,
      snapshot,
      recommended: bestStream ? {
        protocol: bestStream.protocol,
        port: bestStream.port,
        httpPort: openHttp ? openHttp.port : 80,
        label: bestStream.label
      } : null
    });
  }

  return false; // not handled
}

module.exports = {
  decorateAudio,
  decorateButlerPublic,
  lastFramePath,
  lastFrameMeta,
  triggerAudioProfile,
  handleV3Routes
};
