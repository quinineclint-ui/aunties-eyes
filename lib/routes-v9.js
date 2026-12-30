'use strict';

const { loadConfig } = require('./store');
const {
  SWEEP_PATTERNS,
  loadSentryConfig,
  saveSentryConfig,
  listActiveSearches,
  startSentrySearch,
  stopSentrySearch,
  stopAllSentrySearches
} = require('./sentry-search');
const {
  loadVerifierConfig,
  saveVerifierConfig,
  recordFeedback,
  listMemory,
  deleteHotspot,
  resetMemory
} = require('./verifier');
const {
  getKp2pStatus,
  warmupKp2pSession,
  recordLoadTime
} = require('./kp2p-bridge');
const { listActivePatterns } = require('./spotlight-patterns');
const {
  buildDiagnosticBundle,
  saveBugReport,
  listBugReports,
  getBugReport
} = require('./bug-report');

async function handleV9Routes({ req, res, url, readJson, sendJson, broadcastSse, sendPtzCommand, getGo2RtcStatus }) {
  const pathname = url.pathname;
  const method = req.method;

  // ---------- Sentry Search Mode ----------
  if (pathname === '/api/sentry/status' && method === 'GET') {
    const cfg = loadConfig();
    return sendJson(res, 200, {
      config: loadSentryConfig(),
      patterns: Object.values(SWEEP_PATTERNS),
      active: listActiveSearches(),
      cameras: (cfg.cameras || []).map((c) => ({
        id: c.id,
        name: c.name,
        channel: Number(c.channel) + 1,
        ptzEnabled: Boolean(c.ptzEnabled)
      }))
    });
  }

  if (pathname === '/api/sentry/config' && method === 'PUT') {
    const body = await readJson(req);
    const config = saveSentryConfig(body);
    return sendJson(res, 200, { ok: true, config, patterns: Object.values(SWEEP_PATTERNS) });
  }

  if (pathname === '/api/sentry/start' && method === 'POST') {
    const body = await readJson(req);
    const cfg = loadConfig();
    const cam = (cfg.cameras || []).find((c) => c.id === body.cameraId) || cfg.cameras?.[0];
    if (!cam) return sendJson(res, 404, { error: 'Camera not found' });
    const out = startSentrySearch({
      camera: cam,
      pattern: body.pattern,
      maxDurationSec: body.maxDurationSec,
      targetLabel: body.targetLabel || 'Lost target',
      reason: body.reason || 'manual_sentry',
      sendPtzFn: sendPtzCommand,
      broadcastSse
    });
    return sendJson(res, out.ok ? 200 : 400, out);
  }

  if (pathname === '/api/sentry/stop' && method === 'POST') {
    const body = await readJson(req);
    if (!body.cameraId) return sendJson(res, 400, { error: 'cameraId required' });
    const out = stopSentrySearch(body.cameraId, {
      sendPtzFn: sendPtzCommand,
      broadcastSse,
      reason: body.reason || 'manual_stop',
      resetHome: body.resetHome !== false
    });
    return sendJson(res, 200, out);
  }

  if (pathname === '/api/sentry/stop-all' && method === 'POST') {
    const out = stopAllSentrySearches({
      sendPtzFn: sendPtzCommand,
      broadcastSse,
      reason: 'stop_all',
      resetHome: true
    });
    return sendJson(res, 200, out);
  }

  // ---------- Multi-Method Detection Verifier & False-Positive Learning ----------
  if (pathname === '/api/verifier' && method === 'GET') {
    const mem = listMemory();
    return sendJson(res, 200, {
      config: loadVerifierConfig(),
      stats: mem.stats,
      hotspots: mem.hotspots
    });
  }

  if (pathname === '/api/verifier/config' && method === 'PUT') {
    const body = await readJson(req);
    const config = saveVerifierConfig(body);
    return sendJson(res, 200, { ok: true, config });
  }

  if (pathname === '/api/verifier/feedback' && method === 'POST') {
    const body = await readJson(req);
    const out = recordFeedback({
      cameraId: body.cameraId,
      category: body.category || 'person',
      bbox: body.bbox || null,
      kind: body.kind === 'confirmed_real' ? 'confirmed_real' : 'false_positive',
      note: body.note || ''
    });
    if (broadcastSse) {
      broadcastSse('verifier_feedback', {
        kind: body.kind === 'confirmed_real' ? 'confirmed_real' : 'false_positive',
        cameraId: body.cameraId || null,
        stats: out.stats,
        totalHotspots: out.totalHotspots
      });
    }
    return sendJson(res, 200, out);
  }

  const fpDelMatch = pathname.match(/^\/api\/verifier\/hotspots\/([^/]+)$/);
  if (fpDelMatch && method === 'DELETE') {
    const deleted = deleteHotspot(decodeURIComponent(fpDelMatch[1]));
    return sendJson(res, deleted ? 200 : 404, deleted ? { deleted: true } : { error: 'Hotspot not found' });
  }

  if (pathname === '/api/verifier/reset' && method === 'POST') {
    const fresh = resetMemory();
    return sendJson(res, 200, { ok: true, ...fresh });
  }

  // ---------- Fast-Load Lookahead Pre-Warm & Load-Time Diagnostics ----------
  if (pathname === '/api/fastload/status' && method === 'GET') {
    const cfg = loadConfig();
    return sendJson(res, 200, {
      fastPrewarm: cfg.slideshow?.fastPrewarm !== false,
      waitForFirstFrame: cfg.slideshow?.waitForFirstFrame !== false,
      prewarmLeadSec: Math.max(4, Math.min(25, Number(cfg.slideshow?.prewarmLeadSec) || 9)),
      warmStandbySec: Math.max(4, Math.min(45, Number(cfg.slideshow?.warmStandbySec) || 18)),
      maxWaitLoadSec: Math.max(10, Math.min(60, Number(cfg.slideshow?.maxWaitLoadSec) || 30)),
      autoHdOnDetect: cfg.slideshow?.autoHdOnDetect !== false,
      batteryAwareRotation: cfg.slideshow?.batteryAwareRotation !== false,
      kp2p: getKp2pStatus()
    });
  }

  if (pathname === '/api/fastload/warmup' && method === 'POST') {
    const body = await readJson(req);
    const cfg = loadConfig();
    let channel = Number(body.channel);
    if (body.cameraId) {
      const cam = (cfg.cameras || []).find((c) => c.id === body.cameraId);
      if (!cam) return sendJson(res, 404, { error: 'Camera not found' });
      channel = Number(cam.channel) || 0;
    }
    if (!Number.isFinite(channel)) return sendJson(res, 400, { error: 'cameraId or channel required' });
    const stream = body.stream === 0 ? 0 : 1;
    const holdSec = Math.max(6, Math.min(35, Number(body.holdSec) || 14));
    const out = await warmupKp2pSession(channel, stream, holdSec);
    return sendJson(res, 200, out);
  }

  if (pathname === '/api/fastload/report-load' && method === 'POST') {
    const body = await readJson(req);
    const camId = String(body.cameraId || '').trim();
    const ms = Number(body.loadMs);
    if (camId && Number.isFinite(ms) && ms > 0) {
      recordLoadTime(`ui_${camId}`, ms);
    }
    return sendJson(res, 200, { ok: true });
  }

  // ---------- Privacy-Scrubbed Bug Reports ----------
  if (pathname === '/api/bug-reports' && method === 'GET') {
    return sendJson(res, 200, { reports: listBugReports() });
  }

  if (pathname === '/api/bug-reports/preview' && method === 'POST') {
    const body = await readJson(req);
    const go2rtcStatus = getGo2RtcStatus ? await getGo2RtcStatus().catch(() => null) : null;
    const bundle = buildDiagnosticBundle({
      title: body.title,
      note: body.note,
      category: body.category,
      clientInfo: body.clientInfo,
      kp2pStatus: getKp2pStatus(),
      go2rtcStatus,
      verifierStats: listMemory().stats,
      sentryActive: listActiveSearches(),
      activeSpotlights: listActivePatterns(),
      screenshotDataUrl: body.screenshotDataUrl
    });
    return sendJson(res, 200, bundle);
  }

  if (pathname === '/api/bug-reports' && method === 'POST') {
    const body = await readJson(req);
    const go2rtcStatus = getGo2RtcStatus ? await getGo2RtcStatus().catch(() => null) : null;
    const bundle = saveBugReport({
      title: body.title,
      note: body.note,
      category: body.category,
      clientInfo: body.clientInfo,
      kp2pStatus: getKp2pStatus(),
      go2rtcStatus,
      verifierStats: listMemory().stats,
      sentryActive: listActiveSearches(),
      activeSpotlights: listActivePatterns(),
      screenshotDataUrl: body.screenshotDataUrl
    });
    return sendJson(res, 201, { ok: true, ...bundle });
  }

  const bugGetMatch = pathname.match(/^\/api\/bug-reports\/([^/]+)$/);
  if (bugGetMatch && method === 'GET') {
    const found = getBugReport(decodeURIComponent(bugGetMatch[1]));
    if (!found) return sendJson(res, 404, { error: 'Bug report not found' });
    return sendJson(res, 200, found);
  }

  return false;
}

module.exports = { handleV9Routes };
