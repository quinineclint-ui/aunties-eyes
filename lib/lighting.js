'use strict';

const http = require('http');
const https = require('https');

function httpRequest(urlString, options = {}, body = null, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlString);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return reject(new Error('URL must use http:// or https://'));
      }
    } catch (err) {
      return reject(err);
    }

    const headers = { ...(options.headers || {}) };
    let payload = null;
    if (body !== null && body !== undefined) {
      payload = typeof body === 'string' ? body : JSON.stringify(body);
      if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request(
      parsed,
      { method: options.method || 'GET', headers, timeout: timeoutMs },
      (res) => {
        res.resume();
        res.on('end', () => {
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Light request timed out')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function hexToRgb(hex) {
  const clean = String(hex || '#ff3b30').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0').slice(0, 6);
  const num = parseInt(full, 16);
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

function rgbToHueSat(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  return {
    hue: Math.round((h / 360) * 65535),
    sat: Math.round(s * 254)
  };
}

/**
 * Sends a single state command to one configured light/hub.
 * Supports: demo | home_assistant | hue | wled | http
 */
async function sendLightCommand(light, action) {
  const type = light.type || 'demo';
  const mode = action.turnOff ? 'off' : 'on';
  const brightnessPct = Math.max(1, Math.min(100, Number(action.brightness) || 100));
  const colorHex = action.color || '#ffffff';
  const pattern = action.pattern || 'solid'; // 'solid' | 'pulse' | 'flash'
  const rgb = hexToRgb(colorHex);

  if (type === 'demo') {
    return { ok: true, lightId: light.id, name: light.name, simulated: true, mode, color: colorHex, brightness: brightnessPct, pattern };
  }

  if (type === 'home_assistant') {
    const base = String(light.host || '').replace(/\/+$/, '');
    const token = light.token || '';
    const entityId = light.entityId || '';
    if (!base || !entityId) throw new Error('Home Assistant URL and entity_id are required');
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    if (mode === 'off') {
      const res = await httpRequest(`${base}/api/services/light/turn_off`, { method: 'POST', headers }, { entity_id: entityId });
      return { ok: res.ok, status: res.status, lightId: light.id, name: light.name };
    }
    const payload = {
      entity_id: entityId,
      brightness_pct: brightnessPct,
      rgb_color: [rgb.r, rgb.g, rgb.b]
    };
    if (pattern === 'flash') payload.flash = 'long';
    else if (pattern === 'pulse') payload.flash = 'short';
    const res = await httpRequest(`${base}/api/services/light/turn_on`, { method: 'POST', headers }, payload);
    return { ok: res.ok, status: res.status, lightId: light.id, name: light.name };
  }

  if (type === 'hue') {
    const base = String(light.host || '').replace(/\/+$/, '');
    const key = light.token || '';
    const target = light.entityId || 'groups/0/action'; // e.g. 'lights/1/state' or 'groups/0/action'
    if (!base || !key) throw new Error('Hue Bridge URL and API key are required');
    const endpoint = `${base}/api/${encodeURIComponent(key)}/${target.replace(/^\/+/, '')}`;
    if (mode === 'off') {
      const res = await httpRequest(endpoint, { method: 'PUT' }, { on: false, alert: 'none' });
      return { ok: res.ok, status: res.status, lightId: light.id, name: light.name };
    }
    const { hue, sat } = rgbToHueSat(rgb.r, rgb.g, rgb.b);
    const payload = {
      on: true,
      bri: Math.round((brightnessPct / 100) * 254),
      hue,
      sat,
      alert: pattern === 'flash' ? 'lselect' : (pattern === 'pulse' ? 'select' : 'none')
    };
    const res = await httpRequest(endpoint, { method: 'PUT' }, payload);
    return { ok: res.ok, status: res.status, lightId: light.id, name: light.name };
  }

  if (type === 'wled') {
    const base = String(light.host || '').replace(/\/+$/, '');
    if (!base) throw new Error('WLED host URL is required');
    const payload = mode === 'off'
      ? { on: false }
      : {
          on: true,
          bri: Math.round((brightnessPct / 100) * 255),
          seg: [{ col: [[rgb.r, rgb.g, rgb.b]], fx: pattern === 'flash' ? 1 : (pattern === 'pulse' ? 2 : 0), sx: 200 }]
        };
    const res = await httpRequest(`${base}/json/state`, { method: 'POST' }, payload);
    return { ok: res.ok, status: res.status, lightId: light.id, name: light.name };
  }

  if (type === 'bond_bridge') {
    const base = String(light.host || '').replace(/\/+$/, '');
    const token = light.token || '';
    const deviceId = light.entityId || '';
    if (!base || !deviceId) throw new Error('Bond Bridge URL and Device ID are required');
    const act = mode === 'off' ? 'TurnOff' : 'TurnOn';
    const headers = token ? { 'BOND-Token': token } : {};
    const res = await httpRequest(`${base}/v2/devices/${encodeURIComponent(deviceId)}/actions/${act}`, { method: 'PUT', headers }, {});
    return { ok: res.ok, status: res.status, lightId: light.id, name: light.name };
  }

  if (type === 'sonoff_rf') {
    const base = String(light.host || '').replace(/\/+$/, '');
    const code = mode === 'off' ? (light.offUrl || light.entityId) : (light.onUrl || light.entityId);
    if (!base || !code) throw new Error('Sonoff/Tasmota RF bridge URL and RF code are required');
    const endpoint = code.startsWith('http')
      ? code
      : `${base}/cm?cmnd=${encodeURIComponent(`RfCode ${code}`)}`;
    const res = await httpRequest(endpoint, { method: 'GET' });
    return { ok: res.ok, status: res.status, lightId: light.id, name: light.name };
  }

  if (type === 'broadlink_rm') {
    // Sends command to a local BroadLink HTTP helper or Home Assistant remote.send_command
    const endpoint = mode === 'off' ? (light.offUrl || light.host) : (light.onUrl || light.host);
    if (!endpoint) throw new Error('BroadLink RM bridge URL (or HA service URL) is required');
    const headers = light.token ? { Authorization: `Bearer ${light.token}` } : {};
    const payload = {
      entity_id: light.entityId || undefined,
      device: light.name,
      command: mode,
      rf_action: mode === 'off' ? 'off' : (pattern === 'flash' ? 'flash' : 'on')
    };
    const res = await httpRequest(endpoint, { method: 'POST', headers }, payload);
    return { ok: res.ok, status: res.status, lightId: light.id, name: light.name };
  }

  // Generic HTTP (Shelly / Tasmota / ESPHome / IR bridge)
  const targetUrl = mode === 'off' ? (light.offUrl || '') : (light.onUrl || light.host || '');
  if (!targetUrl) throw new Error(`No HTTP ${mode.toUpperCase()} URL configured for ${light.name}`);
  const method = (light.httpMethod || 'GET').toUpperCase();
  const res = await httpRequest(targetUrl, { method }, method === 'POST' ? { state: mode, color: colorHex, brightness: brightnessPct, pattern } : null);
  return { ok: res.ok, status: res.status, lightId: light.id, name: light.name };
}

module.exports = {
  sendLightCommand
};
