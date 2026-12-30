'use strict';

const http = require('http');
const https = require('https');

function renderTemplate(template, vars = {}) {
  return String(template || '')
    .replace(/\{name\}/gi, vars.name || 'Visitor')
    .replace(/\{camera\}/gi, vars.camera || 'camera')
    .replace(/\{rule\}/gi, vars.rule || 'security rule');
}

function postJson(urlString, headers = {}, payload = {}, timeoutMs = 4500) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlString);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return reject(new Error('Audio endpoint URL must use http:// or https://'));
      }
    } catch (err) {
      return reject(err);
    }
    const body = JSON.stringify(payload);
    const reqHeaders = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      ...headers
    };
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request(parsed, { method: 'POST', headers: reqHeaders, timeout: timeoutMs }, (res) => {
      res.resume();
      res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode }));
    });
    req.on('timeout', () => req.destroy(new Error('Speaker request timed out')));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

/**
 * Triggers a network speaker if configured (Home Assistant TTS/media_player or generic HTTP).
 * Browser speaker playback (Web Audio klaxon / speechSynthesis TTS) is sent via SSE.
 */
async function triggerNetworkSpeaker(profile, renderedText) {
  const target = profile.speakerTarget || 'browser';
  if (target === 'browser') {
    return { ok: true, target: 'browser', mode: profile.mode, text: renderedText };
  }

  if (target === 'home_assistant') {
    const base = String(profile.host || '').replace(/\/+$/, '');
    const entityId = profile.entityId || '';
    const token = profile.token || '';
    if (!base || !entityId) {
      return { ok: false, error: 'Home Assistant URL and media_player entity_id required' };
    }
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    if (profile.mode === 'voice' && renderedText) {
      return postJson(
        `${base}/api/services/tts/speak`,
        headers,
        { entity_id: profile.ttsEntityId || 'tts.google_en_com', media_player_entity_id: entityId, message: renderedText }
      );
    }
    if (profile.mediaUrl) {
      return postJson(
        `${base}/api/services/media_player/play_media`,
        headers,
        { entity_id: entityId, media_content_id: profile.mediaUrl, media_content_type: 'music' }
      );
    }
    return { ok: true, target: 'home_assistant', note: 'Dispatched browser fallback (no media URL set)' };
  }

  if (target === 'http') {
    if (!profile.host) return { ok: false, error: 'Speaker HTTP URL is required' };
    return postJson(profile.host, {}, {
      profile: profile.name,
      mode: profile.mode,
      sound: profile.sound,
      text: renderedText,
      volume: profile.volume,
      repeat: profile.repeat
    });
  }

  return { ok: true, target: 'browser' };
}

module.exports = {
  renderTemplate,
  triggerNetworkSpeaker
};
