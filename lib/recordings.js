'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, ensureDirs, makeId, sanitizeStreamKey } = require('./store');

const REC_CFG_PATH = path.join(DATA_DIR, 'recordings-config.json');
const REC_INDEX_PATH = path.join(DATA_DIR, 'recordings-index.json');
const DEFAULT_REC_DIR = path.join(DATA_DIR, 'recordings');

function defaultConfig() {
  return {
    saveDir: DEFAULT_REC_DIR,
    autoRecordOnAlert: false,
    autoClipSeconds: 30,
    maxStorageGb: 25
  };
}

function loadRecConfig() {
  ensureDirs();
  try {
    if (!fs.existsSync(REC_CFG_PATH)) return defaultConfig();
    const parsed = JSON.parse(fs.readFileSync(REC_CFG_PATH, 'utf8'));
    const saveDir = (typeof parsed.saveDir === 'string' && parsed.saveDir.trim())
      ? path.resolve(parsed.saveDir.trim())
      : DEFAULT_REC_DIR;
    return {
      saveDir,
      autoRecordOnAlert: Boolean(parsed.autoRecordOnAlert),
      autoClipSeconds: Math.max(5, Math.min(300, Number(parsed.autoClipSeconds) || 30)),
      maxStorageGb: Math.max(1, Math.min(2000, Number(parsed.maxStorageGb) || 25))
    };
  } catch {
    return defaultConfig();
  }
}

function saveRecConfig(patch = {}) {
  const cur = loadRecConfig();
  const next = {
    saveDir: cur.saveDir,
    autoRecordOnAlert: patch.autoRecordOnAlert !== undefined ? Boolean(patch.autoRecordOnAlert) : cur.autoRecordOnAlert,
    autoClipSeconds: patch.autoClipSeconds !== undefined ? Math.max(5, Math.min(300, Number(patch.autoClipSeconds) || 30)) : cur.autoClipSeconds,
    maxStorageGb: patch.maxStorageGb !== undefined ? Math.max(1, Math.min(2000, Number(patch.maxStorageGb) || 25)) : cur.maxStorageGb
  };
  if (patch.saveDir !== undefined) {
    const raw = String(patch.saveDir || '').trim();
    if (!raw) {
      next.saveDir = DEFAULT_REC_DIR;
    } else {
      const resolved = path.resolve(raw);
      fs.mkdirSync(resolved, { recursive: true });
      next.saveDir = resolved;
    }
  }
  fs.mkdirSync(next.saveDir, { recursive: true });
  fs.writeFileSync(REC_CFG_PATH, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function loadRecIndex() {
  ensureDirs();
  try {
    if (!fs.existsSync(REC_INDEX_PATH)) return [];
    const arr = JSON.parse(fs.readFileSync(REC_INDEX_PATH, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveRecIndex(list) {
  ensureDirs();
  fs.writeFileSync(REC_INDEX_PATH, JSON.stringify(list, null, 2), 'utf8');
}

function safeSlug(str, fallback = 'Event', maxLen = 40) {
  const s = String(str || '')
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLen);
  return s || fallback;
}

function stampForFile(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

function pruneIfOverQuota(cfg) {
  const maxBytes = Math.max(1, Number(cfg.maxStorageGb) || 25) * 1024 * 1024 * 1024;
  const list = loadRecIndex();
  let totalBytes = list.reduce((sum, r) => sum + (Number(r.sizeBytes) || 0), 0);
  if (totalBytes <= maxBytes) return;

  // Delete oldest first until under cap
  const sorted = list.slice().sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  const removedIds = new Set();
  for (const r of sorted) {
    if (totalBytes <= maxBytes) break;
    try {
      if (r.fullPath && fs.existsSync(r.fullPath)) fs.unlinkSync(r.fullPath);
      if (r.metaPath && fs.existsSync(r.metaPath)) fs.unlinkSync(r.metaPath);
    } catch { /* ignore */ }
    totalBytes -= (Number(r.sizeBytes) || 0);
    removedIds.add(r.id);
  }
  if (removedIds.size) {
    saveRecIndex(list.filter((r) => !removedIds.has(r.id)));
  }
}

/**
 * Stores a recording into an orderly date/camera hierarchy inside the user's chosen saveDir:
 *   <saveDir>/YYYY-MM-DD/CH1_Back_Gate/2026-12-30_14-22-05__CH1_Back_Gate__Person__FedEx_Drop.webm
 *   + matching .json sidecar metadata file containing full description/label/tags.
 */
function saveRecording({ dataUrl, cameraId, cameraName, channel = 0, label = 'Manual Recording', category = 'manual', description = '', durationSec = 0, tags = [] }) {
  const cfg = loadRecConfig();
  fs.mkdirSync(cfg.saveDir, { recursive: true });

  const m = String(dataUrl || '').match(/^data:video\/([a-z0-9.+-]+)(?:;[^,]*)?;base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) {
    throw new Error('Expected base64 video recording dataUrl (webm/mp4)');
  }
  const rawFmt = m[1].toLowerCase();
  const ext = rawFmt.includes('mp4') ? 'mp4' : 'webm';
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length < 64) throw new Error('Recording is empty');
  if (buf.length > 150 * 1024 * 1024) throw new Error('Recording exceeds 150 MB single-clip upload cap');

  const now = new Date();
  const dateKey = now.toISOString().slice(0, 10);
  const chNum = Number(channel) + 1;
  const camFolder = `CH${chNum}_${safeSlug(cameraName || 'Camera', 'Camera', 28)}`;
  const targetDir = path.join(cfg.saveDir, dateKey, camFolder);
  fs.mkdirSync(targetDir, { recursive: true });

  const catSlug = safeSlug(category, 'Manual', 20);
  const lblSlug = safeSlug(label, 'Clip', 40);
  const baseName = `${stampForFile(now)}__${camFolder}__${catSlug}__${lblSlug}`;
  const videoName = `${baseName}.${ext}`;
  const metaName = `${baseName}.json`;
  const fullPath = path.join(targetDir, videoName);
  const metaPath = path.join(targetDir, metaName);

  // Confine writes strictly inside cfg.saveDir
  if (!path.resolve(fullPath).startsWith(cfg.saveDir + path.sep)) {
    throw new Error('Invalid recording destination path');
  }

  fs.writeFileSync(fullPath, buf);

  const id = makeId('rec');
  const cleanTags = Array.isArray(tags) ? tags.map((t) => String(t).trim().slice(0, 40)).filter(Boolean).slice(0, 12) : [];
  const entry = {
    id,
    filename: videoName,
    relPath: `${dateKey}/${camFolder}/${videoName}`,
    dateKey,
    cameraId: cameraId || null,
    cameraName: String(cameraName || 'Camera').slice(0, 60),
    channel: Number(channel) || 0,
    category: String(category || 'manual').slice(0, 30),
    label: String(label || 'Manual Recording').slice(0, 100),
    description: String(description || '').slice(0, 600),
    tags: cleanTags,
    durationSec: Math.max(0, Math.round(Number(durationSec) || 0)),
    sizeBytes: buf.length,
    mime: ext === 'mp4' ? 'video/mp4' : 'video/webm',
    saveDir: cfg.saveDir,
    fullPath,
    metaPath,
    createdAt: now.toISOString()
  };

  // Write human-readable JSON sidecar right beside the video file
  fs.writeFileSync(metaPath, JSON.stringify({
    id: entry.id,
    filename: entry.filename,
    camera: entry.cameraName,
    channel: chNum,
    category: entry.category,
    label: entry.label,
    description: entry.description,
    tags: entry.tags,
    durationSec: entry.durationSec,
    recordedAt: entry.createdAt
  }, null, 2), 'utf8');

  const list = loadRecIndex();
  list.unshift(entry);
  saveRecIndex(list);
  pruneIfOverQuota(cfg);

  return decorateRecording(entry);
}

function decorateRecording(r) {
  return {
    id: r.id,
    filename: r.filename,
    relPath: r.relPath,
    dateKey: r.dateKey,
    cameraId: r.cameraId,
    cameraName: r.cameraName,
    channel: r.channel,
    category: r.category,
    label: r.label,
    description: r.description,
    tags: r.tags || [],
    durationSec: r.durationSec || 0,
    sizeBytes: r.sizeBytes || 0,
    mime: r.mime || 'video/webm',
    saveDir: r.saveDir,
    url: `/api/recordings/${encodeURIComponent(r.id)}/file`,
    createdAt: r.createdAt
  };
}

function listRecordings({ q = '', cameraId = '' } = {}) {
  const cfg = loadRecConfig();
  let list = loadRecIndex().filter((r) => r.fullPath && fs.existsSync(r.fullPath));
  if (cameraId) list = list.filter((r) => r.cameraId === cameraId);
  const needle = String(q || '').trim().toLowerCase();
  if (needle) {
    const terms = needle.split(/\s+/).filter(Boolean);
    list = list.filter((r) => {
      const hay = `${r.cameraName} ${r.label} ${r.category} ${r.description} ${r.filename} ${(r.tags || []).join(' ')}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }
  const usedBytes = list.reduce((s, r) => s + (Number(r.sizeBytes) || 0), 0);
  return {
    config: cfg,
    usedMb: Number((usedBytes / (1024 * 1024)).toFixed(1)),
    recordings: list.slice(0, 200).map(decorateRecording)
  };
}

function findRecordingFile(id) {
  const rec = loadRecIndex().find((r) => r.id === id);
  if (!rec || !rec.fullPath || !fs.existsSync(rec.fullPath)) return null;
  const base = path.resolve(rec.saveDir || DEFAULT_REC_DIR);
  const resolved = path.resolve(rec.fullPath);
  if (!resolved.startsWith(base + path.sep)) return null;
  return { rec, resolved };
}

function deleteRecording(id) {
  const list = loadRecIndex();
  const idx = list.findIndex((r) => r.id === id);
  if (idx === -1) return false;
  const r = list[idx];
  try {
    if (r.fullPath && fs.existsSync(r.fullPath)) fs.unlinkSync(r.fullPath);
    if (r.metaPath && fs.existsSync(r.metaPath)) fs.unlinkSync(r.metaPath);
  } catch { /* ignore */ }
  list.splice(idx, 1);
  saveRecIndex(list);
  return true;
}

module.exports = {
  DEFAULT_REC_DIR,
  loadRecConfig,
  saveRecConfig,
  saveRecording,
  listRecordings,
  findRecordingFile,
  deleteRecording
};
