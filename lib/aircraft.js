'use strict';

const https = require('https');

let cachedAircraft = { key: '', fetchedAt: 0, payload: null };
const AIRCRAFT_CACHE_MS = 25 * 1000;

function fetchJsonHttps(url, timeoutMs = 5500) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: timeoutMs, headers: { 'User-Agent': "Auntie's Eyes/7.0 (local-property-viewer)" } }, (res) => {
      if (res.statusCode && res.statusCode >= 400) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch (err) { reject(err); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

function projectToLocalNorm(homeLat, homeLon, targetLat, targetLon, radiusNm = 10) {
  const rad = Math.PI / 180;
  const dLatNm = (targetLat - homeLat) * 60;
  const dLonNm = (targetLon - homeLon) * 60 * Math.cos(homeLat * rad);
  const distNm = Math.hypot(dLonNm, dLatNm);
  const bearingDeg = (((Math.atan2(dLonNm, dLatNm) * 180) / Math.PI) + 360) % 360;
  // Map center (0.5, 0.5) represents home; edge (radiusNm) reaches ~0.46 from center
  const scale = 0.46 / Math.max(1, radiusNm);
  return {
    distNm: Number(distNm.toFixed(1)),
    bearingDeg: Math.round(bearingDeg),
    x: Number(Math.max(0.03, Math.min(0.97, 0.5 + dLonNm * scale)).toFixed(4)),
    y: Number(Math.max(0.03, Math.min(0.97, 0.5 - dLatNm * scale)).toFixed(4))
  };
}

/**
 * Fetches REAL nearby ADS-B aircraft (never fakes planes!).
 * Tries adsb.lol free public endpoint first, falls back to OpenSky Network.
 */
async function getNearbyAircraft(lat, lon, radiusNm = 12, force = false) {
  const hasCoords = Number.isFinite(Number(lat)) && Number.isFinite(Number(lon))
    && Math.abs(Number(lat)) <= 90 && Math.abs(Number(lon)) <= 180;
  if (!hasCoords) {
    return {
      ok: true,
      status: 'no_location',
      source: 'none',
      radiusNm,
      aircraft: [],
      note: 'Set rough Lat/Lon on the Property Map to enable live ADS-B aircraft.'
    };
  }

  const rLat = Number(Number(lat).toFixed(2));
  const rLon = Number(Number(lon).toFixed(2));
  const radNm = Math.max(3, Math.min(50, Number(radiusNm) || 12));
  const key = `${rLat},${rLon},${radNm}`;
  if (!force && cachedAircraft.key === key && Date.now() - cachedAircraft.fetchedAt < AIRCRAFT_CACHE_MS && cachedAircraft.payload) {
    return { ...cachedAircraft.payload, cached: true };
  }

  // Primary: adsb.lol (fast, free, no API key, real transponder data)
  try {
    const url = `https://api.adsb.lol/v2/lat/${encodeURIComponent(rLat)}/lon/${encodeURIComponent(rLon)}/dist/${encodeURIComponent(radNm)}`;
    const raw = await fetchJsonHttps(url, 5500);
    const list = Array.isArray(raw?.ac) ? raw.ac : [];
    const aircraft = list
      .filter((a) => Number.isFinite(Number(a.lat)) && Number.isFinite(Number(a.lon)))
      .slice(0, 18)
      .map((a) => {
        const proj = projectToLocalNorm(rLat, rLon, Number(a.lat), Number(a.lon), radNm);
        const altFt = typeof a.alt_baro === 'number' ? Math.round(a.alt_baro) : (typeof a.alt_geom === 'number' ? Math.round(a.alt_geom) : null);
        return {
          icao: String(a.hex || '').toUpperCase(),
          callsign: String(a.flight || a.r || a.hex || 'AIRCRAFT').trim(),
          type: String(a.t || '').trim(),
          altFt,
          speedKts: Number.isFinite(Number(a.gs)) ? Math.round(Number(a.gs)) : null,
          headingDeg: Number.isFinite(Number(a.track)) ? Math.round(Number(a.track)) : 0,
          ...proj
        };
      });
    const payload = {
      ok: true,
      status: 'ok',
      source: 'adsb.lol',
      radiusNm: radNm,
      count: aircraft.length,
      aircraft,
      fetchedAt: new Date().toISOString()
    };
    cachedAircraft = { key, fetchedAt: Date.now(), payload };
    return payload;
  } catch { /* try OpenSky fallback */ }

  // Fallback: OpenSky Network public states API
  try {
    const dLat = radNm / 60;
    const dLon = radNm / (60 * Math.max(0.2, Math.cos((rLat * Math.PI) / 180)));
    const url = `https://opensky-network.org/api/states/all?lamin=${(rLat - dLat).toFixed(3)}&lomin=${(rLon - dLon).toFixed(3)}&lamax=${(rLat + dLat).toFixed(3)}&lomax=${(rLon + dLon).toFixed(3)}`;
    const raw = await fetchJsonHttps(url, 6000);
    const states = Array.isArray(raw?.states) ? raw.states : [];
    const aircraft = states
      .filter((s) => Number.isFinite(Number(s[6])) && Number.isFinite(Number(s[5])))
      .slice(0, 18)
      .map((s) => {
        const proj = projectToLocalNorm(rLat, rLon, Number(s[6]), Number(s[5]), radNm);
        return {
          icao: String(s[0] || '').toUpperCase(),
          callsign: String(s[1] || s[0] || 'AIRCRAFT').trim(),
          type: '',
          altFt: Number.isFinite(Number(s[7])) ? Math.round(Number(s[7]) * 3.28084) : null,
          speedKts: Number.isFinite(Number(s[9])) ? Math.round(Number(s[9]) * 1.94384) : null,
          headingDeg: Number.isFinite(Number(s[10])) ? Math.round(Number(s[10])) : 0,
          ...proj
        };
      });
    const payload = {
      ok: true,
      status: 'ok',
      source: 'opensky',
      radiusNm: radNm,
      count: aircraft.length,
      aircraft,
      fetchedAt: new Date().toISOString()
    };
    cachedAircraft = { key, fetchedAt: Date.now(), payload };
    return payload;
  } catch (err) {
    return {
      ok: true,
      status: 'offline',
      source: 'none',
      radiusNm: radNm,
      count: 0,
      aircraft: [],
      error: `Live ADS-B unreachable (${err.message})`
    };
  }
}

module.exports = {
  getNearbyAircraft,
  projectToLocalNorm
};
