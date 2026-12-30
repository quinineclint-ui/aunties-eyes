'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const SNAPSHOTS_DIR = path.join(DATA_DIR, 'snapshots');
const IDENTITIES_DIR = path.join(DATA_DIR, 'identities');
const CROPS_DIR = path.join(DATA_DIR, 'crops');
const CACHE_DIR = path.join(DATA_DIR, 'cache');
const DOCS_DIR = path.join(DATA_DIR, 'property-docs');
const MAP_DIR = path.join(DATA_DIR, 'map');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const EVENTS_PATH = path.join(DATA_DIR, 'events.json');
const IDENTITIES_PATH = path.join(DATA_DIR, 'identities.json');
const SCHEDULES_PATH = path.join(DATA_DIR, 'schedules.json');
const LIGHTS_PATH = path.join(DATA_DIR, 'lights.json');
const AUDIO_PATH = path.join(DATA_DIR, 'audio.json');
const BUTLER_PATH = path.join(DATA_DIR, 'butler.json');
const MAP_PATH = path.join(DATA_DIR, 'map.json');
const KP2P_PASS_PATH = path.join(DATA_DIR, 'kp2p.pass');
const GO2RTC_YAML_PATH = path.resolve(process.env.GO2RTC_CONFIG_PATH || path.join(DATA_DIR, 'go2rtc.yaml'));

function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(SNAPSHOTS_DIR, { recursive: true });
  fs.mkdirSync(IDENTITIES_DIR, { recursive: true });
  fs.mkdirSync(CROPS_DIR, { recursive: true });
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.mkdirSync(DOCS_DIR, { recursive: true });
  fs.mkdirSync(MAP_DIR, { recursive: true });
}

function nowIso() {
  return new Date().toISOString();
}

function makeId(prefix = 'id') {
  return `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
}

function defaultRotation(durationSec = 12, frequency = 1, enabled = true) {
  return { enabled, durationSec, frequency };
}

function defaultConfig() {
  return {
    version: 3,
    siteName: 'My Property',
    mode: 'demo', // 'demo' | 'live'
    defaultLayout: 'focus', // Focus view (1 large + thumbnails) is default
    cycleSeconds: 12,
    solar: {
      batteryMode: 'eco', // 'eco' | 'balanced' | 'all_live'
      balancedRefreshSec: 300,
      idleSleepSec: 300
    },
    slideshow: {
      autoStart: false,
      defaultDurationSec: 12,
      pauseOnInteract: true,
      autoSwitchOnDetect: true,
      allLiveOnDetect: true,
      detectTrigger: 'full_alarm', // 'full_alarm' | 'alerts' | 'all'
      detectHoldSec: 20,
      fastPrewarm: true,
      waitForFirstFrame: true,
      prewarmLeadSec: 9,
      warmStandbySec: 18,
      maxWaitLoadSec: 30,
      autoHdOnDetect: true,
      batteryAwareRotation: true
    },
    notifications: {
      soundEnabled: true,
      webhookUrl: '',
      webhookFormat: 'json', // 'json' | 'ntfy'
      aiWorkerUrl: process.env.AI_WORKER_URL || 'http://127.0.0.1:8000'
    },
    nvr: {
      host: '192.168.1.100',
      port: 10000,
      httpPort: 80,
      bubblePort: 34567,
      kp2pPort: 10000,
      kp2pTranscode: 'copy', // 'copy' | 'h264'
      eseeid: '',
      username: 'admin',
      password: '',
      protocol: 'kp2p', // 'kp2p' | 'rtsp' | 'bubble' | 'eseecloud' | 'custom'
      channels: 4
    },
    cameras: [
      {
        id: 'cam_driveway',
        name: 'Front Driveway',
        location: 'Exterior · North',
        channel: 0,
        streamKey: 'driveway',
        protocol: 'kp2p',
        host: '',
        port: 10000,
        httpPort: 80,
        username: 'admin',
        password: '',
        customMainUrl: '',
        customSubUrl: '',
        snapshotUrl: '',
        enabled: true,
        ptzEnabled: true,
        audioEnabled: true,
        nightVision: false,
        preferredQuality: 'main',
        rotation: defaultRotation(14, 1, true),
        demoImage: '/demo/driveway.jpg',
        demoResolution: '2560x1440',
        demoCodec: 'H.265',
        demoBitrate: '3.8 Mbps',
        demoFps: 15,
        createdAt: nowIso()
      },
      {
        id: 'cam_porch',
        name: 'Front Porch',
        location: 'Entrance · Main Door',
        channel: 1,
        streamKey: 'porch',
        protocol: 'kp2p',
        host: '',
        port: 10000,
        httpPort: 80,
        username: 'admin',
        password: '',
        customMainUrl: '',
        customSubUrl: '',
        snapshotUrl: '',
        enabled: true,
        ptzEnabled: false,
        audioEnabled: true,
        nightVision: false,
        preferredQuality: 'main',
        rotation: defaultRotation(12, 1, true),
        demoImage: '/demo/porch.jpg',
        demoResolution: '2560x1440',
        demoCodec: 'H.265',
        demoBitrate: '3.2 Mbps',
        demoFps: 15,
        createdAt: nowIso()
      },
      {
        id: 'cam_backyard',
        name: 'Backyard Patio',
        location: 'Exterior · South',
        channel: 2,
        streamKey: 'backyard',
        protocol: 'kp2p',
        host: '',
        port: 10000,
        httpPort: 80,
        username: 'admin',
        password: '',
        customMainUrl: '',
        customSubUrl: '',
        snapshotUrl: '',
        enabled: true,
        ptzEnabled: true,
        audioEnabled: true,
        nightVision: false,
        preferredQuality: 'main',
        rotation: defaultRotation(10, 1, true),
        demoImage: '/demo/backyard.jpg',
        demoResolution: '2560x1440',
        demoCodec: 'H.265',
        demoBitrate: '2.4 Mbps',
        demoFps: 15,
        createdAt: nowIso()
      },
      {
        id: 'cam_sidegate',
        name: 'Side Gate',
        location: 'Perimeter · West',
        channel: 3,
        streamKey: 'sidegate',
        protocol: 'kp2p',
        host: '',
        port: 10000,
        httpPort: 80,
        username: 'admin',
        password: '',
        customMainUrl: '',
        customSubUrl: '',
        snapshotUrl: '',
        enabled: true,
        ptzEnabled: false,
        audioEnabled: false,
        nightVision: false,
        preferredQuality: 'sub',
        rotation: defaultRotation(7, 2, true),
        demoImage: '/demo/sidegate.jpg',
        demoResolution: '800x448',
        demoCodec: 'H.265',
        demoBitrate: '0.8 Mbps',
        demoFps: 15,
        createdAt: nowIso()
      }
    ]
  };
}

function defaultIdentities() {
  return [
    {
      id: 'id_kid_1',
      name: 'Alex',
      category: 'person', // 'person' | 'pet' | 'vehicle'
      role: 'kid',
      alertTier: 'trusted', // 'trusted' | 'known' | 'alert'
      plate: '',
      notes: 'Sample kid profile — upload reference photos or tag detections to replace.',
      photos: [],
      createdAt: nowIso()
    },
    {
      id: 'id_kid_2',
      name: 'Maya',
      category: 'person',
      role: 'kid',
      alertTier: 'trusted',
      plate: '',
      notes: 'Sample kid profile — upload reference photos or tag detections to replace.',
      photos: [],
      createdAt: nowIso()
    },
    {
      id: 'id_pet_dog',
      name: 'Buddy',
      category: 'pet',
      role: 'dog',
      alertTier: 'trusted',
      plate: '',
      notes: 'Family dog — allowed outside during daytime schedule.',
      photos: [],
      createdAt: nowIso()
    },
    {
      id: 'id_veh_suv',
      name: 'Family SUV',
      category: 'vehicle',
      role: 'mine',
      alertTier: 'trusted',
      plate: '',
      notes: 'Dark blue SUV parked in driveway. Add plate number for exact LPR match.',
      photos: [],
      createdAt: nowIso()
    }
  ];
}

function defaultSchedules() {
  return [
    {
      id: 'sch_dogs_day',
      name: 'Dogs allowed outside',
      enabled: true,
      priority: 40,
      days: [0, 1, 2, 3, 4, 5, 6], // 0=Sun..6=Sat
      startTime: '07:00',
      endTime: '21:30',
      cameraIds: ['cam_backyard', 'cam_sidegate'],
      target: 'category:pet',
      action: 'suppress', // 'full_alarm' | 'notify' | 'quiet_log' | 'suppress'
      sound: false,
      snapshot: false,
      webhook: false,
      notes: 'Suppresses alarms while dogs are out in the yard during the day.'
    },
    {
      id: 'sch_kids_afterschool',
      name: 'Kids coming home',
      enabled: true,
      priority: 50,
      days: [1, 2, 3, 4, 5],
      startTime: '14:30',
      endTime: '18:30',
      cameraIds: ['cam_driveway', 'cam_porch'],
      target: 'role:kid',
      action: 'quiet_log',
      sound: false,
      snapshot: true,
      webhook: false,
      lightSceneId: 'lsc_welcome_porch',
      notes: 'Quietly logs kids arriving home on weekdays without sounding an alarm.'
    },
    {
      id: 'sch_my_vehicles',
      name: 'My vehicles arriving',
      enabled: true,
      priority: 45,
      days: [0, 1, 2, 3, 4, 5, 6],
      startTime: '05:30',
      endTime: '23:30',
      cameraIds: ['cam_driveway'],
      target: 'role:mine',
      action: 'quiet_log',
      sound: false,
      snapshot: false,
      webhook: false,
      lightSceneId: 'lsc_welcome_porch',
      notes: 'Known family vehicles in the driveway are logged quietly.'
    },
    {
      id: 'sch_night_alarm',
      name: 'Night full alarm',
      enabled: true,
      priority: 80,
      days: [0, 1, 2, 3, 4, 5, 6],
      startTime: '22:00',
      endTime: '06:00',
      cameraIds: [], // empty = all cameras
      target: 'unknown_person',
      action: 'full_alarm',
      sound: true,
      snapshot: true,
      webhook: true,
      lightSceneId: 'lsc_alarm_flash',
      notes: 'Full alarm + flashing alert lights only for verified unknown people overnight.'
    }
  ];
}

function defaultEvents() {
  const now = Date.now();
  return [
    {
      id: 'evt_1',
      type: 'detection',
      category: 'vehicle',
      cameraId: 'cam_driveway',
      cameraName: 'Front Driveway',
      identityId: 'id_veh_suv',
      identityName: 'Family SUV',
      label: 'Family SUV',
      confidence: 0.94,
      ruleName: 'My vehicles arriving',
      action: 'quiet_log',
      bbox: { x: 0.23, y: 0.21, w: 0.17, h: 0.18 },
      cropUrl: null,
      message: 'Matched Family SUV · quiet_log',
      timestamp: new Date(now - 6 * 60 * 1000).toISOString()
    },
    {
      id: 'evt_2',
      type: 'detection',
      category: 'pet',
      cameraId: 'cam_backyard',
      cameraName: 'Backyard Patio',
      identityId: 'id_pet_dog',
      identityName: 'Buddy',
      label: 'Buddy',
      confidence: 0.89,
      ruleName: 'Dogs allowed outside',
      action: 'suppress',
      bbox: { x: 0.48, y: 0.44, w: 0.14, h: 0.17 },
      cropUrl: null,
      message: 'Matched Buddy (dog) · suppressed by daytime rule',
      timestamp: new Date(now - 24 * 60 * 1000).toISOString()
    },
    {
      id: 'evt_3',
      type: 'detection',
      category: 'person',
      cameraId: 'cam_porch',
      cameraName: 'Front Porch',
      identityId: null,
      identityName: null,
      label: 'Unknown person',
      confidence: 0.82,
      ruleName: null,
      action: 'notify',
      bbox: { x: 0.56, y: 0.30, w: 0.13, h: 0.34 },
      cropUrl: null,
      message: 'Unrecognized person near stone walkway — click to tag',
      timestamp: new Date(now - 51 * 60 * 1000).toISOString()
    },
    {
      id: 'evt_4',
      type: 'system',
      cameraId: null,
      cameraName: 'System',
      message: 'Initialized in Demo Mode with Identities & Behavior Schedules ready',
      timestamp: new Date(now - 72 * 60 * 1000).toISOString()
    }
  ];
}

function atomicWriteJson(filePath, value) {
  ensureDirs();
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function migrateConfig(parsed) {
  const defaults = defaultConfig();
  if (!Array.isArray(parsed.cameras)) parsed.cameras = [];
  if (!parsed.nvr || typeof parsed.nvr !== 'object') parsed.nvr = defaults.nvr;
  if (!parsed.slideshow || typeof parsed.slideshow !== 'object') parsed.slideshow = defaults.slideshow;
  if (!parsed.notifications || typeof parsed.notifications !== 'object') {
    parsed.notifications = defaults.notifications;
  } else {
    parsed.notifications = { ...defaults.notifications, ...parsed.notifications };
  }
  if ((parsed.version || 1) < 2) {
    parsed.defaultLayout = 'focus';
    parsed.version = 2;
  }
  for (const cam of parsed.cameras) {
    if (!cam.rotation || typeof cam.rotation !== 'object') {
      cam.rotation = defaultRotation(Number(parsed.slideshow.defaultDurationSec) || 12, 1, true);
    } else {
      cam.rotation = {
        enabled: cam.rotation.enabled !== false,
        durationSec: Math.max(3, Math.min(180, Number(cam.rotation.durationSec) || 12)),
        frequency: Math.max(1, Math.min(10, Number(cam.rotation.frequency) || 1))
      };
    }
  }
  return parsed;
}

function loadConfig() {
  ensureDirs();
  if (!fs.existsSync(CONFIG_PATH)) {
    const cfg = defaultConfig();
    atomicWriteJson(CONFIG_PATH, cfg);
    return cfg;
  }
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    const parsed = migrateConfig(JSON.parse(raw));
    return parsed;
  } catch (err) {
    console.error('Failed to read config.json, resetting to defaults:', err.message);
    const cfg = defaultConfig();
    atomicWriteJson(CONFIG_PATH, cfg);
    return cfg;
  }
}

function saveConfig(cfg) {
  atomicWriteJson(CONFIG_PATH, cfg);
  return cfg;
}

function loadIdentities() {
  ensureDirs();
  if (!fs.existsSync(IDENTITIES_PATH)) {
    const ids = defaultIdentities();
    atomicWriteJson(IDENTITIES_PATH, ids);
    return ids;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(IDENTITIES_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveIdentities(list) {
  atomicWriteJson(IDENTITIES_PATH, list);
  return list;
}

function loadSchedules() {
  ensureDirs();
  if (!fs.existsSync(SCHEDULES_PATH)) {
    const list = defaultSchedules();
    atomicWriteJson(SCHEDULES_PATH, list);
    return list;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(SCHEDULES_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveSchedules(list) {
  atomicWriteJson(SCHEDULES_PATH, list);
  return list;
}

function loadEvents() {
  ensureDirs();
  if (!fs.existsSync(EVENTS_PATH)) {
    const events = defaultEvents();
    atomicWriteJson(EVENTS_PATH, events);
    return events;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(EVENTS_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveEvents(events) {
  atomicWriteJson(EVENTS_PATH, events);
  return events;
}

function appendEvent(entry) {
  const events = loadEvents();
  const event = {
    id: entry.id || makeId('evt'),
    type: entry.type || 'system',
    category: entry.category || null,
    cameraId: entry.cameraId || null,
    cameraName: entry.cameraName || 'System',
    identityId: entry.identityId || null,
    identityName: entry.identityName || null,
    label: entry.label || null,
    plate: entry.plate ? String(entry.plate).toUpperCase().slice(0, 16) : '',
    ocrText: entry.ocrText ? String(entry.ocrText).slice(0, 240) : '',
    vehicleColor: entry.vehicleColor ? String(entry.vehicleColor).slice(0, 40) : '',
    vehicleMake: entry.vehicleMake ? String(entry.vehicleMake).slice(0, 40) : '',
    vehicleModel: entry.vehicleModel ? String(entry.vehicleModel).slice(0, 40) : '',
    yearRange: entry.yearRange ? String(entry.yearRange).slice(0, 24) : '',
    expectedFactory: entry.expectedFactory ? String(entry.expectedFactory).slice(0, 240) : '',
    nonStockTraits: Array.isArray(entry.nonStockTraits) ? entry.nonStockTraits.map((s) => String(s).trim().slice(0, 80)).filter(Boolean).slice(0, 12) : [],
    confidence: typeof entry.confidence === 'number' ? entry.confidence : null,
    ruleId: entry.ruleId || null,
    ruleName: entry.ruleName || null,
    action: entry.action || null,
    verification: entry.verification || null,
    bbox: entry.bbox || null,
    cropUrl: entry.cropUrl || null,
    message: String(entry.message || '').slice(0, 280),
    timestamp: entry.timestamp || nowIso()
  };
  events.unshift(event);
  if (events.length > 300) events.length = 300;
  saveEvents(events);
  return event;
}

function clearEvents() {
  saveEvents([]);
  return [];
}

function sanitizeStreamKey(input, fallback = 'cam') {
  const cleaned = String(input || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return cleaned || fallback;
}

function saveDataUrlImage(targetDir, prefix, dataUrl) {
  ensureDirs();
  const match = String(dataUrl || '').match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return null;
  const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
  const buffer = Buffer.from(match[2], 'base64');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const rand = crypto.randomBytes(2).toString('hex');
  const filename = `${sanitizeStreamKey(prefix, 'img')}__${stamp}_${rand}.${ext}`;
  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(path.join(targetDir, filename), buffer);
  return { filename, sizeBytes: buffer.length, ext };
}

function listSnapshots() {
  ensureDirs();
  const files = fs.readdirSync(SNAPSHOTS_DIR)
    .filter((f) => /\.(png|jpe?g|webp)$/i.test(f));

  return files.map((filename) => {
    const full = path.join(SNAPSHOTS_DIR, filename);
    const stat = fs.statSync(full);
    const parts = filename.replace(/\.(png|jpe?g|webp)$/i, '').split('__');
    return {
      filename,
      cameraKey: parts[0] || 'camera',
      label: (parts[0] || 'camera').replace(/_/g, ' '),
      sizeBytes: stat.size,
      createdAt: stat.mtime.toISOString(),
      url: `/api/snapshots/${encodeURIComponent(filename)}`
    };
  }).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

function defaultLightingData() {
  return {
    lights: [
      {
        id: 'lt_porch',
        name: 'Front Porch Light',
        room: 'Exterior',
        type: 'demo', // 'demo' | 'home_assistant' | 'hue' | 'wled' | 'http'
        host: '',
        entityId: 'light.front_porch',
        token: '',
        onUrl: '',
        offUrl: '',
        httpMethod: 'GET'
      },
      {
        id: 'lt_living',
        name: 'Living Room Lamp',
        room: 'Indoor',
        type: 'demo',
        host: '',
        entityId: 'light.living_room',
        token: '',
        onUrl: '',
        offUrl: '',
        httpMethod: 'GET'
      },
      {
        id: 'lt_hallway',
        name: 'Hallway Strip',
        room: 'Indoor',
        type: 'demo',
        host: '',
        entityId: 'light.hallway_strip',
        token: '',
        onUrl: '',
        offUrl: '',
        httpMethod: 'GET'
      }
    ],
    scenes: [
      {
        id: 'lsc_alarm_flash',
        name: 'Red Alarm Flash',
        pattern: 'flash', // 'solid' | 'pulse' | 'flash'
        color: '#ef4444',
        brightness: 100,
        durationSec: 30,
        autoRevert: true,
        lightIds: ['lt_porch', 'lt_living', 'lt_hallway']
      },
      {
        id: 'lsc_amber_alert',
        name: 'Amber Indoor Pulse',
        pattern: 'pulse',
        color: '#f59e0b',
        brightness: 75,
        durationSec: 15,
        autoRevert: true,
        lightIds: ['lt_hallway']
      },
      {
        id: 'lsc_welcome_porch',
        name: 'Porch Welcome (Warm)',
        pattern: 'solid',
        color: '#ffd28a',
        brightness: 90,
        durationSec: 120,
        autoRevert: true,
        lightIds: ['lt_porch']
      }
    ]
  };
}

function loadLighting() {
  ensureDirs();
  if (!fs.existsSync(LIGHTS_PATH)) {
    const data = defaultLightingData();
    atomicWriteJson(LIGHTS_PATH, data);
    return data;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(LIGHTS_PATH, 'utf8'));
    if (!Array.isArray(parsed.lights)) parsed.lights = [];
    if (!Array.isArray(parsed.scenes)) parsed.scenes = [];
    return parsed;
  } catch {
    return defaultLightingData();
  }
}

function saveLighting(data) {
  atomicWriteJson(LIGHTS_PATH, data);
  return data;
}

function defaultAudioProfiles() {
  return [
    {
      id: 'aud_klaxon',
      name: 'Security Klaxon',
      mode: 'tone', // 'tone' | 'voice'
      sound: 'klaxon', // 'klaxon' | 'beep' | 'chime' | 'warning'
      voiceText: '',
      volume: 85,
      repeat: 3,
      speakerTarget: 'browser', // 'browser' | 'home_assistant' | 'http'
      host: '',
      entityId: '',
      ttsEntityId: 'tts.google_en_com',
      mediaUrl: '',
      token: ''
    },
    {
      id: 'aud_unknown_voice',
      name: 'Voice: Unknown Person',
      mode: 'voice',
      sound: 'warning',
      voiceText: 'Security alert. Unrecognized person detected at {camera}.',
      volume: 85,
      repeat: 1,
      speakerTarget: 'browser',
      host: '',
      entityId: '',
      ttsEntityId: 'tts.google_en_com',
      mediaUrl: '',
      token: ''
    },
    {
      id: 'aud_welcome_voice',
      name: 'Voice: Welcome Home',
      mode: 'voice',
      sound: 'chime',
      voiceText: 'Welcome home, {name}.',
      volume: 65,
      repeat: 1,
      speakerTarget: 'browser',
      host: '',
      entityId: '',
      ttsEntityId: 'tts.google_en_com',
      mediaUrl: '',
      token: ''
    },
    {
      id: 'aud_arrival_chime',
      name: 'Soft Arrival Chime',
      mode: 'tone',
      sound: 'chime',
      voiceText: '',
      volume: 60,
      repeat: 1,
      speakerTarget: 'browser',
      host: '',
      entityId: '',
      ttsEntityId: 'tts.google_en_com',
      mediaUrl: '',
      token: ''
    }
  ];
}

function loadAudioProfiles() {
  ensureDirs();
  if (!fs.existsSync(AUDIO_PATH)) {
    const list = defaultAudioProfiles();
    atomicWriteJson(AUDIO_PATH, list);
    return list;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(AUDIO_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : defaultAudioProfiles();
  } catch {
    return defaultAudioProfiles();
  }
}

function saveAudioProfiles(list) {
  atomicWriteJson(AUDIO_PATH, list);
  return list;
}

function defaultButlerData() {
  return {
    config: {
      enabled: false,
      cameraId: 'cam_porch',
      attitude: 'polite', // 'polite' | 'delivery' | 'firm' | 'legal_notice'
      customGreeting: '',
      speakReply: true,
      autoEscalate: true,
      escalateLightSceneId: 'lsc_alarm_flash',
      escalateAudioProfileId: 'aud_klaxon',
      llmEnabled: false,
      llmEndpoint: 'http://127.0.0.1:11434/api/chat',
      llmModel: 'llama3.2',
      llmApiKey: '',
      keyFacts: 'Private residential driveway — no turnaround or unauthorized parking.\nAll visitors please ring or state your name and business at the front porch.\nSample rule: replace this with your actual deed, survey, or court boundary summary.'
    },
    docs: [],
    transcripts: []
  };
}

function loadButler() {
  ensureDirs();
  if (!fs.existsSync(BUTLER_PATH)) {
    const data = defaultButlerData();
    atomicWriteJson(BUTLER_PATH, data);
    return data;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(BUTLER_PATH, 'utf8'));
    const defaults = defaultButlerData();
    return {
      config: { ...defaults.config, ...(parsed.config || {}) },
      docs: Array.isArray(parsed.docs) ? parsed.docs : [],
      transcripts: Array.isArray(parsed.transcripts) ? parsed.transcripts : []
    };
  } catch {
    return defaultButlerData();
  }
}

function saveButler(data) {
  atomicWriteJson(BUTLER_PATH, data);
  return data;
}

function defaultMap() {
  return {
    version: 1,
    sideBySide: true,
    showTrails: true,
    showFovCones: true,
    showLabels: true,
    backgroundFilename: null,
    lotWidthFt: 120,
    lotHeightFt: 90,
    cameras: {
      cam_driveway: {
        x: 0.44,
        y: 0.39,
        headingDeg: -102,
        fovDeg: 74,
        rangePct: 0.25,
        calibration: null
      },
      cam_porch: {
        x: 0.56,
        y: 0.42,
        headingDeg: -62,
        fovDeg: 76,
        rangePct: 0.23,
        calibration: null
      },
      cam_backyard: {
        x: 0.52,
        y: 0.59,
        headingDeg: 92,
        fovDeg: 82,
        rangePct: 0.24,
        calibration: null
      },
      cam_sidegate: {
        x: 0.34,
        y: 0.49,
        headingDeg: 175,
        fovDeg: 66,
        rangePct: 0.22,
        calibration: null
      }
    }
  };
}

function loadMap() {
  ensureDirs();
  if (!fs.existsSync(MAP_PATH)) {
    const data = defaultMap();
    atomicWriteJson(MAP_PATH, data);
    return data;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(MAP_PATH, 'utf8'));
    const defaults = defaultMap();
    return {
      ...defaults,
      ...(parsed || {}),
      cameras: {
        ...defaults.cameras,
        ...((parsed && typeof parsed.cameras === 'object') ? parsed.cameras : {})
      }
    };
  } catch {
    return defaultMap();
  }
}

function saveMap(data) {
  atomicWriteJson(MAP_PATH, data);
  return data;
}

function saveKp2pPassword(password) {
  ensureDirs();
  const pw = String(password || '').replace(/\r?\n$/, '');
  if (!pw) {
    if (fs.existsSync(KP2P_PASS_PATH)) fs.unlinkSync(KP2P_PASS_PATH);
    return false;
  }
  fs.writeFileSync(KP2P_PASS_PATH, pw, { encoding: 'utf8', mode: 0o600 });
  return true;
}

function loadKp2pPassword() {
  try {
    if (!fs.existsSync(KP2P_PASS_PATH)) return '';
    return fs.readFileSync(KP2P_PASS_PATH, 'utf8').replace(/\r?\n$/, '');
  } catch {
    return '';
  }
}

function hasKp2pPassword() {
  return loadKp2pPassword().length > 0;
}

module.exports = {
  DATA_DIR,
  SNAPSHOTS_DIR,
  IDENTITIES_DIR,
  CROPS_DIR,
  CACHE_DIR,
  DOCS_DIR,
  MAP_DIR,
  CONFIG_PATH,
  EVENTS_PATH,
  IDENTITIES_PATH,
  SCHEDULES_PATH,
  LIGHTS_PATH,
  AUDIO_PATH,
  BUTLER_PATH,
  MAP_PATH,
  KP2P_PASS_PATH,
  GO2RTC_YAML_PATH,
  ensureDirs,
  makeId,
  defaultRotation,
  defaultConfig,
  loadConfig,
  saveConfig,
  loadIdentities,
  saveIdentities,
  loadSchedules,
  saveSchedules,
  loadLighting,
  saveLighting,
  loadAudioProfiles,
  saveAudioProfiles,
  loadButler,
  saveButler,
  defaultMap,
  loadMap,
  saveMap,
  saveKp2pPassword,
  loadKp2pPassword,
  hasKp2pPassword,
  loadEvents,
  saveEvents,
  appendEvent,
  clearEvents,
  sanitizeStreamKey,
  saveDataUrlImage,
  listSnapshots
};
