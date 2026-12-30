'use strict';

const https = require('https');

let cachedWeather = { key: '', fetchedAt: 0, data: null };
const WEATHER_CACHE_MS = 10 * 60 * 1000;

const WMO_MAP = {
  0: { label: 'Clear Sky', icon: 'sun', kind: 'clear' },
  1: { label: 'Mainly Clear', icon: 'sun', kind: 'clear' },
  2: { label: 'Partly Cloudy', icon: 'cloud', kind: 'cloudy' },
  3: { label: 'Overcast', icon: 'cloud', kind: 'overcast' },
  45: { label: 'Foggy', icon: 'fog', kind: 'fog' },
  48: { label: 'Freezing Fog', icon: 'fog', kind: 'fog' },
  51: { label: 'Light Drizzle', icon: 'rain', kind: 'rain' },
  53: { label: 'Drizzle', icon: 'rain', kind: 'rain' },
  55: { label: 'Heavy Drizzle', icon: 'rain', kind: 'rain' },
  61: { label: 'Light Rain', icon: 'rain', kind: 'rain' },
  63: { label: 'Rain', icon: 'rain', kind: 'rain' },
  65: { label: 'Heavy Rain', icon: 'rain', kind: 'rain' },
  71: { label: 'Light Snow', icon: 'snow', kind: 'snow' },
  73: { label: 'Snow', icon: 'snow', kind: 'snow' },
  75: { label: 'Heavy Snow', icon: 'snow', kind: 'snow' },
  77: { label: 'Snow Grains', icon: 'snow', kind: 'snow' },
  80: { label: 'Rain Showers', icon: 'rain', kind: 'rain' },
  81: { label: 'Heavy Showers', icon: 'rain', kind: 'rain' },
  82: { label: 'Violent Showers', icon: 'storm', kind: 'storm' },
  85: { label: 'Snow Showers', icon: 'snow', kind: 'snow' },
  86: { label: 'Heavy Snow Showers', icon: 'snow', kind: 'snow' },
  95: { label: 'Thunderstorm', icon: 'storm', kind: 'storm' },
  96: { label: 'Storm + Hail', icon: 'storm', kind: 'storm' },
  99: { label: 'Severe Storm', icon: 'storm', kind: 'storm' }
};

/**
 * Pure-JS offline solar azimuth & elevation estimate (accurate within ~1-2 deg).
 * Returns day / golden / dusk / night phase and approximate shadow direction.
 */
function computeSolarPosition(date = new Date(), lat = 37.5, lon = -84.0) {
  const rad = Math.PI / 180;
  const deg = 180 / Math.PI;
  const start = new Date(Date.UTC(date.getUTCFullYear(), 0, 0));
  const doy = Math.floor((date - start) / 86400000);
  const utcHours = date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600;
  const gamma = (2 * Math.PI / 365) * (doy - 1 + (utcHours - 12) / 24);
  const eqtime = 229.18 * (0.000075 + 0.001868 * Math.cos(gamma) - 0.032077 * Math.sin(gamma) - 0.014615 * Math.cos(2 * gamma) - 0.040849 * Math.sin(2 * gamma));
  const decl = 0.006918 - 0.399912 * Math.cos(gamma) + 0.070257 * Math.sin(gamma) - 0.006758 * Math.cos(2 * gamma) + 0.000907 * Math.sin(2 * gamma) - 0.002697 * Math.cos(3 * gamma) + 0.00148 * Math.sin(3 * gamma);
  const trueSolarTime = ((utcHours * 60 + eqtime + 4 * lon) % 1440 + 1440) % 1440;
  const ha = (trueSolarTime / 4 - 180) * rad;
  const latR = lat * rad;
  const cosZen = Math.max(-1, Math.min(1, Math.sin(latR) * Math.sin(decl) + Math.cos(latR) * Math.cos(decl) * Math.cos(ha)));
  const zen = Math.acos(cosZen);
  const elevDeg = 90 - zen * deg;
  let azDeg = 0;
  const denom = Math.cos(latR) * Math.sin(zen);
  if (Math.abs(denom) > 1e-6) {
    const cosAz = Math.max(-1, Math.min(1, (Math.sin(latR) * Math.cos(zen) - Math.sin(decl)) / denom));
    azDeg = ha > 0 ? (Math.acos(cosAz) * deg + 180) % 360 : (540 - Math.acos(cosAz) * deg) % 360;
  }
  const shadowDeg = (azDeg + 180) % 360;
  let phase = 'night';
  if (elevDeg >= 10) phase = 'day';
  else if (elevDeg >= 0) phase = 'golden';
  else if (elevDeg >= -6) phase = 'dusk';

  return {
    elevationDeg: Number(elevDeg.toFixed(1)),
    azimuthDeg: Number(azDeg.toFixed(1)),
    shadowDeg: Number(shadowDeg.toFixed(1)),
    phase,
    solarTip: phase === 'day'
      ? 'Direct sun window — good solar charging'
      : phase === 'golden'
        ? 'Low sun — watch for lens glare on east/west cams'
        : phase === 'dusk'
          ? 'Twilight — IR / Spotlight recommended soon'
          : 'Night — solar resting, IR/Spotlight active'
  };
}

/**
 * Pure-JS offline lunar position & phase calculation (accurate within ~1-2 deg).
 * Returns azimuth (0=N, 90=E, 180=S, 270=W), elevation, illumination %, and phase name/emoji.
 */
function computeMoonPosition(date = new Date(), lat = 37.5, lon = -84.0) {
  const rad = Math.PI / 180;
  const deg = 180 / Math.PI;
  const jd = date.getTime() / 86400000 + 2440587.5;
  const d = jd - 2451545.0;

  // Low-precision ecliptic coordinates (Meeus / Schlyter)
  const L0 = (218.316 + 13.176396 * d) % 360;
  const M = (134.963 + 13.064993 * d) % 360;
  const F = (93.272 + 13.229350 * d) % 360;

  const lonEcl = L0 + 6.289 * Math.sin(M * rad);
  const latEcl = 5.128 * Math.sin(F * rad);
  const eps = (23.439 - 0.0000004 * d) * rad;

  const lR = lonEcl * rad;
  const bR = latEcl * rad;
  const sinDec = Math.sin(bR) * Math.cos(eps) + Math.cos(bR) * Math.sin(eps) * Math.sin(lR);
  const dec = Math.asin(Math.max(-1, Math.min(1, sinDec)));
  const ra = Math.atan2(
    Math.sin(lR) * Math.cos(eps) - Math.tan(bR) * Math.sin(eps),
    Math.cos(lR)
  );

  // Local sidereal time & hour angle
  const gmst = (280.46061837 + 360.98564736629 * d) % 360;
  const lst = (((gmst + lon) % 360) + 360) % 360;
  const ha = (lst * rad) - ra;

  const latR = lat * rad;
  const sinAlt = Math.sin(latR) * Math.sin(dec) + Math.cos(latR) * Math.cos(dec) * Math.cos(ha);
  const alt = Math.asin(Math.max(-1, Math.min(1, sinAlt)));
  const elevDeg = alt * deg;

  const y = -Math.sin(ha);
  const x = Math.tan(dec) * Math.cos(latR) - Math.sin(latR) * Math.cos(ha);
  const azDeg = (((Math.atan2(y, x) * deg) % 360) + 360) % 360;

  // Synodic phase angle (0=New, 90=First Qtr, 180=Full, 270=Last Qtr)
  const synodicMs = 29.530588853 * 86400000;
  const knownNewMoonMs = Date.UTC(2000, 0, 6, 18, 14, 0);
  const ageFrac = (((date.getTime() - knownNewMoonMs) % synodicMs) + synodicMs) % synodicMs / synodicMs;
  const phaseAngleDeg = ageFrac * 360;
  const illuminationPct = Math.round(((1 - Math.cos(phaseAngleDeg * rad)) / 2) * 100);
  const isWaxing = ageFrac < 0.5;

  let phaseName = 'New Moon';
  let emoji = '🌑';
  if (ageFrac < 0.03 || ageFrac > 0.97) { phaseName = 'New Moon'; emoji = '🌑'; }
  else if (ageFrac < 0.22) { phaseName = 'Waxing Crescent'; emoji = '🌒'; }
  else if (ageFrac < 0.28) { phaseName = 'First Quarter'; emoji = '🌓'; }
  else if (ageFrac < 0.47) { phaseName = 'Waxing Gibbous'; emoji = '🌔'; }
  else if (ageFrac < 0.53) { phaseName = 'Full Moon'; emoji = '🌕'; }
  else if (ageFrac < 0.72) { phaseName = 'Waning Gibbous'; emoji = '🌖'; }
  else if (ageFrac < 0.78) { phaseName = 'Last Quarter'; emoji = '🌗'; }
  else { phaseName = 'Waning Crescent'; emoji = '🌘'; }

  return {
    elevationDeg: Number(elevDeg.toFixed(1)),
    azimuthDeg: Number(azDeg.toFixed(1)),
    illuminationPct,
    phaseAngleDeg: Number(phaseAngleDeg.toFixed(1)),
    phaseName,
    emoji,
    isWaxing,
    isUp: elevDeg >= 0
  };
}

function fetchOpenMeteo(lat, lon) {
  return new Promise((resolve, reject) => {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&current=temperature_2m,precipitation,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m,relative_humidity_2m&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto`;
    const req = https.get(url, { timeout: 6000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          const json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          resolve(json);
        } catch (err) { reject(err); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Open-Meteo timeout')));
    req.on('error', reject);
  });
}

async function getEnvironmentData(lat, lon, force = false) {
  const hasCoords = Number.isFinite(Number(lat)) && Number.isFinite(Number(lon)) && Math.abs(Number(lat)) <= 90 && Math.abs(Number(lon)) <= 180;
  const solarLat = hasCoords ? Number(lat) : 37.5;
  const solarLon = hasCoords ? Number(lon) : -84.0;
  const now = new Date();
  const solar = computeSolarPosition(now, solarLat, solarLon);
  const moon = computeMoonPosition(now, solarLat, solarLon);

  if (!hasCoords) {
    return {
      ok: true,
      hasCoords: false,
      solar,
      moon,
      weather: null,
      note: 'Set rough city-level lat/lon in Map Settings for live local weather (optional).'
    };
  }

  const key = `${Number(lat).toFixed(2)},${Number(lon).toFixed(2)}`;
  if (!force && cachedWeather.key === key && Date.now() - cachedWeather.fetchedAt < WEATHER_CACHE_MS && cachedWeather.data) {
    return { ok: true, hasCoords: true, solar, moon, weather: cachedWeather.data, cached: true };
  }

  try {
    const raw = await fetchOpenMeteo(Number(lat).toFixed(2), Number(lon).toFixed(2));
    const cur = raw?.current || {};
    const code = Number(cur.weather_code ?? 0);
    const meta = WMO_MAP[code] || { label: 'Partly Cloudy', icon: 'cloud', kind: 'cloudy' };
    const weather = {
      tempF: cur.temperature_2m !== undefined ? Math.round(Number(cur.temperature_2m)) : null,
      code,
      label: meta.label,
      kind: meta.kind,
      precipMm: Number(cur.precipitation || 0),
      cloudCoverPct: Number(cur.cloud_cover || 0),
      humidityPct: Number(cur.relative_humidity_2m || 0),
      windMph: Number(cur.wind_speed_10m || 0),
      windDirDeg: Number(cur.wind_direction_10m || 0),
      advisory: ['rain', 'snow', 'fog', 'storm'].includes(meta.kind)
        ? `${meta.label} may reduce plate/OCR clarity and increase false motion alerts.`
        : (Number(cur.wind_speed_10m || 0) >= 18 ? 'Gusty wind may trigger foliage motion alerts.' : 'Clear viewing conditions.'),
      fetchedAt: new Date().toISOString()
    };
    cachedWeather = { key, fetchedAt: Date.now(), data: weather };
    return { ok: true, hasCoords: true, solar, moon, weather, cached: false };
  } catch (err) {
    return {
      ok: true,
      hasCoords: true,
      solar,
      moon,
      weather: cachedWeather.data || null,
      error: `Weather offline (${err.message})`
    };
  }
}

module.exports = {
  computeSolarPosition,
  computeMoonPosition,
  getEnvironmentData
};
