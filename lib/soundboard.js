'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, ensureDirs, makeId } = require('./store');

const SB_DIR = path.join(DATA_DIR, 'soundboard');
const SB_AUDIO_DIR = path.join(SB_DIR, 'audio');
const SB_IMG_DIR = path.join(SB_DIR, 'images');
const SB_PATH = path.join(SB_DIR, 'soundboard.json');

const AUDIO_EXT_BY_MIME = {
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/ogg': '.ogg',
  'audio/webm': '.webm',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/aac': '.aac'
};

const IMG_EXT_BY_MIME = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif'
};

function ensureSbDirs() {
  ensureDirs();
  fs.mkdirSync(SB_AUDIO_DIR, { recursive: true });
  fs.mkdirSync(SB_IMG_DIR, { recursive: true });
}

function defaultPads() {
  return [
    { id: 'pad_welcome', label: 'Welcome / Hello', icon: '👋', color: '#22c55e', synthKey: 'chime_hello', volume: 85, target: 'both', audioFile: '', audioMime: '', imageFile: '', imageMime: '' },
    { id: 'pad_package', label: 'Leave Package', icon: '📦', color: '#38bdf8', synthKey: 'chime_soft', volume: 85, target: 'both', audioFile: '', audioMime: '', imageFile: '', imageMime: '' },
    { id: 'pad_dog', label: 'Guard Dog', icon: '🐕', color: '#f59e0b', synthKey: 'guard_dog', volume: 95, target: 'both', audioFile: '', audioMime: '', imageFile: '', imageMime: '' },
    { id: 'pad_lion', label: "Lion's Roar", icon: '🦁', color: '#f97316', synthKey: 'lion_roar', volume: 95, target: 'both', audioFile: '', audioMime: '', imageFile: '', imageMime: '' },
    { id: 'pad_ghost', label: 'Ghost Wail', icon: '👻', color: '#a855f7', synthKey: 'ghost_wail', volume: 85, target: 'both', audioFile: '', audioMime: '', imageFile: '', imageMime: '' },
    { id: 'pad_siren', label: 'Warning Siren', icon: '🚨', color: '#ef4444', synthKey: 'klaxon', volume: 95, target: 'both', audioFile: '', audioMime: '', imageFile: '', imageMime: '' },
    { id: 'pad_horn', label: 'Air Horn', icon: '📣', color: '#eab308', synthKey: 'air_horn', volume: 95, target: 'both', audioFile: '', audioMime: '', imageFile: '', imageMime: '' },
    { id: 'pad_clear', label: 'All Clear', icon: '✅', color: '#10b981', synthKey: 'chime_clear', volume: 80, target: 'pc', audioFile: '', audioMime: '', imageFile: '', imageMime: '' }
  ];
}

function loadSoundboard() {
  ensureSbDirs();
  try {
    if (!fs.existsSync(SB_PATH)) {
      const init = { pads: defaultPads(), defaultTarget: 'pc' };
      fs.writeFileSync(SB_PATH, JSON.stringify(init, null, 2), 'utf8');
      return init;
    }
    const raw = JSON.parse(fs.readFileSync(SB_PATH, 'utf8'));
    return {
      pads: Array.isArray(raw.pads) && raw.pads.length ? raw.pads : defaultPads(),
      defaultTarget: ['pc', 'camera', 'both'].includes(raw.defaultTarget) ? raw.defaultTarget : 'pc'
    };
  } catch {
    return { pads: defaultPads(), defaultTarget: 'pc' };
  }
}

function saveSoundboard(state) {
  ensureSbDirs();
  fs.writeFileSync(SB_PATH, JSON.stringify(state, null, 2), 'utf8');
  return state;
}

function decoratePad(p) {
  const hasAudio = Boolean(p.audioFile && fs.existsSync(path.join(SB_AUDIO_DIR, p.audioFile)));
  const hasImage = Boolean(p.imageFile && fs.existsSync(path.join(SB_IMG_DIR, p.imageFile)));
  return {
    id: p.id,
    label: p.label,
    icon: p.icon || '🔊',
    color: p.color || '#38bdf8',
    synthKey: p.synthKey || 'chime_hello',
    volume: Math.max(0, Math.min(100, Number(p.volume) || 85)),
    target: ['pc', 'camera', 'both'].includes(p.target) ? p.target : 'pc',
    hasAudio,
    audioUrl: hasAudio ? `/api/soundboard/${encodeURIComponent(p.id)}/audio` : null,
    audioMime: hasAudio ? (p.audioMime || 'audio/mpeg') : null,
    hasImage,
    imageUrl: hasImage ? `/api/soundboard/${encodeURIComponent(p.id)}/image` : null,
    imageMime: hasImage ? (p.imageMime || 'image/png') : null
  };
}

function decorateSoundboardPublic(state = null) {
  const s = state || loadSoundboard();
  return {
    defaultTarget: s.defaultTarget || 'pc',
    pads: s.pads.map(decoratePad)
  };
}

function saveDataUrlAsset(dataUrl, dir, extMap, maxBytes, prefix) {
  const m = String(dataUrl || '').match(/^data:([^;]+);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw new Error('Invalid file upload format (expected base64 data URL)');
  const mime = m[1].toLowerCase().trim();
  const ext = extMap[mime];
  if (!ext) throw new Error(`Unsupported file type: ${mime}`);
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > maxBytes) throw new Error(`File too large (max ${(maxBytes / (1024 * 1024)).toFixed(1)} MB)`);
  ensureSbDirs();
  const filename = `${prefix}_${Date.now()}${ext}`;
  fs.writeFileSync(path.join(dir, filename), buf);
  return { filename, mime };
}

function safeUnlink(dir, filename) {
  if (!filename) return;
  const resolved = path.join(dir, path.basename(filename));
  try { if (fs.existsSync(resolved)) fs.unlinkSync(resolved); } catch {}
}

function createPad(input = {}) {
  const state = loadSoundboard();
  const label = String(input.label || 'New Sound').trim().slice(0, 40) || 'New Sound';
  const id = makeId('pad');
  const pad = {
    id,
    label,
    icon: String(input.icon || '🔊').slice(0, 6),
    color: /^#[0-9a-fA-F]{6}$/.test(String(input.color || '')) ? String(input.color) : '#38bdf8',
    synthKey: String(input.synthKey || 'chime_hello'),
    volume: Math.max(0, Math.min(100, Number(input.volume) || 85)),
    target: ['pc', 'camera', 'both'].includes(input.target) ? input.target : 'pc',
    audioFile: '',
    audioMime: '',
    imageFile: '',
    imageMime: ''
  };
  if (input.audioDataUrl) {
    const saved = saveDataUrlAsset(input.audioDataUrl, SB_AUDIO_DIR, AUDIO_EXT_BY_MIME, 8 * 1024 * 1024, id);
    pad.audioFile = saved.filename;
    pad.audioMime = saved.mime;
  }
  if (input.imageDataUrl) {
    const saved = saveDataUrlAsset(input.imageDataUrl, SB_IMG_DIR, IMG_EXT_BY_MIME, 4 * 1024 * 1024, id);
    pad.imageFile = saved.filename;
    pad.imageMime = saved.mime;
  }
  state.pads.push(pad);
  saveSoundboard(state);
  return decoratePad(pad);
}

function updatePad(id, patch = {}) {
  const state = loadSoundboard();
  const pad = state.pads.find((p) => p.id === id);
  if (!pad) throw new Error('Soundboard button not found');
  if (patch.label !== undefined) pad.label = String(patch.label || 'Sound').trim().slice(0, 40) || pad.label;
  if (patch.icon !== undefined) pad.icon = String(patch.icon || '🔊').slice(0, 6);
  if (patch.color !== undefined && /^#[0-9a-fA-F]{6}$/.test(String(patch.color))) pad.color = String(patch.color);
  if (patch.synthKey !== undefined) pad.synthKey = String(patch.synthKey || 'chime_hello');
  if (patch.volume !== undefined) pad.volume = Math.max(0, Math.min(100, Number(patch.volume) || 85));
  if (['pc', 'camera', 'both'].includes(patch.target)) pad.target = patch.target;

  if (patch.audioDataUrl) {
    safeUnlink(SB_AUDIO_DIR, pad.audioFile);
    const saved = saveDataUrlAsset(patch.audioDataUrl, SB_AUDIO_DIR, AUDIO_EXT_BY_MIME, 8 * 1024 * 1024, id);
    pad.audioFile = saved.filename;
    pad.audioMime = saved.mime;
  }
  if (patch.clearAudio) {
    safeUnlink(SB_AUDIO_DIR, pad.audioFile);
    pad.audioFile = '';
    pad.audioMime = '';
  }
  if (patch.imageDataUrl) {
    safeUnlink(SB_IMG_DIR, pad.imageFile);
    const saved = saveDataUrlAsset(patch.imageDataUrl, SB_IMG_DIR, IMG_EXT_BY_MIME, 4 * 1024 * 1024, id);
    pad.imageFile = saved.filename;
    pad.imageMime = saved.mime;
  }
  if (patch.clearImage) {
    safeUnlink(SB_IMG_DIR, pad.imageFile);
    pad.imageFile = '';
    pad.imageMime = '';
  }
  saveSoundboard(state);
  return decoratePad(pad);
}

function deletePad(id) {
  const state = loadSoundboard();
  const idx = state.pads.findIndex((p) => p.id === id);
  if (idx === -1) return false;
  const [removed] = state.pads.splice(idx, 1);
  safeUnlink(SB_AUDIO_DIR, removed.audioFile);
  safeUnlink(SB_IMG_DIR, removed.imageFile);
  saveSoundboard(state);
  return true;
}

function getPadAsset(id, kind) {
  const state = loadSoundboard();
  const pad = state.pads.find((p) => p.id === id);
  if (!pad) return null;
  if (kind === 'audio' && pad.audioFile) {
    const resolved = path.join(SB_AUDIO_DIR, path.basename(pad.audioFile));
    if (fs.existsSync(resolved)) return { resolved, mime: pad.audioMime || 'audio/mpeg', pad };
  }
  if (kind === 'image' && pad.imageFile) {
    const resolved = path.join(SB_IMG_DIR, path.basename(pad.imageFile));
    if (fs.existsSync(resolved)) return { resolved, mime: pad.imageMime || 'image/png', pad };
  }
  return null;
}

function setDefaultTarget(target) {
  const state = loadSoundboard();
  if (['pc', 'camera', 'both'].includes(target)) state.defaultTarget = target;
  saveSoundboard(state);
  return decorateSoundboardPublic(state);
}

module.exports = {
  loadSoundboard,
  decorateSoundboardPublic,
  createPad,
  updatePad,
  deletePad,
  getPadAsset,
  setDefaultTarget
};
