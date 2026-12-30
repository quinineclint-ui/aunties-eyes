'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, ensureDirs, makeId } = require('./store');

const DETERRENTS_PATH = path.join(DATA_DIR, 'deterrents.json');
const DETERRENTS_AUDIO_DIR = path.join(DATA_DIR, 'deterrent-audio');

const DEFAULT_PRESETS = [
  {
    id: 'det_lion_roar',
    name: "Lion's Roar",
    category: 'wildlife',
    synthKey: 'lion_roar',
    description: 'Deep guttural chest roar + trailing growl to scatter wildlife or shock intruders.',
    defaultVolume: 90,
    durationSec: 4,
    realSourceHint: 'https://freesound.org/search/?q=lion+roar+cc0'
  },
  {
    id: 'det_ghost_wail',
    name: 'Ghost Wailing',
    category: 'spooky',
    synthKey: 'ghost_wail',
    description: 'Eerie undulating phantom wail with echoing harmonic shimmer for late-night trespassers.',
    defaultVolume: 85,
    durationSec: 5,
    realSourceHint: 'https://freesound.org/search/?q=ghost+wail+cc0'
  },
  {
    id: 'det_guard_dog',
    name: 'Guard Dog Bark',
    category: 'trespasser',
    synthKey: 'guard_dog',
    description: 'Deep, rapid large-breed defensive barking burst.',
    defaultVolume: 92,
    durationSec: 4,
    realSourceHint: 'https://freesound.org/search/?q=large+dog+barking+cc0'
  },
  {
    id: 'det_wolf_howl',
    name: 'Wolf Howl',
    category: 'wildlife',
    synthKey: 'wolf_howl',
    description: 'Territorial rising-and-falling howl effective on coyotes, foxes, and deer.',
    defaultVolume: 85,
    durationSec: 5,
    realSourceHint: 'https://freesound.org/search/?q=wolf+howl+cc0'
  },
  {
    id: 'det_rattlesnake',
    name: 'Rattlesnake Warning',
    category: 'wildlife',
    synthKey: 'rattlesnake',
    description: 'Sharp high-frequency dry tail rattle burst to startle pests and wildlife.',
    defaultVolume: 80,
    durationSec: 3,
    realSourceHint: 'https://freesound.org/search/?q=rattlesnake+rattle+cc0'
  },
  {
    id: 'det_hawk_screech',
    name: 'Hawk / Owl Screech',
    category: 'wildlife',
    synthKey: 'hawk_screech',
    description: 'Piercing predator bird call to clear birds, squirrels, and small yard pests.',
    defaultVolume: 82,
    durationSec: 3,
    realSourceHint: 'https://freesound.org/search/?q=red+tailed+hawk+screech+cc0'
  },
  {
    id: 'det_air_horn',
    name: 'Bear / Air Horn',
    category: 'trespasser',
    synthKey: 'air_horn',
    description: 'Blasting dual-tone pressurized air horn for immediate perimeter deterrence.',
    defaultVolume: 95,
    durationSec: 3,
    realSourceHint: 'https://freesound.org/search/?q=air+horn+blast+cc0'
  },
  {
    id: 'det_thunder',
    name: 'Thunder Crack',
    category: 'wildlife',
    synthKey: 'thunder',
    description: 'Sharp lightning crack rolling into heavy low thunder rumble.',
    defaultVolume: 90,
    durationSec: 5,
    realSourceHint: 'https://freesound.org/search/?q=thunder+crack+cc0'
  },
  {
    id: 'det_spooky_chains',
    name: 'Chains & Eerie Wind',
    category: 'spooky',
    synthKey: 'spooky_chains',
    description: 'Rattling metallic chains over hollow howling night wind.',
    defaultVolume: 80,
    durationSec: 5,
    realSourceHint: 'https://freesound.org/search/?q=spooky+chains+wind+cc0'
  },
  {
    id: 'det_klaxon',
    name: 'Tactical Klaxon',
    category: 'trespasser',
    synthKey: 'klaxon',
    description: 'Alternating high-urgency security siren sweep.',
    defaultVolume: 95,
    durationSec: 4,
    realSourceHint: 'https://freesound.org/search/?q=security+alarm+siren+cc0'
  }
];

function defaultState() {
  return {
    enabled: true,
    cooldownSec: 25,
    respectQuietHours: false,
    quietStart: '23:00',
    quietEnd: '06:30',
    flashCameraLight: true,
    spotlightPattern: 'alert_flash',
    spotlightDurationSec: 20,
    presets: DEFAULT_PRESETS.map((p) => ({
      ...p,
      audioFilename: null,
      audioMime: null,
      audioSizeBytes: 0,
      custom: false
    })),
    // Default rule mappings by detection category / identity status tag
    assignments: {
      wildlife: 'det_lion_roar',
      unknown_person: 'det_guard_dog',
      trespasser: 'det_ghost_wail',
      restricted: 'det_air_horn',
      danger: 'det_klaxon',
      unknown_vehicle: ''
    }
  };
}

function ensureDeterrentDirs() {
  ensureDirs();
  fs.mkdirSync(DETERRENTS_AUDIO_DIR, { recursive: true });
}

function loadDeterrents() {
  ensureDeterrentDirs();
  try {
    if (!fs.existsSync(DETERRENTS_PATH)) return defaultState();
    const raw = JSON.parse(fs.readFileSync(DETERRENTS_PATH, 'utf8'));
    const base = defaultState();
    const mergedPresets = Array.isArray(raw.presets) && raw.presets.length ? raw.presets : base.presets;
    const allowedPatterns = ['solid', 'slow_pulse', 'alert_flash', 'deterrent_flash'];
    return {
      enabled: raw.enabled !== false,
      cooldownSec: Math.max(3, Math.min(300, Number(raw.cooldownSec) || 25)),
      respectQuietHours: Boolean(raw.respectQuietHours),
      quietStart: String(raw.quietStart || '23:00').slice(0, 5),
      quietEnd: String(raw.quietEnd || '06:30').slice(0, 5),
      flashCameraLight: raw.flashCameraLight !== false,
      spotlightPattern: allowedPatterns.includes(raw.spotlightPattern) ? raw.spotlightPattern : 'alert_flash',
      spotlightDurationSec: Math.max(5, Math.min(30, Number(raw.spotlightDurationSec) || 20)),
      presets: mergedPresets,
      assignments: { ...base.assignments, ...(raw.assignments || {}) }
    };
  } catch {
    return defaultState();
  }
}

function saveDeterrents(state) {
  ensureDeterrentDirs();
  fs.writeFileSync(DETERRENTS_PATH, JSON.stringify(state, null, 2), 'utf8');
  return state;
}

function decoratePreset(p) {
  return {
    id: p.id,
    name: p.name,
    category: p.category || 'custom',
    synthKey: p.synthKey || null,
    description: p.description || '',
    defaultVolume: Math.max(10, Math.min(100, Number(p.defaultVolume) || 85)),
    durationSec: Math.max(1, Math.min(15, Number(p.durationSec) || 4)),
    realSourceHint: p.realSourceHint || 'https://freesound.org/',
    hasRealAudio: Boolean(p.audioFilename),
    audioUrl: p.audioFilename ? `/api/deterrents/${encodeURIComponent(p.id)}/audio` : null,
    audioSizeBytes: p.audioSizeBytes || 0,
    custom: Boolean(p.custom)
  };
}

function decorateDeterrentsPublic(state = loadDeterrents()) {
  return {
    enabled: state.enabled,
    cooldownSec: state.cooldownSec,
    respectQuietHours: state.respectQuietHours,
    quietStart: state.quietStart,
    quietEnd: state.quietEnd,
    flashCameraLight: state.flashCameraLight !== false,
    spotlightPattern: state.spotlightPattern || 'alert_flash',
    spotlightDurationSec: Math.max(5, Math.min(30, Number(state.spotlightDurationSec) || 20)),
    assignments: state.assignments,
    presets: (state.presets || []).map(decoratePreset)
  };
}

function isInQuietHours(state, now = new Date()) {
  if (!state.respectQuietHours) return false;
  const mins = now.getHours() * 60 + now.getMinutes();
  const [sh, sm] = String(state.quietStart || '23:00').split(':').map(Number);
  const [eh, em] = String(state.quietEnd || '06:30').split(':').map(Number);
  const startM = (Number.isFinite(sh) ? sh : 23) * 60 + (Number.isFinite(sm) ? sm : 0);
  const endM = (Number.isFinite(eh) ? eh : 6) * 60 + (Number.isFinite(em) ? em : 30);
  if (startM <= endM) return mins >= startM && mins <= endM;
  return mins >= startM || mins <= endM;
}

const lastTriggeredByKey = new Map();

function resetCooldownsForTest() {
  lastTriggeredByKey.clear();
}

/**
 * Picks the best matching audio deterrent preset for a detection + identity + rule evaluation.
 * Never triggers automatically for trusted/ok identities unless they explicitly set a deterrentId.
 */
function pickDeterrentForDetection({ identity, category, evaluation, cameraId, now = new Date(), ignoreCooldown = false }) {
  const state = loadDeterrents();
  if (!state.enabled) return null;
  if (isInQuietHours(state, now)) return null;

  let chosenId = '';
  let reason = '';

  // 1. Explicit per-identity assignment wins (works for wildlife, trespassers, specific known threats)
  if (identity && identity.deterrentId) {
    chosenId = identity.deterrentId;
    reason = `Assigned to ${identity.name}`;
  } else if (identity && identity.alertTier === 'trusted' && identity.statusTag !== 'danger' && identity.statusTag !== 'restricted') {
    // Never blast trusted family/pets automatically!
    return null;
  } else if (identity && identity.statusTag === 'danger' && state.assignments.danger) {
    chosenId = state.assignments.danger;
    reason = `Status: Danger (${identity.name})`;
  } else if (identity && identity.statusTag === 'restricted' && state.assignments.restricted) {
    chosenId = state.assignments.restricted;
    reason = `Status: Restricted (${identity.name})`;
  } else if (evaluation?.action === 'suppress' || evaluation?.action === 'quiet_log') {
    return null;
  } else if (category === 'pet' && !identity && state.assignments.wildlife) {
    chosenId = state.assignments.wildlife;
    reason = 'Unidentified wildlife/animal';
  } else if (identity && /wildlife|coyote|deer|raccoon|bear|stray/i.test(identity.role || '') && state.assignments.wildlife) {
    chosenId = state.assignments.wildlife;
    reason = `Wildlife role (${identity.name})`;
  } else if (category === 'person' && !identity) {
    if (evaluation?.action === 'full_alarm' && state.assignments.trespasser) {
      chosenId = state.assignments.trespasser;
      reason = 'Trespasser / full alarm';
    } else if (state.assignments.unknown_person) {
      chosenId = state.assignments.unknown_person;
      reason = 'Unknown person alert';
    }
  } else if (category === 'vehicle' && !identity && state.assignments.unknown_vehicle) {
    chosenId = state.assignments.unknown_vehicle;
    reason = 'Unknown vehicle alert';
  }

  if (!chosenId) return null;
  const preset = state.presets.find((p) => p.id === chosenId);
  if (!preset) return null;

  const key = `${cameraId || 'all'}:${chosenId}`;
  const nowMs = now.getTime();
  if (!ignoreCooldown) {
    const prevMs = lastTriggeredByKey.get(key) || 0;
    if (nowMs - prevMs < state.cooldownSec * 1000) {
      return null;
    }
  }
  lastTriggeredByKey.set(key, nowMs);

  return {
    preset: decoratePreset(preset),
    reason,
    triggeredAt: now.toISOString()
  };
}

function saveRealAudioForPreset(presetId, dataUrl) {
  ensureDeterrentDirs();
  const m = String(dataUrl || '').match(/^data:audio\/([a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) throw new Error('Expected base64 audio file (mp3, wav, ogg, m4a, or webm)');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length < 64) throw new Error('Audio file appears empty');
  if (buf.length > 10 * 1024 * 1024) throw new Error('Audio file must be under 10 MB');

  const rawFmt = m[1].toLowerCase();
  const ext = rawFmt.includes('mpeg') || rawFmt.includes('mp3')
    ? 'mp3'
    : rawFmt.includes('wav')
      ? 'wav'
      : rawFmt.includes('ogg')
        ? 'ogg'
        : rawFmt.includes('mp4') || rawFmt.includes('m4a')
          ? 'm4a'
          : 'webm';

  const state = loadDeterrents();
  const preset = state.presets.find((p) => p.id === presetId);
  if (!preset) throw new Error('Deterrent preset not found');

  // Remove previous file if replaced
  if (preset.audioFilename) {
    const oldPath = path.resolve(DETERRENTS_AUDIO_DIR, path.basename(preset.audioFilename));
    if (oldPath.startsWith(DETERRENTS_AUDIO_DIR + path.sep) && fs.existsSync(oldPath)) {
      fs.unlinkSync(oldPath);
    }
  }

  const filename = `${presetId.replace(/[^a-zA-Z0-9_-]/g, '')}_${Date.now()}.${ext}`;
  const fullPath = path.join(DETERRENTS_AUDIO_DIR, filename);
  fs.writeFileSync(fullPath, buf);

  preset.audioFilename = filename;
  preset.audioMime = `audio/${rawFmt}`;
  preset.audioSizeBytes = buf.length;
  saveDeterrents(state);
  return decoratePreset(preset);
}

function clearRealAudioForPreset(presetId) {
  const state = loadDeterrents();
  const preset = state.presets.find((p) => p.id === presetId);
  if (!preset) throw new Error('Deterrent preset not found');
  if (preset.audioFilename) {
    const oldPath = path.resolve(DETERRENTS_AUDIO_DIR, path.basename(preset.audioFilename));
    if (oldPath.startsWith(DETERRENTS_AUDIO_DIR + path.sep) && fs.existsSync(oldPath)) {
      fs.unlinkSync(oldPath);
    }
  }
  preset.audioFilename = null;
  preset.audioMime = null;
  preset.audioSizeBytes = 0;
  saveDeterrents(state);
  return decoratePreset(preset);
}

function createCustomPreset({ name, category = 'custom', description = '', defaultVolume = 85, durationSec = 4, dataUrl = null }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Deterrent name is required');
  const state = loadDeterrents();
  const id = makeId('det');
  const preset = {
    id,
    name: cleanName.slice(0, 60),
    category: ['wildlife', 'trespasser', 'spooky', 'custom'].includes(category) ? category : 'custom',
    synthKey: 'klaxon',
    description: String(description || 'Custom real-world deterrent audio clip.').slice(0, 200),
    defaultVolume: Math.max(10, Math.min(100, Number(defaultVolume) || 85)),
    durationSec: Math.max(1, Math.min(15, Number(durationSec) || 4)),
    realSourceHint: 'https://freesound.org/',
    audioFilename: null,
    audioMime: null,
    audioSizeBytes: 0,
    custom: true
  };
  state.presets.push(preset);
  saveDeterrents(state);
  if (dataUrl) return saveRealAudioForPreset(id, dataUrl);
  return decoratePreset(preset);
}

function deleteCustomPreset(presetId) {
  const state = loadDeterrents();
  const idx = state.presets.findIndex((p) => p.id === presetId);
  if (idx === -1) return false;
  const p = state.presets[idx];
  if (!p.custom) throw new Error('Built-in presets cannot be deleted (you can replace or clear their real audio file).');
  if (p.audioFilename) {
    const oldPath = path.resolve(DETERRENTS_AUDIO_DIR, path.basename(p.audioFilename));
    if (oldPath.startsWith(DETERRENTS_AUDIO_DIR + path.sep) && fs.existsSync(oldPath)) {
      fs.unlinkSync(oldPath);
    }
  }
  state.presets.splice(idx, 1);
  // Remove references from assignments
  for (const [k, v] of Object.entries(state.assignments || {})) {
    if (v === presetId) state.assignments[k] = '';
  }
  saveDeterrents(state);
  return true;
}

function getDeterrentAudioFile(presetId) {
  const state = loadDeterrents();
  const preset = state.presets.find((p) => p.id === presetId);
  if (!preset || !preset.audioFilename) return null;
  const clean = path.basename(preset.audioFilename);
  const resolved = path.resolve(DETERRENTS_AUDIO_DIR, clean);
  if (!resolved.startsWith(DETERRENTS_AUDIO_DIR + path.sep) || !fs.existsSync(resolved)) return null;
  return { preset, resolved };
}

module.exports = {
  loadDeterrents,
  saveDeterrents,
  decorateDeterrentsPublic,
  pickDeterrentForDetection,
  saveRealAudioForPreset,
  clearRealAudioForPreset,
  createCustomPreset,
  deleteCustomPreset,
  getDeterrentAudioFile,
  resetCooldownsForTest
};
