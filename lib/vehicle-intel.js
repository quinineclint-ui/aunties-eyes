'use strict';

const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const { DATA_DIR, ensureDirs } = require('./store');

const VISION_KEY_PATH = path.join(DATA_DIR, 'vision.key');

const FLEET_RULES = [
  {
    group: 'emergency',
    badge: 'Emergency Vehicle',
    keywords: ['POLICE', 'SHERIFF', 'TROOPER', 'STATE POLICE', 'HIGHWAY PATROL', 'FIRE', 'FIRE DEPT', 'AMBULANCE', 'EMS', 'PARAMEDIC', 'RESCUE', '911'],
    recommendation: 'Keep All-4 Live ON for record. Silence klaxons & strobe lights; keep Auntie/Butler polite and calm. Verify marked unit & badge before opening door.',
    suggestedActions: ['silence_klaxon', 'hold_all_live', 'butler_polite']
  },
  {
    group: 'delivery',
    badge: 'Delivery / Courier',
    keywords: ['FEDEX', 'UPS', 'USPS', 'UNITED STATES POSTAL', 'AMAZON', 'PRIME', 'DHL', 'ONTRAC', 'LASERSHIP', 'DOOR DASH', 'DOORDASH', 'INSTACART'],
    recommendation: 'Daytime: gentle chime + log arrival (suppress loud klaxon). Night or lingering >2 min: keep alert active. Reminder: logos can be faked — verify driver.',
    suggestedActions: ['quiet_log', 'butler_delivery', 'keep_alarm']
  },
  {
    group: 'service',
    badge: 'Utility / Service',
    keywords: ['ELECTRIC', 'POWER', 'GAS', 'WATER', 'SEWER', 'CABLE', 'SPECTRUM', 'COMCAST', 'XFINITY', 'AT&T', 'VERIZON', 'TOW', 'TOWING', 'COUNTY', 'CITY', 'DOT', 'PUBLIC WORKS', 'PLUMBING', 'HVAC'],
    recommendation: 'Check Deliveries & Guests log for a scheduled appointment. Verify ID before opening gates.',
    suggestedActions: ['keep_alarm', 'butler_polite']
  }
];

function classifyVehicleText(rawText = '', customKeywords = []) {
  const clean = String(rawText || '').toUpperCase().replace(/[^A-Z0-9\s&]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return null;

  for (const rule of FLEET_RULES) {
    for (const kw of rule.keywords) {
      if (clean.includes(kw)) {
        return {
          group: rule.group,
          badge: rule.badge,
          matchedKeyword: kw,
          ocrText: clean.slice(0, 120),
          recommendation: rule.recommendation,
          suggestedActions: rule.suggestedActions,
          warning: 'Advisory only — logos can be imitated. Always visually verify.'
        };
      }
    }
  }

  for (const rawKw of (Array.isArray(customKeywords) ? customKeywords : [])) {
    const kw = String(rawKw || '').toUpperCase().trim();
    if (kw && clean.includes(kw)) {
      return {
        group: 'custom',
        badge: `Custom: ${kw}`,
        matchedKeyword: kw,
        ocrText: clean.slice(0, 120),
        recommendation: `Matched your custom vehicle keyword "${kw}". Review Info Packet and verify driver.`,
        suggestedActions: ['quiet_log', 'keep_alarm'],
        warning: 'Advisory only — always visually verify.'
      };
    }
  }

  return {
    group: 'text',
    badge: 'Text Read',
    matchedKeyword: null,
    ocrText: clean.slice(0, 120),
    recommendation: 'Unclassified vehicle lettering detected. Review live feed and save to Identities if familiar.',
    suggestedActions: ['keep_alarm'],
    warning: ''
  };
}

/**
 * Estimates approximate ground speed in MPH from consecutive calibrated map points.
 * Returns null if the camera is uncalibrated or elapsed time is too short.
 */
function estimateSpeedMph(trail, lotWidthFt = 120, lotHeightFt = 90, calibrated = false) {
  if (!calibrated || !Array.isArray(trail) || trail.length < 2) return null;
  const a = trail[trail.length - 2];
  const b = trail[trail.length - 1];
  const dtSec = (Number(b.t) - Number(a.t)) / 1000;
  if (!Number.isFinite(dtSec) || dtSec < 0.35 || dtSec > 15) return null;
  const dxFt = (Number(b.x) - Number(a.x)) * Number(lotWidthFt || 120);
  const dyFt = (Number(b.y) - Number(a.y)) * Number(lotHeightFt || 90);
  const distFt = Math.hypot(dxFt, dyFt);
  const mph = (distFt / dtSec) * 0.681818; // ft/s -> mph
  if (!Number.isFinite(mph) || mph < 1.2 || mph > 110) return null;
  return Math.round(mph);
}

function saveVisionApiKey(key) {
  ensureDirs();
  const clean = String(key || '').trim();
  if (!clean) {
    if (fs.existsSync(VISION_KEY_PATH)) fs.unlinkSync(VISION_KEY_PATH);
    return false;
  }
  fs.writeFileSync(VISION_KEY_PATH, clean, { encoding: 'utf8', mode: 0o600 });
  return true;
}

function loadVisionApiKey() {
  try {
    if (!fs.existsSync(VISION_KEY_PATH)) return '';
    return fs.readFileSync(VISION_KEY_PATH, 'utf8').trim();
  } catch {
    return '';
  }
}

function hasVisionApiKey() {
  return loadVisionApiKey().length > 0;
}

function postJson(urlStr, headers, body, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(urlStr); } catch (err) { return reject(err); }
    const data = JSON.stringify(body);
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request(parsed, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data),
        ...headers
      },
      timeout: timeoutMs
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        try {
          resolve({ status: res.statusCode, json: JSON.parse(text), text });
        } catch {
          resolve({ status: res.statusCode, json: null, text });
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Vision API request timed out')));
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

const VEHICLE_INSPECT_PROMPT = [
  'Inspect this security camera image of a vehicle and respond ONLY with a JSON object (no markdown fences):',
  '{',
  '  "quality": "clear|low_detail|night_ir",',
  '  "color": "color name or IR / unknown",',
  '  "make": "estimated make or unknown",',
  '  "model": "estimated model or unknown",',
  '  "yearRange": "e.g. 2018-2021 or unknown",',
  '  "ocrText": "any readable text like POLICE, SHERIFF, FEDEX, UPS, or empty string",',
  '  "plate": "readable license plate or empty string",',
  '  "expectedFactory": "brief typical factory baseline (matching rims, symmetric lights, stock paint/bumpers)",',
  '  "nonStockTraits": ["list only clearly visible differences like compact spare/donut tire, missing hubcap, taillight out, dented bumper, primer panel, roof rack, bumper sticker, cracked glass — empty if unclear"]',
  '}',
  'Be strictly honest: if blurry, distant, or dark IR, set quality to "low_detail" or "night_ir" and do NOT guess defects.'
].join('\n');

function parseVisionJson(rawText) {
  const s = String(rawText || '').trim();
  const match = s.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try { return JSON.parse(match[0]); } catch { return null; }
}

/**
 * Supports all three modes:
 * - A: Local Vision LLM (Ollama /api/generate or LM Studio OpenAI-compatible)
 * - B: Opt-in Cloud Vision API (OpenAI-compatible endpoint with key in data/vision.key)
 * - C: Both wired (tries local first if enabled, then cloud if opted in, else manual)
 */
async function inspectVehicleImage({ dataUrl, visionConfig = {} }) {
  const match = String(dataUrl || '').match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return { ok: false, error: 'Provide a valid vehicle image crop (dataUrl).' };
  const base64 = match[2];
  const provider = visionConfig.provider || 'both'; // 'local' | 'cloud' | 'both' | 'manual'

  // Try A: Local Vision LLM (Ollama default: http://127.0.0.1:11434)
  if ((provider === 'local' || provider === 'both') && visionConfig.localEnabled !== false && visionConfig.localEndpoint) {
    const endpoint = String(visionConfig.localEndpoint).replace(/\/+$/, '');
    const model = String(visionConfig.localModel || 'qwen2.5-vl');
    try {
      const resp = await postJson(`${endpoint}/api/generate`, {}, {
        model,
        prompt: VEHICLE_INSPECT_PROMPT,
        images: [base64],
        stream: false
      }, 20000);
      const parsed = parseVisionJson(resp.json?.response);
      if (resp.status === 200 && parsed) {
        return {
          ok: true,
          source: `local:${model}`,
          inspection: {
            ...parsed,
            fleet: classifyVehicleText(parsed.ocrText, visionConfig.customKeywords),
            note: 'AI-observed estimate — please verify visually.'
          }
        };
      }
    } catch (err) {
      if (provider === 'local') {
        return { ok: false, error: `Local Vision LLM unreachable (${err.message}). Start Ollama/LM Studio or switch to Both/Manual.` };
      }
    }
  }

  // Try B: Opt-in Cloud Vision API (only if user opted in & saved key in data/vision.key)
  const apiKey = loadVisionApiKey();
  if ((provider === 'cloud' || provider === 'both') && visionConfig.cloudEnabled && apiKey && visionConfig.cloudEndpoint) {
    const endpoint = String(visionConfig.cloudEndpoint).trim();
    const model = String(visionConfig.cloudModel || 'gpt-4o-mini');
    try {
      const resp = await postJson(endpoint, { Authorization: `Bearer ${apiKey}` }, {
        model,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: VEHICLE_INSPECT_PROMPT },
              { type: 'image_url', image_url: { url: dataUrl } }
            ]
          }
        ],
        max_tokens: 450
      }, 20000);
      const content = resp.json?.choices?.[0]?.message?.content;
      const parsed = parseVisionJson(content);
      if (resp.status >= 200 && resp.status < 300 && parsed) {
        return {
          ok: true,
          source: `cloud:${model}`,
          inspection: {
            ...parsed,
            fleet: classifyVehicleText(parsed.ocrText, visionConfig.customKeywords),
            note: 'AI-observed estimate — please verify visually.'
          }
        };
      }
      return { ok: false, error: `Cloud Vision API returned HTTP ${resp.status}.` };
    } catch (err) {
      return { ok: false, error: `Cloud Vision API failed: ${err.message}` };
    }
  }

  return {
    ok: false,
    manualOnly: true,
    error: 'No Vision LLM connected yet — use manual Make/Model/Year/Color/Traits fields below, or configure Local Ollama / Cloud Vision API in Setup.'
  };
}

module.exports = {
  FLEET_RULES,
  classifyVehicleText,
  estimateSpeedMph,
  saveVisionApiKey,
  loadVisionApiKey,
  hasVisionApiKey,
  inspectVehicleImage
};
