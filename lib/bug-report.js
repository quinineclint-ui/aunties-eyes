'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { DATA_DIR, ensureDirs, makeId, loadConfig } = require('./store');

const BUG_REPORTS_DIR = path.join(DATA_DIR, 'bug-reports');
const VERSION_PATH = path.join(__dirname, '..', 'version.json');

function ensureBugDir() {
  ensureDirs();
  fs.mkdirSync(BUG_REPORTS_DIR, { recursive: true });
}

function readAppVersion() {
  try {
    const v = JSON.parse(fs.readFileSync(VERSION_PATH, 'utf8'));
    return { name: v.name || "Auntie's Eyes", version: v.version || '0.0.0', repo: v.repo || 'quinineclint-ui/aunties-eyes' };
  } catch {
    return { name: "Auntie's Eyes", version: '0.0.0', repo: 'quinineclint-ui/aunties-eyes' };
  }
}

/**
 * Scrubs sensitive info (passwords, tokens, API keys, LAN/public IPs, 10-digit EseeIDs, GPS coords)
 * from any string before saving, copying, or drafting a GitHub issue.
 */
function scrubText(input) {
  let s = String(input ?? '');
  // Passwords / tokens / secrets in key=value or JSON
  s = s.replace(/(password|passwd|pwd|pass|secret|token|apikey|api_key|authorization|cookie)\s*([:=])\s*["']?[^\s,"'&;]+["']?/gi, '$1$2[REDACTED]');
  // Bearer tokens
  s = s.replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, 'Bearer [REDACTED]');
  // Private LAN & IPv4 addresses (leave 127.0.0.1 intact as loopback)
  s = s.replace(/\b(?!127\.0\.0\.1\b)(?:\d{1,3}\.){3}\d{1,3}\b/g, '[REDACTED_IP]');
  // 9–12 digit cloud device IDs (EseeID style)
  s = s.replace(/\b\d{9,12}\b/g, '[REDACTED_ID]');
  // Decimal GPS coordinates like 37.4220 / -122.0841
  s = s.replace(/-?\b\d{1,3}\.\d{3,8}\b/g, (m) => {
    const n = Number(m);
    // Keep typical short numbers like firmware/versions; scrub lat/lon-like decimals with >= 3 fractional digits
    if (Math.abs(n) >= 5 && Math.abs(n) <= 180) return '[REDACTED_COORD]';
    return m;
  });
  return s;
}

function buildDiagnosticBundle({
  title = '',
  note = '',
  category = 'general',
  clientInfo = {},
  kp2pStatus = null,
  go2rtcStatus = null,
  verifierStats = null,
  sentryActive = null,
  activeSpotlights = null,
  screenshotDataUrl = null
}) {
  const ver = readAppVersion();
  const cfg = loadConfig();

  const cleanTitle = scrubText(title || `Bug Report (${category})`).slice(0, 120);
  const cleanNote = scrubText(note || '').slice(0, 3000);
  const recentErrors = Array.isArray(kp2pStatus?.recentErrors)
    ? kp2pStatus.recentErrors.slice(0, 10).map((e) => ({
      at: e.at,
      key: e.key,
      source: e.source,
      message: scrubText(e.message)
    }))
    : [];

  const cameraLoadStats = kp2pStatus?.loadStats || {};

  const summary = {
    id: makeId('bug'),
    createdAt: new Date().toISOString(),
    app: ver.name,
    version: ver.version,
    repo: ver.repo,
    category: String(category || 'general').slice(0, 40),
    title: cleanTitle,
    note: cleanNote,
    environment: {
      platform: os.platform(),
      arch: os.arch(),
      node: process.version,
      uptimeSec: Math.round(process.uptime()),
      mode: cfg.mode || 'demo',
      cameraCount: Array.isArray(cfg.cameras) ? cfg.cameras.length : 0,
      batteryMode: cfg.solar?.batteryMode || 'eco',
      fastPrewarm: cfg.slideshow?.fastPrewarm !== false,
      browser: scrubText(clientInfo?.userAgent || '').slice(0, 180),
      layout: scrubText(clientInfo?.layout || '').slice(0, 40),
      viewport: scrubText(clientInfo?.viewport || '').slice(0, 40),
      liveAiOn: Boolean(clientInfo?.liveAiOn)
    },
    health: {
      go2rtcConnected: Boolean(go2rtcStatus?.connected),
      ffmpegAvailable: Boolean(kp2pStatus?.ffmpeg?.available),
      ffmpegVersion: scrubText(kp2pStatus?.ffmpeg?.version || '').slice(0, 90),
      kp2pActiveSessions: Number(kp2pStatus?.activeCount) || 0,
      cameraLoadStats,
      verifierStats: verifierStats || null,
      sentryActiveCount: Array.isArray(sentryActive) ? sentryActive.length : 0,
      spotlightActiveCount: Array.isArray(activeSpotlights) ? activeSpotlights.length : 0
    },
    recentErrors,
    clientErrors: Array.isArray(clientInfo?.recentErrors)
      ? clientInfo.recentErrors.slice(0, 10).map((e) => scrubText(e).slice(0, 220))
      : [],
    hasScreenshot: Boolean(screenshotDataUrl && /^data:image\/(png|jpeg|webp);base64,/.test(screenshotDataUrl)),
    privacyNote: 'Passwords, keys, tokens, Hub IPs, EseeIDs, and GPS coordinates were automatically scrubbed.'
  };

  const mdLines = [
    `### ${summary.title}`,
    `- **App:** ${summary.app} v${summary.version}`,
    `- **Category:** ${summary.category}`,
    `- **Time:** ${summary.createdAt}`,
    `- **Mode / Cameras:** ${summary.environment.mode} (${summary.environment.cameraCount} cameras, battery=${summary.environment.batteryMode}, prewarm=${summary.environment.fastPrewarm})`,
    `- **System:** ${summary.environment.platform}/${summary.environment.arch}, Node ${summary.environment.node}, uptime ${summary.environment.uptimeSec}s`,
    `- **Pipeline:** go2rtc=${summary.health.go2rtcConnected}, ffmpeg=${summary.health.ffmpegAvailable}, kp2pActive=${summary.health.kp2pActiveSessions}, liveAI=${summary.environment.liveAiOn}`,
    ''
  ];

  if (summary.note) {
    mdLines.push('#### What Happened', summary.note, '');
  }
  const loadEntries = Object.entries(cameraLoadStats);
  if (loadEntries.length) {
    mdLines.push('#### Camera Stream Load Times');
    for (const [k, v] of loadEntries) {
      mdLines.push(`- \`${k}\`: last ${v.lastLoadMs}ms, avg ${v.avgLoadMs}ms (${v.samples} samples)`);
    }
    mdLines.push('');
  }
  if (summary.health.verifierStats) {
    const vs = summary.health.verifierStats;
    mdLines.push(
      '#### Verification Stats',
      `- Evaluated: ${vs.totalEvaluated}, Suppressed: ${vs.suppressed}, Checking: ${vs.checking}, Notify: ${vs.confirmedNotify}, Emergency: ${vs.confirmedEmergency}, Marked FP: ${vs.falsePositiveReports}`,
      ''
    );
  }
  if (recentErrors.length) {
    mdLines.push('#### Recent Server/KP2P Errors');
    for (const e of recentErrors) {
      mdLines.push(`- [${e.source} ${e.key}] ${e.message}`);
    }
    mdLines.push('');
  }
  if (summary.clientErrors.length) {
    mdLines.push('#### Recent Browser Errors');
    for (const e of summary.clientErrors) {
      mdLines.push(`- ${e}`);
    }
    mdLines.push('');
  }
  mdLines.push(`_${summary.privacyNote}_`);
  const markdown = mdLines.join('\n');

  const issueTitle = encodeURIComponent(`[v${summary.version}] ${summary.title}`);
  const issueBody = encodeURIComponent(markdown.slice(0, 6000));
  const githubIssueUrl = `https://github.com/${ver.repo}/issues/new?title=${issueTitle}&body=${issueBody}`;

  return { summary, markdown, githubIssueUrl };
}

function saveBugReport(payload) {
  ensureBugDir();
  const bundle = buildDiagnosticBundle(payload);
  const base = path.join(BUG_REPORTS_DIR, bundle.summary.id);
  fs.writeFileSync(`${base}.json`, JSON.stringify(bundle.summary, null, 2), 'utf8');
  fs.writeFileSync(`${base}.md`, bundle.markdown, 'utf8');

  if (payload.screenshotDataUrl && bundle.summary.hasScreenshot) {
    const m = String(payload.screenshotDataUrl).match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);
    if (m) {
      const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
      fs.writeFileSync(`${base}.${ext}`, Buffer.from(m[2], 'base64'));
    }
  }
  return bundle;
}

function listBugReports() {
  ensureBugDir();
  const files = fs.readdirSync(BUG_REPORTS_DIR).filter((f) => f.endsWith('.json'));
  return files.map((f) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(BUG_REPORTS_DIR, f), 'utf8'));
    } catch {
      return null;
    }
  }).filter(Boolean).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 40);
}

function getBugReport(id) {
  ensureBugDir();
  const safeId = String(id || '').replace(/[^a-zA-Z0-9_\-]/g, '');
  if (!safeId) return null;
  const jsonPath = path.join(BUG_REPORTS_DIR, `${safeId}.json`);
  const mdPath = path.join(BUG_REPORTS_DIR, `${safeId}.md`);
  if (!fs.existsSync(jsonPath)) return null;
  return {
    summary: JSON.parse(fs.readFileSync(jsonPath, 'utf8')),
    markdown: fs.existsSync(mdPath) ? fs.readFileSync(mdPath, 'utf8') : ''
  };
}

module.exports = {
  scrubText,
  buildDiagnosticBundle,
  saveBugReport,
  listBugReports,
  getBugReport
};
