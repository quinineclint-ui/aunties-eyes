'use strict';

const http = require('http');
const https = require('https');

function parseMinutes(hhmm) {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

/**
 * Checks whether `now` (Date) falls inside the rule's day & time window.
 * Properly handles overnight ranges (e.g. 22:00 -> 06:00).
 */
function isScheduleActiveAt(rule, now = new Date()) {
  if (!rule || rule.enabled === false) return false;
  const start = parseMinutes(rule.startTime);
  const end = parseMinutes(rule.endTime);
  if (start === null || end === null) return false;

  const days = Array.isArray(rule.days) && rule.days.length > 0 ? rule.days.map(Number) : [0, 1, 2, 3, 4, 5, 6];
  const day = now.getDay();
  const prevDay = (day + 6) % 7;
  const mins = now.getHours() * 60 + now.getMinutes();

  if (start === end) {
    return days.includes(day); // 24-hour rule
  }
  if (start < end) {
    return days.includes(day) && mins >= start && mins < end;
  }
  // Overnight window (e.g. 22:00 -> 06:00)
  if (mins >= start) return days.includes(day);
  if (mins < end) return days.includes(prevDay);
  return false;
}

function matchesTarget(ruleTarget, detection, identity) {
  const target = String(ruleTarget || 'any').trim();
  if (!target || target === 'any') return true;

  const category = detection.category || identity?.category || '';
  const role = identity?.role || '';
  const isKnown = Boolean(identity);

  if (target === `category:${category}`) return true;
  if (target === `role:${role}` && role) return true;
  if (target === `identity:${identity?.id}` && identity?.id) return true;
  if (target === 'unknown' && !isKnown) return true;
  if (target === 'unknown_person' && !isKnown && category === 'person') return true;
  if (target === 'unknown_pet' && !isKnown && category === 'pet') return true;
  if (target === 'unknown_vehicle' && !isKnown && category === 'vehicle') return true;
  if (target === 'known' && isKnown) return true;
  return false;
}

/**
 * Evaluates all enabled Behavior Schedules for a detection event.
 * Highest-priority matching active rule wins.
 */
function evaluateSchedules(schedules, detection, identity, now = new Date()) {
  const matches = [];
  for (const rule of schedules || []) {
    if (!isScheduleActiveAt(rule, now)) continue;
    const camScope = Array.isArray(rule.cameraIds) ? rule.cameraIds.filter(Boolean) : [];
    if (camScope.length > 0 && detection.cameraId && !camScope.includes(detection.cameraId)) {
      continue;
    }
    if (!matchesTarget(rule.target, detection, identity)) continue;
    matches.push(rule);
  }

  matches.sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0));
  const winner = matches[0] || null;

  if (!winner) {
    // Sensible default when no schedule matches:
    // trusted identities log quietly, unknown detections notify.
    if (identity && identity.alertTier === 'trusted') {
      return {
        matched: false,
        ruleId: null,
        ruleName: 'Default (trusted)',
        action: 'quiet_log',
        sound: false,
        snapshot: false,
        webhook: false,
        lightSceneId: null,
        audioProfileId: null,
        butlerEnabled: false
      };
    }
    return {
      matched: false,
      ruleId: null,
      ruleName: 'Default (unmatched)',
      action: identity && identity.alertTier === 'known' ? 'quiet_log' : 'notify',
      sound: false,
      snapshot: false,
      webhook: false,
      lightSceneId: null,
      audioProfileId: null,
      butlerEnabled: false
    };
  }

  return {
    matched: true,
    ruleId: winner.id,
    ruleName: winner.name,
    action: winner.action || 'notify',
    sound: Boolean(winner.sound),
    snapshot: Boolean(winner.snapshot),
    webhook: Boolean(winner.webhook),
    lightSceneId: winner.lightSceneId || null,
    audioProfileId: winner.audioProfileId || null,
    butlerEnabled: Boolean(winner.butlerEnabled),
    allMatchedIds: matches.map((r) => r.id)
  };
}

function sendWebhook(urlString, format, payload, timeoutMs = 4500) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlString);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return reject(new Error('Webhook URL must use http:// or https://'));
      }
    } catch (err) {
      return reject(err);
    }

    let body;
    const headers = {};
    if (format === 'ntfy') {
      headers['Content-Type'] = 'text/plain; charset=utf-8';
      headers['Title'] = payload.title || "Auntie's Eyes Alert";
      headers['Priority'] = payload.action === 'full_alarm' ? 'urgent' : 'default';
      headers['Tags'] = payload.action === 'full_alarm' ? 'rotating_light,camera' : 'camera';
      body = payload.message || 'Security event detected';
    } else {
      body = JSON.stringify(payload);
      headers['Content-Type'] = 'application/json';
    }
    headers['Content-Length'] = Buffer.byteLength(body);

    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request(
      parsed,
      { method: 'POST', headers, timeout: timeoutMs },
      (res) => {
        res.resume();
        res.on('end', () => {
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Webhook timed out')));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

module.exports = {
  isScheduleActiveAt,
  evaluateSchedules,
  sendWebhook
};
