'use strict';

/**
 * Natural-language parser for the unified Auntie Voice + Text Command Bar.
 * Recognizes deliveries/guests, searches, camera focus, lights, sirens, modes, and alerts.
 */
function parseTimeToken(raw) {
  if (!raw) return null;
  const m = String(raw).trim().toLowerCase().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!m) return null;
  let hh = Number(m[1]);
  const mm = Number(m[2] || 0);
  const ap = m[3];
  if (ap === 'pm' && hh < 12) hh += 12;
  if (ap === 'am' && hh === 12) hh = 0;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function parseVisitCommand(text) {
  const clean = String(text || '').trim();
  const isDelivery = /\b(delivery|deliver|fedex|ups|usps|amazon|prime|dhl|package)\b/i.test(clean);
  const isGuest = /\b(guest|visitor|arriving|arrival|coming over|staying|leaving|departure)\b/i.test(clean);
  const isService = /\b(service|plumber|electrician|contractor|utility|repair|lawn)\b/i.test(clean);
  if (!isDelivery && !isGuest && !isService) return null;

  const timeRange = clean.match(/\b(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*(?:to|until|-|–|leaving\s+(?:at\s+)?)\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\b/i);
  let arrivalTime = null;
  let departureTime = null;
  let matchedTimeText = '';

  if (timeRange) {
    arrivalTime = parseTimeToken(timeRange[1]);
    departureTime = parseTimeToken(timeRange[2]);
    matchedTimeText = timeRange[0];
  } else {
    const singleTime = clean.match(/\bat\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\b/i);
    if (!singleTime) return null;
    arrivalTime = parseTimeToken(singleTime[1]);
    if (!arrivalTime) return null;
    const [ah, am] = arrivalTime.split(':').map(Number);
    const dh = Math.min(23, ah + 1);
    departureTime = `${String(dh).padStart(2, '0')}:${String(am).padStart(2, '0')}`;
    matchedTimeText = singleTime[0];
  }
  if (!arrivalTime || !departureTime) return null;

  const today = new Date();
  let dateStr = today.toISOString().slice(0, 10);
  if (/\btomorrow\b/i.test(clean)) {
    const t = new Date(today.getTime() + 86400000);
    dateStr = t.toISOString().slice(0, 10);
  }

  let type = isDelivery ? 'delivery' : isService ? 'service' : 'guest';
  let label = clean
    .replace(/^auntie[,:\s]*/i, '')
    .replace(/\b(add|log|schedule|expect|expecting)\b/gi, '')
    .replace(/\b(today|tomorrow|from|arriving|leaving|at)\b/gi, '')
    .replace(matchedTimeText, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!label) label = type === 'delivery' ? 'Expected Delivery' : type === 'service' ? 'Service Visit' : 'Guest';

  return {
    type,
    name: label.slice(0, 60),
    date: dateStr,
    arrivalTime,
    departureTime,
    notifyMode: type === 'delivery' ? 'quiet' : 'notify',
    notes: `Added via Auntie command: "${clean.slice(0, 120)}"`
  };
}

function parseCommand(rawText, cameras = []) {
  const original = String(rawText || '').trim();
  const text = original.replace(/^auntie[,:\s]*/i, '').trim();
  const lower = text.toLowerCase();
  if (!text) return { kind: 'empty', risk: 'low', reply: "Go ahead, Nephew — tell me what you need!" };

  // 1. Search events / tagged objects / OCR / non-stock traits
  const searchMatch = text.match(/^(?:search|find|show me|look for|where(?:'s| is))\s+(.+)$/i);
  if (searchMatch) {
    return { kind: 'search', risk: 'low', query: searchMatch[1].trim(), reply: `Searching activity for "${searchMatch[1].trim()}"…` };
  }

  // 2. Delivery / Guest arrival-departure scheduling
  const visit = parseVisitCommand(text);
  if (visit) {
    return {
      kind: 'add_visit',
      risk: 'low',
      visit,
      reply: `Logged ${visit.type}: ${visit.name} (${visit.date} ${visit.arrivalTime}–${visit.departureTime}).`
    };
  }

  // 3. Emergency / Eco modes
  if (/\b(emergency|all live|all four|wake all)\b/i.test(lower)) {
    return { kind: 'emergency', risk: 'low', active: true, reply: 'Waking all 4 cameras live alongside the Property Map!' };
  }
  if (/\b(return to eco|exit emergency|solar eco|solar saver|stand down)\b/i.test(lower)) {
    return { kind: 'emergency', risk: 'high', active: false, reply: 'Returning to Solar Eco mode.' };
  }

  // 4. Alarms / Silence (high risk — blocked from outdoor camera mic without Owner PIN)
  if (/\b(silence|stop alarm|stop alarms|stop klaxon|disarm|all clear)\b/i.test(lower)) {
    return { kind: 'stop_alarms', risk: 'high', reply: 'Silencing speaker alarms and restoring lights.' };
  }

  // 5. Camera spotlight & House lights
  if (/\b(house lights?|indoor lights?)\s+(on|off)\b/i.test(lower)) {
    const on = /\bon\b/i.test(lower);
    return { kind: 'house_lights', risk: on ? 'low' : 'high', on, reply: on ? 'Turning indoor alert lights ON.' : 'Restoring indoor lights.' };
  }
  if (/\b(lights?|spotlight|floodlight)\s+(on|off)\b/i.test(lower)) {
    const on = /\bon\b/i.test(lower);
    const cam = findMatchingCamera(lower, cameras);
    return { kind: 'camera_spotlight', risk: on ? 'low' : 'high', on, cameraId: cam?.id || null, reply: on ? `Turning camera spotlight ON${cam ? ` (${cam.name})` : ''}…` : `Turning camera spotlight OFF${cam ? ` (${cam.name})` : ''}…` };
  }
  if (/\bsiren\s+(on|off)\b/i.test(lower)) {
    const on = /\bon\b/i.test(lower);
    const cam = findMatchingCamera(lower, cameras);
    return { kind: 'camera_siren', risk: on ? 'low' : 'high', on, cameraId: cam?.id || null, reply: on ? 'Activating camera siren…' : 'Stopping camera siren…' };
  }

  // 6. Toggles: Live AI, SLS Mode, Talkbox, Weather refresh
  if (/\b(live ai|object tracking)\b/i.test(lower)) {
    return { kind: 'toggle_live_ai', risk: 'low', on: !/\boff|stop|pause\b/i.test(lower), reply: 'Toggling Live AI tracking.' };
  }
  if (/\b(sls|gait|ghost mode|skeleton)\b/i.test(lower)) {
    return { kind: 'toggle_sls', risk: 'low', on: !/\boff|stop|exit\b/i.test(lower), reply: 'Toggling SLS 2D Visual Mode.' };
  }
  const wfMatch = lower.match(/\b(?:weather|filter)\s+(auto|sun|shade|night|rain|snow|fog|off)\b/);
  if (wfMatch) {
    return { kind: 'weather_filter', risk: 'low', filter: wfMatch[1], reply: `Switched Property Map filter to ${wfMatch[1]}.` };
  }
  if (/\b(weather|sun|shade|forecast|refresh map)\b/i.test(lower)) {
    return { kind: 'refresh_map', risk: 'low', reply: 'Refreshing Property Map, live weather & sun angle.' };
  }

  // 7. Focus specific camera
  if (/\b(focus|view|open|switch to|check)\b/i.test(lower)) {
    const cam = findMatchingCamera(lower, cameras);
    if (cam) {
      return { kind: 'focus_camera', risk: 'low', cameraId: cam.id, reply: `Switching to ${cam.name}.` };
    }
  }

  // 8. Status check fallback
  if (/\b(status|report|how are|what's happening|anything out)\b/i.test(lower)) {
    return { kind: 'status', risk: 'low', reply: 'Checking system status now, Nephew.' };
  }

  return { kind: 'search', risk: 'low', query: text, reply: `Searching activity for "${text}"…` };
}

function findMatchingCamera(lowerText, cameras) {
  for (const cam of (cameras || [])) {
    const n = String(cam.name || '').toLowerCase();
    const ch = `ch${Number(cam.channel) + 1}`;
    const chSpaced = `channel ${Number(cam.channel) + 1}`;
    if ((n && lowerText.includes(n)) || lowerText.includes(ch) || lowerText.includes(chSpaced)) {
      return cam;
    }
  }
  return null;
}

module.exports = { parseCommand, parseVisitCommand };
