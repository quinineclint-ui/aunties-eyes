'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, ensureDirs, makeId, loadConfig, saveConfig, loadIdentities, loadEvents, loadMap, saveMap, appendEvent, saveDataUrlImage } = require('./store');
const {
  OWNERS_DIR,
  loadOwners,
  saveOwners,
  hashPin,
  verifyPin,
  decorateOwnerPublic,
  isLockActive,
  createSession,
  getSessionFromReq,
  destroySessionFromReq,
  hasAuthorizedOwner,
  loadAudit,
  appendAudit,
  loadZones,
  saveZones,
  safeOwnerBioPath
} = require('./owners');
const {
  classifyVehicleText,
  saveVisionApiKey,
  hasVisionApiKey,
  inspectVehicleImage
} = require('./vehicle-intel');
const { getEnvironmentData } = require('./weather');
const { parseCommand } = require('./commands');
const { sendControlCommand, getAudioInStatus, setAudioInEnabled } = require('./kp2p-bridge');

const VISITS_PATH = path.join(DATA_DIR, 'visits.json');
const AUDIO_CLIPS_DIR = path.join(DATA_DIR, 'audio-clips');
const AUDIO_CLIPS_PATH = path.join(DATA_DIR, 'audio-clips.json');
const VOICES_PATH = path.join(DATA_DIR, 'voices.json');
const KIOSK_SIGS_DIR = path.join(DATA_DIR, 'kiosk-signatures');
const KIOSK_SIGS_PATH = path.join(DATA_DIR, 'kiosk-signatures.json');
const KIOSK_CFG_PATH = path.join(DATA_DIR, 'kiosk.json');

function ensureV6ExtraDirs() {
  ensureDirs();
  fs.mkdirSync(AUDIO_CLIPS_DIR, { recursive: true });
  fs.mkdirSync(KIOSK_SIGS_DIR, { recursive: true });
}

function readJsonFile(filePath, fallback) {
  ensureV6ExtraDirs();
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonFile(filePath, value) {
  ensureV6ExtraDirs();
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8');
}

function defaultVoicesConfig() {
  return {
    auntie: { voiceName: '', pitch: 0.92, rate: 0.92, preset: 'Warm, firm, older Midwestern woman (original persona)' },
    polite: { voiceName: '', pitch: 1.0, rate: 0.98, preset: 'Crisp polite butler' },
    firm: { voiceName: '', pitch: 0.85, rate: 0.94, preset: 'Stern firm security tone' },
    delivery: { voiceName: '', pitch: 1.0, rate: 1.0, preset: 'Friendly daytime courier greeting' },
    emergency: { voiceName: '', pitch: 0.96, rate: 1.06, preset: 'Clear calm emergency alert' },
    talkbox: { voiceName: '', pitch: 0.88, rate: 0.9, preset: 'Talkbox / SLS prompt voice' }
  };
}

function loadVisits() { return readJsonFile(VISITS_PATH, []); }
function saveVisits(v) { writeJsonFile(VISITS_PATH, v); }
function loadAudioClips() { return readJsonFile(AUDIO_CLIPS_PATH, []); }
function saveAudioClips(v) { writeJsonFile(AUDIO_CLIPS_PATH, v); }
function loadVoices() { return { ...defaultVoicesConfig(), ...readJsonFile(VOICES_PATH, {}) }; }
function saveVoices(v) { writeJsonFile(VOICES_PATH, v); }
function loadKioskCfg() { return { enabled: false, headline: 'Welcome — Property Notice Board', requireSignature: false, ...readJsonFile(KIOSK_CFG_PATH, {}) }; }
function saveKioskCfg(v) { writeJsonFile(KIOSK_CFG_PATH, v); }
function loadKioskSigs() { return readJsonFile(KIOSK_SIGS_PATH, []); }
function saveKioskSigs(v) { writeJsonFile(KIOSK_SIGS_PATH, v); }

function safeFileInDir(baseDir, filename) {
  const clean = path.basename(String(filename || ''));
  if (!/^[a-zA-Z0-9._-]+$/.test(clean)) return null;
  const resolved = path.resolve(baseDir, clean);
  if (!resolved.startsWith(baseDir + path.sep)) return null;
  return { clean, resolved };
}

function requireOwnerOr401(req, res, sendJson) {
  const auth = hasAuthorizedOwner(req);
  if (!auth.ok) {
    sendJson(res, 401, { error: 'Owner sign-in required (Nephew or Niece).' });
    return null;
  }
  return auth.owner;
}

async function handleV6Routes({ req, res, url, readJson, sendJson, serveStaticFile, broadcastSse, triggerLightScene, restoreAllLights }) {
  const pathname = url.pathname;
  const method = req.method;

  // ---------- Two-Owner Auth (Nephew & Niece) + Biometrics Enrollment ----------
  if (pathname === '/api/owners' && method === 'GET') {
    const data = loadOwners();
    const session = getSessionFromReq(req);
    return sendJson(res, 200, {
      lockEnabled: data.lockEnabled,
      lockActive: isLockActive(),
      currentOwner: session ? { id: session.ownerId, name: session.name } : null,
      owners: data.owners.map(decorateOwnerPublic),
      audit: loadAudit().slice(0, 40)
    });
  }

  if (pathname === '/api/owners/login' && method === 'POST') {
    const body = await readJson(req);
    const data = loadOwners();
    const owner = data.owners.find((o) => o.id === body.ownerId || String(o.name).toLowerCase() === String(body.name || '').toLowerCase());
    if (!owner) return sendJson(res, 404, { error: 'Owner account not found' });
    if (owner.pinHash && owner.pinSalt && !verifyPin(String(body.pin || ''), owner.pinSalt, owner.pinHash)) {
      appendAudit({ actor: owner.name, source: 'auth', action: 'login_failed', detail: 'Invalid PIN/passphrase' });
      return sendJson(res, 401, { error: 'Incorrect PIN / passphrase.' });
    }
    const { token } = createSession(owner);
    appendAudit({ actor: owner.name, source: 'auth', action: 'login', detail: 'Signed in as authorized owner' });
    res.setHeader('Set-Cookie', `esee_owner_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`);
    return sendJson(res, 200, { ok: true, owner: decorateOwnerPublic(owner) });
  }

  if (pathname === '/api/owners/logout' && method === 'POST') {
    const session = getSessionFromReq(req);
    if (session) appendAudit({ actor: session.name, source: 'auth', action: 'logout', detail: 'Signed out' });
    destroySessionFromReq(req);
    res.setHeader('Set-Cookie', 'esee_owner_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/owners/lock' && method === 'PUT') {
    const actor = requireOwnerOr401(req, res, sendJson);
    if (!actor) return true;
    const body = await readJson(req);
    const data = loadOwners();
    const anyPin = data.owners.some((o) => o.pinHash && o.pinSalt);
    if (body.lockEnabled && !anyPin) {
      return sendJson(res, 400, { error: 'Set a PIN/passphrase for Nephew or Niece first before turning Owner Lock ON.' });
    }
    data.lockEnabled = Boolean(body.lockEnabled);
    saveOwners(data);
    appendAudit({ actor: actor.name, source: 'owners', action: 'lock_toggle', detail: `Owner Lock ${data.lockEnabled ? 'ENABLED' : 'disabled'}` });
    return sendJson(res, 200, { ok: true, lockEnabled: data.lockEnabled, lockActive: isLockActive() });
  }

  const ownerBioFileMatch = pathname.match(/^\/api\/owners\/([^/]+)\/biometrics\/([^/]+)$/);
  if (ownerBioFileMatch && method === 'GET') {
    const info = safeOwnerBioPath(decodeURIComponent(ownerBioFileMatch[2]));
    if (!info || !fs.existsSync(info.resolved)) return sendJson(res, 404, { error: 'Biometric sample not found' });
    return serveStaticFile(res, info.resolved);
  }

  const ownerBioPostMatch = pathname.match(/^\/api\/owners\/([^/]+)\/(face|voice)$/);
  if (ownerBioPostMatch && method === 'POST') {
    const actor = requireOwnerOr401(req, res, sendJson);
    if (!actor) return true;
    const ownerId = decodeURIComponent(ownerBioPostMatch[1]);
    const kind = ownerBioPostMatch[2];
    const data = loadOwners();
    const owner = data.owners.find((o) => o.id === ownerId);
    if (!owner) return sendJson(res, 404, { error: 'Owner not found' });
    const body = await readJson(req);
    if (kind === 'face') {
      const saved = saveDataUrlImage(OWNERS_DIR, `${owner.id}_face`, body.dataUrl);
      if (!saved) return sendJson(res, 400, { error: 'Expected base64 image dataUrl' });
      owner.facePhotos = owner.facePhotos || [];
      owner.facePhotos.push({ filename: saved.filename, createdAt: new Date().toISOString() });
    } else {
      const m = String(body.dataUrl || '').match(/^data:audio\/([a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i);
      if (!m) return sendJson(res, 400, { error: 'Expected base64 audio dataUrl' });
      const ext = m[1].includes('mp3') || m[1].includes('mpeg') ? 'mp3' : m[1].includes('wav') ? 'wav' : 'webm';
      const filename = `${owner.id}_voice_${Date.now()}.${ext}`;
      fs.writeFileSync(path.join(OWNERS_DIR, filename), Buffer.from(m[2], 'base64'));
      owner.voiceSamples = owner.voiceSamples || [];
      owner.voiceSamples.push({ filename, createdAt: new Date().toISOString() });
    }
    owner.updatedAt = new Date().toISOString();
    saveOwners(data);
    appendAudit({ actor: actor.name, source: 'owners', action: `upload_${kind}`, detail: `Uploaded ${kind} sample for ${owner.name}` });
    return sendJson(res, 201, { ok: true, owner: decorateOwnerPublic(owner) });
  }

  const ownerMatch = pathname.match(/^\/api\/owners\/([^/]+)$/);
  if (ownerMatch && method === 'PUT') {
    const actor = requireOwnerOr401(req, res, sendJson);
    if (!actor) return true;
    const ownerId = decodeURIComponent(ownerMatch[1]);
    const data = loadOwners();
    const owner = data.owners.find((o) => o.id === ownerId);
    if (!owner) return sendJson(res, 404, { error: 'Owner not found' });
    const body = await readJson(req);
    if (typeof body.name === 'string' && body.name.trim()) owner.name = body.name.trim().slice(0, 40);
    if (typeof body.pin === 'string' && body.pin.trim().length >= 4) {
      const { salt, hash } = hashPin(body.pin.trim());
      owner.pinSalt = salt;
      owner.pinHash = hash;
      if (body.enableLock !== false) data.lockEnabled = true;
    } else if (body.clearPin === true) {
      owner.pinSalt = '';
      owner.pinHash = '';
    }
    owner.updatedAt = new Date().toISOString();
    saveOwners(data);
    appendAudit({ actor: actor.name, source: 'owners', action: 'update_owner', detail: `Updated ${owner.name}` });
    return sendJson(res, 200, { ok: true, lockEnabled: data.lockEnabled, owner: decorateOwnerPublic(owner) });
  }

  // ---------- Zones & Sectors (placeholder group-command hook for later) ----------
  if (pathname === '/api/zones' && method === 'GET') {
    return sendJson(res, 200, { zones: loadZones() });
  }
  if (pathname === '/api/zones' && method === 'PUT') {
    const actor = requireOwnerOr401(req, res, sendJson);
    if (!actor) return true;
    const body = await readJson(req);
    if (!Array.isArray(body.zones)) return sendJson(res, 400, { error: 'Expected zones array' });
    saveZones(body.zones);
    appendAudit({ actor: actor.name, source: 'zones', action: 'update_zones', detail: `Saved ${body.zones.length} zone(s)` });
    return sendJson(res, 200, { ok: true, zones: loadZones() });
  }
  const zoneCmdMatch = pathname.match(/^\/api\/zones\/([^/]+)\/command$/);
  if (zoneCmdMatch && method === 'POST') {
    const zoneId = decodeURIComponent(zoneCmdMatch[1]);
    const zone = loadZones().find((z) => z.id === zoneId);
    if (!zone) return sendJson(res, 404, { error: 'Zone not found' });
    const body = await readJson(req);
    const cfg = loadConfig();
    const results = [];
    for (const camId of (zone.cameraIds || [])) {
      const cam = cfg.cameras.find((c) => c.id === camId);
      if (!cam) continue;
      if (body.action === 'spotlight' || body.action === 'siren') {
        const r = await sendControlCommand(Number(cam.channel) || 0, { action: body.action, on: Boolean(body.on), durationSec: body.durationSec || 60 });
        results.push({ cameraId: cam.id, cameraName: cam.name, ...r });
      }
    }
    return sendJson(res, 200, { ok: true, zone: zone.name, results });
  }

  // ---------- Camera Spotlight & Siren Controls (KP2P 0x05 CONTROL) ----------
  const camCtrlMatch = pathname.match(/^\/api\/cameras\/([^/]+)\/(spotlight|siren)$/);
  if (camCtrlMatch && method === 'POST') {
    const camId = decodeURIComponent(camCtrlMatch[1]);
    const action = camCtrlMatch[2];
    const body = await readJson(req);
    const cfg = loadConfig();
    const cam = cfg.cameras.find((c) => c.id === camId);
    if (!cam) return sendJson(res, 404, { error: 'Camera not found' });
    const on = body.on !== false;
    // Turning lights/siren OFF from remote requires owner if lock is active
    if (!on) {
      const actor = requireOwnerOr401(req, res, sendJson);
      if (!actor) return true;
    }
    if (cfg.mode === 'demo') {
      appendAudit({ actor: 'Owner', source: 'camera', action: `${action}_${on ? 'on' : 'off'}`, detail: `Simulated on ${cam.name}` });
      return sendJson(res, 200, { ok: true, simulated: true, action, on, cameraName: cam.name, message: `${action === 'spotlight' ? 'Spotlight' : 'Siren'} ${on ? 'ON' : 'OFF'} simulated on ${cam.name}` });
    }
    const result = await sendControlCommand(Number(cam.channel) || 0, { action, on, durationSec: body.durationSec || 60 });
    appendAudit({ actor: 'Owner', source: 'camera', action: `${action}_${on ? 'on' : 'off'}`, detail: `${cam.name}: ${result.ok ? 'OK' : result.error}` });
    return sendJson(res, result.ok ? 200 : 503, result);
  }

  // ---------- Camera Mic Listen Status (--audio-out hook) ----------
  const audioInMatch = pathname.match(/^\/api\/audio-in\/(\d+)\/(status|toggle)$/);
  if (audioInMatch) {
    const ch = Number(audioInMatch[1]) || 0;
    if (audioInMatch[2] === 'status' && method === 'GET') {
      return sendJson(res, 200, getAudioInStatus(ch));
    }
    if (audioInMatch[2] === 'toggle' && method === 'POST') {
      const body = await readJson(req);
      return sendJson(res, 200, setAudioInEnabled(ch, Boolean(body.listening)));
    }
  }

  // ---------- Deliveries & Guests Arrival/Departure Log ----------
  if (pathname === '/api/visits' && method === 'GET') {
    return sendJson(res, 200, { visits: loadVisits() });
  }
  if (pathname === '/api/visits' && method === 'POST') {
    const body = await readJson(req);
    const name = String(body.name || '').trim();
    if (!name) return sendJson(res, 400, { error: 'Name or delivery label is required' });
    const list = loadVisits();
    const visit = {
      id: makeId('vst'),
      type: ['delivery', 'guest', 'service'].includes(body.type) ? body.type : 'delivery',
      name: name.slice(0, 60),
      date: String(body.date || new Date().toISOString().slice(0, 10)).slice(0, 10),
      arrivalTime: String(body.arrivalTime || '09:00').slice(0, 5),
      departureTime: String(body.departureTime || '17:00').slice(0, 5),
      notifyMode: ['quiet', 'notify', 'alarm_after'].includes(body.notifyMode) ? body.notifyMode : 'quiet',
      notes: String(body.notes || '').slice(0, 240),
      status: 'expected',
      createdAt: new Date().toISOString()
    };
    list.unshift(visit);
    saveVisits(list);
    appendEvent({ type: 'system', message: `Scheduled ${visit.type}: ${visit.name} (${visit.date} ${visit.arrivalTime}–${visit.departureTime})` });
    return sendJson(res, 201, { ok: true, visit });
  }
  const visitMatch = pathname.match(/^\/api\/visits\/([^/]+)$/);
  if (visitMatch) {
    const id = decodeURIComponent(visitMatch[1]);
    const list = loadVisits();
    const idx = list.findIndex((v) => v.id === id);
    if (idx === -1) return sendJson(res, 404, { error: 'Visit not found' });
    if (method === 'PUT') {
      const body = await readJson(req);
      const v = list[idx];
      if (typeof body.name === 'string' && body.name.trim()) v.name = body.name.trim().slice(0, 60);
      if (['delivery', 'guest', 'service'].includes(body.type)) v.type = body.type;
      if (typeof body.date === 'string') v.date = body.date.slice(0, 10);
      if (typeof body.arrivalTime === 'string') v.arrivalTime = body.arrivalTime.slice(0, 5);
      if (typeof body.departureTime === 'string') v.departureTime = body.departureTime.slice(0, 5);
      if (['expected', 'arrived', 'departed'].includes(body.status)) v.status = body.status;
      if (typeof body.notes === 'string') v.notes = body.notes.slice(0, 240);
      saveVisits(list);
      return sendJson(res, 200, { ok: true, visit: v });
    }
    if (method === 'DELETE') {
      list.splice(idx, 1);
      saveVisits(list);
      return sendJson(res, 200, { deleted: true });
    }
  }

  // ---------- Activity / Tagged Events / OCR / Vehicle Trait Search ----------
  if (pathname === '/api/events/search' && method === 'GET') {
    const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
    const events = loadEvents();
    const identities = loadIdentities();
    if (!q) return sendJson(res, 200, { query: '', count: events.length, events: events.slice(0, 100) });
    const terms = q.split(/\s+/).filter(Boolean);
    const matches = events.filter((e) => {
      const ident = e.identityId ? identities.find((i) => i.id === e.identityId) : null;
      const hay = [
        e.label, e.message, e.cameraName, e.category, e.identityName, e.ruleName, e.ocrText,
        e.vehicleColor, e.vehicleMake, e.vehicleModel, ...(e.nonStockTraits || []),
        ident?.plate, ident?.notes, ident?.infoPacket, ident?.statusLabel, ident?.make, ident?.model,
        ident?.color, ...(ident?.nonStockTraits || [])
      ].filter(Boolean).join(' ').toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
    return sendJson(res, 200, { query: q, count: matches.length, events: matches.slice(0, 100) });
  }

  // ---------- Unified Voice + Text Command Router ("Auntie, ...") ----------
  if (pathname === '/api/command' && method === 'POST') {
    const body = await readJson(req);
    const source = body.source === 'camera_mic' ? 'camera_mic' : 'browser';
    const cfg = loadConfig();
    const parsed = parseCommand(body.text || '', cfg.cameras || []);

    // Safety tier: NEVER allow high-risk commands directly from an outdoor camera mic!
    if (source === 'camera_mic' && parsed.risk === 'high') {
      appendAudit({ actor: 'Outdoor Mic', source, action: 'blocked_command', detail: String(body.text || '').slice(0, 120) });
      return sendJson(res, 403, {
        ok: false,
        blocked: true,
        parsed,
        reply: 'For your safety, Nephew, I can only run that from inside the app with your Owner login — not from an outdoor camera mic.'
      });
    }

    if (parsed.kind === 'add_visit' && parsed.visit) {
      const list = loadVisits();
      const visit = { id: makeId('vst'), ...parsed.visit, status: 'expected', createdAt: new Date().toISOString() };
      list.unshift(visit);
      saveVisits(list);
      appendAudit({ actor: 'Nephew/Niece', source, action: 'add_visit', detail: `${visit.type}: ${visit.name}` });
      return sendJson(res, 200, { ok: true, parsed, visit, reply: parsed.reply });
    }
    if (parsed.kind === 'stop_alarms') {
      if (isLockActive() && !getSessionFromReq(req)) {
        return sendJson(res, 401, { ok: false, parsed, reply: 'Please sign in as Nephew or Niece first to silence alarms.' });
      }
      await restoreAllLights('voice_command');
      broadcastSse('audio_stop', { reason: 'voice_command' });
      appendAudit({ actor: 'Nephew/Niece', source, action: 'stop_alarms', detail: 'Via Auntie Command Bar' });
      return sendJson(res, 200, { ok: true, parsed, reply: parsed.reply });
    }
    if (parsed.kind === 'camera_spotlight' || parsed.kind === 'camera_siren') {
      const cam = parsed.cameraId ? cfg.cameras.find((c) => c.id === parsed.cameraId) : (cfg.cameras?.[0] || null);
      const act = parsed.kind === 'camera_siren' ? 'siren' : 'spotlight';
      if (cam && cfg.mode === 'live') {
        await sendControlCommand(Number(cam.channel) || 0, { action: act, on: parsed.on, durationSec: 90 }).catch(() => {});
      }
      appendAudit({ actor: 'Nephew/Niece', source, action: `${act}_${parsed.on ? 'on' : 'off'}`, detail: cam?.name || 'Active camera' });
      return sendJson(res, 200, { ok: true, parsed, reply: parsed.reply });
    }
    appendAudit({ actor: 'Nephew/Niece', source, action: `cmd_${parsed.kind}`, detail: String(body.text || '').slice(0, 120) });
    return sendJson(res, 200, { ok: true, parsed, reply: parsed.reply });
  }

  // ---------- Per-Mode Voice Selector & Prerecorded Audio Clips ----------
  if (pathname === '/api/voices' && method === 'GET') {
    return sendJson(res, 200, { voices: loadVoices() });
  }
  if (pathname === '/api/voices' && method === 'PUT') {
    const actor = requireOwnerOr401(req, res, sendJson);
    if (!actor) return true;
    const body = await readJson(req);
    const cur = loadVoices();
    for (const k of Object.keys(defaultVoicesConfig())) {
      if (body[k] && typeof body[k] === 'object') {
        cur[k] = {
          ...cur[k],
          voiceName: String(body[k].voiceName || '').slice(0, 120),
          pitch: Math.max(0.5, Math.min(1.6, Number(body[k].pitch) || cur[k].pitch)),
          rate: Math.max(0.5, Math.min(1.6, Number(body[k].rate) || cur[k].rate))
        };
      }
    }
    saveVoices(cur);
    return sendJson(res, 200, { ok: true, voices: cur });
  }

  if (pathname === '/api/audio-clips' && method === 'GET') {
    return sendJson(res, 200, {
      clips: loadAudioClips().map((c) => ({ ...c, url: `/api/audio-clips/${encodeURIComponent(c.id)}/file` }))
    });
  }
  if (pathname === '/api/audio-clips' && method === 'POST') {
    const body = await readJson(req);
    const name = String(body.name || '').trim();
    if (!name) return sendJson(res, 400, { error: 'Clip name is required' });
    const m = String(body.dataUrl || '').match(/^data:audio\/([a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i);
    if (!m) return sendJson(res, 400, { error: 'Expected base64 audio recording or file (mp3/wav/m4a/webm)' });
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 10 * 1024 * 1024) return sendJson(res, 413, { error: 'Audio clip must be under 10 MB' });
    const ext = m[1].includes('mpeg') || m[1].includes('mp3') ? 'mp3' : m[1].includes('wav') ? 'wav' : m[1].includes('mp4') || m[1].includes('m4a') ? 'm4a' : 'webm';
    const id = makeId('clip');
    const filename = `${id}.${ext}`;
    fs.writeFileSync(path.join(AUDIO_CLIPS_DIR, filename), buf);
    const list = loadAudioClips();
    const item = { id, name: name.slice(0, 60), filename, mime: `audio/${m[1]}`, sizeBytes: buf.length, createdAt: new Date().toISOString() };
    list.unshift(item);
    saveAudioClips(list);
    return sendJson(res, 201, { ok: true, clip: { ...item, url: `/api/audio-clips/${encodeURIComponent(id)}/file` } });
  }
  const clipFileMatch = pathname.match(/^\/api\/audio-clips\/([^/]+)\/file$/);
  if (clipFileMatch && method === 'GET') {
    const id = decodeURIComponent(clipFileMatch[1]);
    const clip = loadAudioClips().find((c) => c.id === id);
    if (!clip) return sendJson(res, 404, { error: 'Clip not found' });
    const info = safeFileInDir(AUDIO_CLIPS_DIR, clip.filename);
    if (!info || !fs.existsSync(info.resolved)) return sendJson(res, 404, { error: 'Clip file missing' });
    return serveStaticFile(res, info.resolved);
  }
  const clipDelMatch = pathname.match(/^\/api\/audio-clips\/([^/]+)$/);
  if (clipDelMatch && method === 'DELETE') {
    const id = decodeURIComponent(clipDelMatch[1]);
    const list = loadAudioClips();
    const idx = list.findIndex((c) => c.id === id);
    if (idx === -1) return sendJson(res, 404, { error: 'Clip not found' });
    const info = safeFileInDir(AUDIO_CLIPS_DIR, list[idx].filename);
    if (info && fs.existsSync(info.resolved)) fs.unlinkSync(info.resolved);
    list.splice(idx, 1);
    saveAudioClips(list);
    return sendJson(res, 200, { deleted: true });
  }

  // ---------- Vehicle Intelligence (A Local LLM + B Cloud API + C Both/Manual) ----------
  if (pathname === '/api/vehicles/classify-text' && method === 'POST') {
    const body = await readJson(req);
    const cfg = loadConfig();
    return sendJson(res, 200, {
      result: classifyVehicleText(body.text || '', cfg.vision?.customKeywords || [])
    });
  }

  if (pathname === '/api/vehicles/config' && method === 'GET') {
    const cfg = loadConfig();
    const v = cfg.vision || {};
    return sendJson(res, 200, {
      provider: v.provider || 'both',
      localEnabled: v.localEnabled !== false,
      localEndpoint: v.localEndpoint || 'http://127.0.0.1:11434',
      localModel: v.localModel || 'qwen2.5-vl',
      cloudEnabled: Boolean(v.cloudEnabled),
      cloudEndpoint: v.cloudEndpoint || 'https://api.openai.com/v1/chat/completions',
      cloudModel: v.cloudModel || 'gpt-4o-mini',
      hasCloudKey: hasVisionApiKey(),
      speedLimitMph: Number(v.speedLimitMph) || 15,
      customKeywords: Array.isArray(v.customKeywords) ? v.customKeywords : []
    });
  }

  if (pathname === '/api/vehicles/config' && method === 'PUT') {
    const actor = requireOwnerOr401(req, res, sendJson);
    if (!actor) return true;
    const body = await readJson(req);
    const cfg = loadConfig();
    cfg.vision = cfg.vision || {};
    if (['local', 'cloud', 'both', 'manual'].includes(body.provider)) cfg.vision.provider = body.provider;
    if (body.localEnabled !== undefined) cfg.vision.localEnabled = Boolean(body.localEnabled);
    if (typeof body.localEndpoint === 'string') cfg.vision.localEndpoint = body.localEndpoint.trim();
    if (typeof body.localModel === 'string') cfg.vision.localModel = body.localModel.trim();
    if (body.cloudEnabled !== undefined) cfg.vision.cloudEnabled = Boolean(body.cloudEnabled);
    if (typeof body.cloudEndpoint === 'string') cfg.vision.cloudEndpoint = body.cloudEndpoint.trim();
    if (typeof body.cloudModel === 'string') cfg.vision.cloudModel = body.cloudModel.trim();
    if (body.speedLimitMph !== undefined) cfg.vision.speedLimitMph = Math.max(3, Math.min(80, Number(body.speedLimitMph) || 15));
    if (Array.isArray(body.customKeywords)) cfg.vision.customKeywords = body.customKeywords.map((s) => String(s).trim().toUpperCase()).filter(Boolean).slice(0, 40);
    if (typeof body.cloudApiKey === 'string' && body.cloudApiKey.length > 0) saveVisionApiKey(body.cloudApiKey);
    if (body.clearCloudApiKey === true) saveVisionApiKey('');
    saveConfig(cfg);
    return sendJson(res, 200, { ok: true, hasCloudKey: hasVisionApiKey() });
  }

  if (pathname === '/api/vehicles/inspect' && method === 'POST') {
    const body = await readJson(req);
    const cfg = loadConfig();
    const resObj = await inspectVehicleImage({ dataUrl: body.dataUrl, visionConfig: cfg.vision || {} });
    return sendJson(res, resObj.ok ? 200 : 200, resObj);
  }

  // ---------- Overhead Map Environment (Live Weather + Offline Sun/Shade/Night) ----------
  if (pathname === '/api/map/environment' && method === 'GET') {
    const map = loadMap();
    const lat = url.searchParams.get('lat') ?? map.lat;
    const lon = url.searchParams.get('lon') ?? map.lon;
    const force = url.searchParams.get('force') === '1';
    const data = await getEnvironmentData(lat, lon, force);
    return sendJson(res, 200, { ...data, lotWidthFt: map.lotWidthFt || 120, lotHeightFt: map.lotHeightFt || 90 });
  }

  // ---------- Butler Porch Kiosk (/kiosk — strictly isolated, OFF by default) ----------
  if (pathname === '/api/kiosk/config' && method === 'GET') {
    return sendJson(res, 200, loadKioskCfg());
  }
  if (pathname === '/api/kiosk/config' && method === 'PUT') {
    const actor = requireOwnerOr401(req, res, sendJson);
    if (!actor) return true;
    const body = await readJson(req);
    const cur = loadKioskCfg();
    if (body.enabled !== undefined) cur.enabled = Boolean(body.enabled);
    if (typeof body.headline === 'string') cur.headline = body.headline.trim().slice(0, 120);
    if (body.requireSignature !== undefined) cur.requireSignature = Boolean(body.requireSignature);
    saveKioskCfg(cur);
    appendAudit({ actor: actor.name, source: 'kiosk', action: 'kiosk_config', detail: `Kiosk ${cur.enabled ? 'ENABLED' : 'disabled'}` });
    return sendJson(res, 200, { ok: true, config: cur });
  }
  if (pathname === '/api/kiosk/public' && method === 'GET') {
    const kcfg = loadKioskCfg();
    if (!kcfg.enabled) return sendJson(res, 200, { enabled: false, notices: [] });
    const { loadButler } = require('./store');
    const butler = loadButler();
    // STRICTLY opt-in public docs only (quotable === true AND showOnKiosk === true)
    const notices = (butler.docs || [])
      .filter((d) => Boolean(d.showOnKiosk))
      .map((d) => ({ id: d.id, title: d.title, category: d.category, summary: d.summary || '' }));
    return sendJson(res, 200, { enabled: true, headline: kcfg.headline, notices });
  }
  if (pathname === '/api/kiosk/signatures' && method === 'GET') {
    return sendJson(res, 200, {
      signatures: loadKioskSigs().map((s) => ({ ...s, url: s.filename ? `/api/kiosk/signatures/${encodeURIComponent(s.filename)}` : null }))
    });
  }
  const sigFileMatch = pathname.match(/^\/api\/kiosk\/signatures\/([^/]+)$/);
  if (sigFileMatch && method === 'GET') {
    const info = safeFileInDir(KIOSK_SIGS_DIR, decodeURIComponent(sigFileMatch[1]));
    if (!info || !fs.existsSync(info.resolved)) return sendJson(res, 404, { error: 'Signature not found' });
    return serveStaticFile(res, info.resolved);
  }
  if (pathname === '/api/kiosk/sign' && method === 'POST') {
    const kcfg = loadKioskCfg();
    if (!kcfg.enabled) return sendJson(res, 403, { error: 'Porch Kiosk is currently disabled.' });
    const body = await readJson(req);
    const name = String(body.name || '').trim();
    if (!name) return sendJson(res, 400, { error: 'Please enter your name.' });
    let saved = null;
    if (body.signatureDataUrl) {
      saved = saveDataUrlImage(KIOSK_SIGS_DIR, 'sig', body.signatureDataUrl);
    }
    const entry = {
      id: makeId('ksig'),
      name: name.slice(0, 60),
      company: String(body.company || '').trim().slice(0, 60),
      reason: String(body.reason || '').trim().slice(0, 200),
      kind: body.kind === 'delivery' ? 'delivery' : 'sign_in',
      filename: saved ? saved.filename : null,
      at: new Date().toISOString()
    };
    const sigs = loadKioskSigs();
    sigs.unshift(entry);
    if (sigs.length > 200) sigs.length = 200;
    saveKioskSigs(sigs);
    appendEvent({ type: 'system', message: `Porch Kiosk ${entry.kind}: ${entry.name}${entry.company ? ` (${entry.company})` : ''} — ${entry.reason || 'Signed in'}` });
    appendAudit({ actor: entry.name, source: 'kiosk', action: entry.kind, detail: entry.reason || entry.company || 'Signed in' });
    broadcastSse('kiosk_event', { entry });
    return sendJson(res, 201, { ok: true, entry });
  }
  if (pathname === '/api/kiosk/ring' && method === 'POST') {
    const kcfg = loadKioskCfg();
    if (!kcfg.enabled) return sendJson(res, 403, { error: 'Porch Kiosk is currently disabled.' });
    const body = await readJson(req);
    const who = String(body.name || 'Visitor').slice(0, 50);
    appendEvent({ type: 'system', message: `Porch Kiosk Ring: ${who} is requesting Nephew or Niece.` });
    broadcastSse('kiosk_event', { kind: 'ring', name: who, at: new Date().toISOString() });
    return sendJson(res, 200, { ok: true, message: 'Ring sent to Nephew & Niece!' });
  }

  return false;
}

module.exports = { handleV6Routes };
