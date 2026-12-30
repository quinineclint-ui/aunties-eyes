'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DATA_DIR, ensureDirs, makeId } = require('./store');

const OWNERS_DIR = path.join(DATA_DIR, 'owners');
const OWNERS_PATH = path.join(DATA_DIR, 'owners.json');
const AUDIT_PATH = path.join(DATA_DIR, 'audit.json');
const ZONES_PATH = path.join(DATA_DIR, 'zones.json');

// In-memory session tokens (reset on restart, never written to disk)
const sessions = new Map(); // token -> { ownerId, name, role, createdAtMs }
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

function ensureV6Dirs() {
  ensureDirs();
  fs.mkdirSync(OWNERS_DIR, { recursive: true });
}

function defaultOwners() {
  return {
    lockEnabled: false, // Automatically turns ON once Nephew or Niece sets a PIN/passphrase
    requireLoginForView: false,
    owners: [
      {
        id: 'owner_nephew',
        name: 'Nephew',
        role: 'owner',
        pinHash: '',
        pinSalt: '',
        hasPin: false,
        facePhotos: [],
        voiceSamples: [],
        updatedAt: null
      },
      {
        id: 'owner_niece',
        name: 'Niece',
        role: 'owner',
        pinHash: '',
        pinSalt: '',
        hasPin: false,
        facePhotos: [],
        voiceSamples: [],
        updatedAt: null
      }
    ]
  };
}

function loadOwners() {
  ensureV6Dirs();
  try {
    if (!fs.existsSync(OWNERS_PATH)) return defaultOwners();
    const parsed = JSON.parse(fs.readFileSync(OWNERS_PATH, 'utf8'));
    if (!parsed || !Array.isArray(parsed.owners) || !parsed.owners.length) return defaultOwners();
    return {
      lockEnabled: Boolean(parsed.lockEnabled),
      requireLoginForView: Boolean(parsed.requireLoginForView),
      owners: parsed.owners
    };
  } catch {
    return defaultOwners();
  }
}

function saveOwners(data) {
  ensureV6Dirs();
  fs.writeFileSync(OWNERS_PATH, JSON.stringify(data, null, 2), 'utf8');
}

function hashPin(pin, saltHex) {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pin), salt, 32).toString('hex');
  return { salt, hash };
}

function verifyPin(pin, salt, expectedHash) {
  if (!pin || !salt || !expectedHash) return false;
  try {
    const actual = crypto.scryptSync(String(pin), salt, 32);
    const exp = Buffer.from(expectedHash, 'hex');
    if (actual.length !== exp.length) return false;
    return crypto.timingSafeEqual(actual, exp);
  } catch {
    return false;
  }
}

function decorateOwnerPublic(o) {
  return {
    id: o.id,
    name: o.name,
    role: o.role || 'owner',
    hasPin: Boolean(o.pinHash && o.pinSalt),
    facePhotos: (o.facePhotos || []).map((f) => ({
      filename: f.filename,
      createdAt: f.createdAt,
      url: `/api/owners/${encodeURIComponent(o.id)}/biometrics/${encodeURIComponent(f.filename)}`
    })),
    voiceSamples: (o.voiceSamples || []).map((f) => ({
      filename: f.filename,
      createdAt: f.createdAt,
      url: `/api/owners/${encodeURIComponent(o.id)}/biometrics/${encodeURIComponent(f.filename)}`
    })),
    updatedAt: o.updatedAt || null
  };
}

function isLockActive() {
  const data = loadOwners();
  return Boolean(data.lockEnabled && data.owners.some((o) => o.pinHash && o.pinSalt));
}

function parseCookies(req) {
  const header = String(req.headers?.cookie || '');
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = decodeURIComponent(part.slice(idx + 1).trim());
    out[k] = v;
  }
  return out;
}

function createSession(owner) {
  const token = crypto.randomBytes(24).toString('hex');
  const entry = {
    ownerId: owner.id,
    name: owner.name,
    role: owner.role || 'owner',
    createdAtMs: Date.now()
  };
  sessions.set(token, entry);
  return { token, session: entry };
}

function getSessionFromReq(req) {
  const cookies = parseCookies(req);
  const token = cookies.esee_owner_session || '';
  if (!token) return null;
  const entry = sessions.get(token);
  if (!entry) return null;
  if (Date.now() - entry.createdAtMs > SESSION_TTL_MS) {
    sessions.delete(token);
    return null;
  }
  return { token, ...entry };
}

function destroySessionFromReq(req) {
  const cookies = parseCookies(req);
  const token = cookies.esee_owner_session || '';
  if (token) sessions.delete(token);
}

function hasAuthorizedOwner(req) {
  if (!isLockActive()) return { ok: true, lockActive: false, owner: { id: 'unlocked', name: 'Nephew / Niece (Setup Mode)' } };
  const s = getSessionFromReq(req);
  if (!s) return { ok: false, lockActive: true, owner: null };
  return { ok: true, lockActive: true, owner: { id: s.ownerId, name: s.name, role: s.role } };
}

function loadAudit() {
  ensureV6Dirs();
  try {
    if (!fs.existsSync(AUDIT_PATH)) return [];
    const parsed = JSON.parse(fs.readFileSync(AUDIT_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function appendAudit({ actor = 'System', source = 'ui', action = '', detail = '' }) {
  ensureV6Dirs();
  const list = loadAudit();
  const item = {
    id: makeId('audlog'),
    actor: String(actor || 'System').slice(0, 48),
    source: String(source || 'ui').slice(0, 24),
    action: String(action || '').slice(0, 60),
    detail: String(detail || '').slice(0, 240),
    at: new Date().toISOString()
  };
  list.unshift(item);
  if (list.length > 250) list.length = 250;
  fs.writeFileSync(AUDIT_PATH, JSON.stringify(list, null, 2), 'utf8');
  return item;
}

function defaultZones() {
  return [
    { id: 'zone_front', name: 'Front Perimeter', cameraIds: ['cam_driveway', 'cam_porch'], lightSceneId: null, enabled: true, note: 'Placeholder sector — edit later' },
    { id: 'zone_rear', name: 'Back / Side Perimeter', cameraIds: ['cam_backyard', 'cam_sidegate'], lightSceneId: null, enabled: true, note: 'Placeholder sector — edit later' }
  ];
}

function loadZones() {
  ensureV6Dirs();
  try {
    if (!fs.existsSync(ZONES_PATH)) return defaultZones();
    const parsed = JSON.parse(fs.readFileSync(ZONES_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : defaultZones();
  } catch {
    return defaultZones();
  }
}

function saveZones(zones) {
  ensureV6Dirs();
  fs.writeFileSync(ZONES_PATH, JSON.stringify(zones, null, 2), 'utf8');
}

function safeOwnerBioPath(filename) {
  const clean = path.basename(String(filename || ''));
  if (!/^[a-zA-Z0-9._-]+$/.test(clean)) return null;
  const resolved = path.resolve(OWNERS_DIR, clean);
  if (!resolved.startsWith(OWNERS_DIR + path.sep)) return null;
  return { clean, resolved };
}

module.exports = {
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
};
