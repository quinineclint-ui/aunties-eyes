'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, ensureDirs, makeId, sanitizeStreamKey } = require('./store');

const TRANSCRIPTS_DIR = path.join(DATA_DIR, 'transcripts');
const TRANSCRIPTS_INDEX = path.join(DATA_DIR, 'transcripts-index.json');
const MAX_INDEX_ITEMS = 600;

function ensureTranscriptDirs() {
  ensureDirs();
  fs.mkdirSync(TRANSCRIPTS_DIR, { recursive: true });
}

function loadIndex() {
  ensureTranscriptDirs();
  try {
    if (!fs.existsSync(TRANSCRIPTS_INDEX)) return [];
    const arr = JSON.parse(fs.readFileSync(TRANSCRIPTS_INDEX, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveIndex(list) {
  ensureTranscriptDirs();
  fs.writeFileSync(TRANSCRIPTS_INDEX, JSON.stringify(list.slice(0, MAX_INDEX_ITEMS), null, 2), 'utf8');
}

function formatDateKey(date) {
  return date.toISOString().slice(0, 10);
}

function formatClock(date) {
  return date.toTimeString().slice(0, 8);
}

/**
 * Saves a live caption line separately from Butler chat transcripts:
 * - JSON searchable index: data/transcripts-index.json
 * - Human-readable daily per-camera log: data/transcripts/YYYY-MM-DD/<Camera>.txt
 */
function appendCaption({ cameraId = null, cameraName = 'General', speaker = 'Visitor', source = 'mic', text = '', timestamp = null }) {
  const cleanText = String(text || '').trim().slice(0, 1000);
  if (!cleanText) return null;

  ensureTranscriptDirs();
  const date = timestamp ? new Date(timestamp) : new Date();
  const validDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const dateKey = formatDateKey(validDate);
  const safeCam = sanitizeStreamKey(cameraName, 'general');
  const dayDir = path.join(TRANSCRIPTS_DIR, dateKey);
  fs.mkdirSync(dayDir, { recursive: true });

  const filePath = path.join(dayDir, `${safeCam}.txt`);
  const relFile = `${dateKey}/${safeCam}.txt`;
  const cleanSpeaker = String(speaker || 'Speaker').trim().slice(0, 40);
  const line = `[${formatClock(validDate)}] [${cameraName}] ${cleanSpeaker} (${source}): ${cleanText}\n`;
  fs.appendFileSync(filePath, line, 'utf8');

  const entry = {
    id: makeId('cap'),
    dateKey,
    cameraId: cameraId || null,
    cameraName: String(cameraName || 'General').slice(0, 60),
    speaker: cleanSpeaker,
    source: String(source || 'mic').slice(0, 30),
    text: cleanText,
    file: relFile,
    timestamp: validDate.toISOString()
  };

  const list = loadIndex();
  list.unshift(entry);
  saveIndex(list);
  return entry;
}

function listCaptions({ dateKey = '', cameraId = '', q = '', limit = 150 } = {}) {
  let list = loadIndex();
  if (dateKey) list = list.filter((e) => e.dateKey === dateKey);
  if (cameraId) list = list.filter((e) => e.cameraId === cameraId);
  const needle = String(q || '').trim().toLowerCase();
  if (needle) {
    const terms = needle.split(/\s+/).filter(Boolean);
    list = list.filter((e) => {
      const hay = `${e.cameraName} ${e.speaker} ${e.source} ${e.text}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }
  const dates = Array.from(new Set(loadIndex().map((e) => e.dateKey))).sort().reverse();
  return {
    dates,
    count: list.length,
    captions: list.slice(0, Math.max(1, Math.min(500, Number(limit) || 150)))
  };
}

function resolveTranscriptFile(relPath) {
  ensureTranscriptDirs();
  const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!/^\d{4}-\d{2}-\d{2}\/[a-zA-Z0-9._-]+\.txt$/.test(clean)) return null;
  const resolved = path.resolve(TRANSCRIPTS_DIR, clean);
  if (!resolved.startsWith(TRANSCRIPTS_DIR + path.sep)) return null;
  return resolved;
}

function exportTranscriptText({ dateKey = '', cameraName = '' } = {}) {
  const { captions } = listCaptions({ dateKey, limit: 500 });
  const filtered = cameraName
    ? captions.filter((c) => c.cameraName.toLowerCase() === String(cameraName).toLowerCase())
    : captions;
  return filtered
    .slice()
    .reverse()
    .map((c) => `[${c.dateKey} ${c.timestamp.slice(11, 19)}] [${c.cameraName}] ${c.speaker} (${c.source}): ${c.text}`)
    .join('\n') + (filtered.length ? '\n' : '');
}

function clearCaptions() {
  saveIndex([]);
  return true;
}

module.exports = {
  TRANSCRIPTS_DIR,
  appendCaption,
  listCaptions,
  resolveTranscriptFile,
  exportTranscriptText,
  clearCaptions
};
