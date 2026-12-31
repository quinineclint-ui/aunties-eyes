'use strict';

const path = require('path');
const net = require('net');
const os = require('os');
const { spawn, execFile } = require('child_process');
const { loadConfig, loadKp2pPassword, hasKp2pPassword } = require('./store');
const { testTcpPort } = require('./go2rtc');

const KP2P_SCRIPT = path.join(__dirname, 'kp2p.js');

function talkSockPathFor(channel, stream = 1) {
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\eseeview-kp2p-ch${channel}-s${stream}`;
  }
  return path.join(os.tmpdir(), `eseeview-kp2p-ch${channel}-s${stream}.sock`);
}

// Active upstream KP2P sessions keyed by `${ch}:${stream}:${transcode}`
// Multiple HTTP clients (e.g. go2rtc probes + viewers) share one upstream session
// so the HomeBase doesn't run out of stream slots and Solar cameras sleep as soon
// as the last viewer disconnects.
const sessions = new Map();
const talkSockets = new Map(); // channel -> net.Socket
const loadStats = new Map(); // key -> { lastLoadMs, avgLoadMs, samples, updatedAt }
const recentErrors = [];
let ffmpegCache = { checkedAt: 0, available: false, path: 'ffmpeg', version: '' };

function recordLoadTime(key, ms) {
  const clean = Math.max(50, Math.min(60000, Math.round(Number(ms) || 0)));
  if (!clean) return;
  const prev = loadStats.get(key) || { lastLoadMs: 0, avgLoadMs: 0, samples: 0 };
  const samples = prev.samples + 1;
  const avgLoadMs = Math.round(((prev.avgLoadMs * prev.samples) + clean) / samples);
  loadStats.set(key, { lastLoadMs: clean, avgLoadMs, samples, updatedAt: new Date().toISOString() });
}

function getLoadStatsObject() {
  const out = {};
  for (const [k, v] of loadStats.entries()) out[k] = { ...v };
  return out;
}

function recordError(key, source, msg) {
  const clean = String(msg || '').trim().slice(0, 220);
  if (!clean) return;
  const entry = { at: new Date().toISOString(), key, source, message: clean };
  recentErrors.unshift(entry);
  if (recentErrors.length > 20) recentErrors.length = 20;
  console.error(`[${source} ${key}] ${clean}`);
}

function checkFfmpeg(force = false) {
  if (!force && Date.now() - ffmpegCache.checkedAt < 30000) {
    return Promise.resolve({ ...ffmpegCache });
  }
  return new Promise((resolve) => {
    execFile('ffmpeg', ['-version'], { timeout: 3000, windowsHide: true }, (err, stdout) => {
      const available = !err;
      const firstLine = available ? String(stdout || '').split(/\r?\n/)[0] : '';
      ffmpegCache = {
        checkedAt: Date.now(),
        available,
        path: 'ffmpeg',
        version: firstLine.slice(0, 80)
      };
      resolve({ ...ffmpegCache });
    });
  });
}

function getKp2pStatus() {
  const active = [];
  for (const [key, s] of sessions.entries()) {
    active.push({
      key,
      channel: s.channel,
      stream: s.stream,
      transcode: s.transcode,
      viewers: s.clients.size,
      codec: s.codec || 'pending',
      resolution: s.resolution || '',
      fps: s.fps || 0,
      bytesIn: s.bytesIn,
      bytes: s.bytes,
      firstByteMs: s.firstByteAt ? (s.firstByteAt - s.startedAt) : null,
      warmed: Boolean(s.warmed),
      talkSock: s.talkSock || null,
      startedAt: new Date(s.startedAt).toISOString(),
      lastError: s.lastError || ''
    });
  }
  return {
    hasPassword: hasKp2pPassword(),
    ffmpeg: { available: ffmpegCache.available, version: ffmpegCache.version },
    activeCount: active.length,
    active,
    loadStats: getLoadStatsObject(),
    recentErrors: recentErrors.slice(0, 10)
  };
}

function isLoopback(req) {
  const addr = String(req.socket?.remoteAddress || '');
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function destroySession(key, reason = 'idle') {
  const s = sessions.get(key);
  if (!s) return;
  sessions.delete(key);
  if (s.idleTimer) clearTimeout(s.idleTimer);
  const ts = talkSockets.get(s.channel);
  if (ts) {
    try { ts.destroy(); } catch {}
    talkSockets.delete(s.channel);
  }
  try { s.kp?.kill('SIGTERM'); } catch {}
  try { s.ff?.kill('SIGTERM'); } catch {}
  setTimeout(() => {
    try { s.kp?.kill('SIGKILL'); } catch {}
    try { s.ff?.kill('SIGKILL'); } catch {}
  }, 600).unref();
  for (const client of s.clients) {
    try { client.end(); } catch {}
  }
  s.clients.clear();
  if (s.audioServer) {
    try { s.audioServer.close(); } catch {}
    s.audioServer = null;
  }
  if (reason && reason !== 'idle') {
    console.log(`[kp2p-bridge] closed ${key} (${reason}, in=${s.bytesIn}B, out=${s.bytes}B${s.lastError ? ', err=' + s.lastError : ''})`);
  }
}

const audioInClients = new Map(); // channel -> Set<res>
const audioInLastBytesAt = new Map(); // channel -> timestampMs

function shutdownAll() {
  for (const key of Array.from(sessions.keys())) {
    destroySession(key, 'shutdown');
  }
}

function createSession({ host, port, username, password, eseeid, channel, stream, transcode, enableAudioOut = false }) {
  const key = `${channel}:${stream}:${transcode}`;
  const talkSock = talkSockPathFor(channel, stream);
  const s = {
    key,
    channel,
    stream,
    transcode,
    kp: null,
    ff: null,
    audioServer: null,
    clients: new Set(),
    talkSock,
    codec: '',
    resolution: '',
    fps: 0,
    bytesIn: 0,
    bytes: 0,
    firstByteAt: 0,
    warmed: false,
    startedAt: Date.now(),
    lastError: '',
    idleTimer: null,
    pendingChunks: [],
    ffStarted: false
  };

  const spawnKp = (audioPort) => {
    if (!sessions.has(key)) return;
    const kpArgs = [
      KP2P_SCRIPT,
      '--host', String(host),
      '--port', String(port),
      '--user', String(username || 'admin'),
      '--ch', String(channel),
      '--stream', String(stream),
      '--talk-sock', talkSock,
      '--out', '-'
    ];
    if (audioPort) kpArgs.push('--audio-out', `tcp://127.0.0.1:${audioPort}`);
    if (eseeid) kpArgs.push('--eseeid', String(eseeid));
    if (password.length >= 32) kpArgs.push('--auth3');

    const env = { ...process.env, C90_PASS: password };
    const kp = spawn(process.execPath, kpArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
      windowsHide: true
    });
    s.kp = kp;
    bindKpListeners(kp);
  };

  function bindKpListeners(kp) {
    kp.stdout.on('data', (chunk) => {
      s.bytesIn += chunk.length;
      if (s.ff && s.ff.stdin && !s.ff.stdin.destroyed) {
        try { s.ff.stdin.write(chunk); } catch {}
      } else {
        // Buffer until stderr reports codec (H265 vs H264) so FFmpeg uses the exact right demuxer
        if (s.pendingChunks.length < 64) s.pendingChunks.push(chunk);
        if (!s.ffStarted && s.pendingChunks.length >= 10) {
          startFfmpeg(s.codec === 'H264' ? 'h264' : 'hevc');
        }
      }
    });

    let stderrBuf = '';
    kp.stderr.on('data', (buf) => {
      stderrBuf += buf.toString('utf8');
      const lines = stderrBuf.split(/\r?\n/);
      stderrBuf = lines.pop() || '';
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        const m = line.match(/codec=([A-Z0-9]+)\s+(\d+x\d+)\s+(\d+)\s*fps/i);
        if (m) {
          s.codec = m[1].toUpperCase();
          s.resolution = m[2];
          s.fps = Number(m[3]) || 15;
          console.log(`[kp2p ${key}] ${line}`);
          if (!s.ffStarted) startFfmpeg(s.codec === 'H264' ? 'h264' : 'hevc');
        } else if (/login refused|error|fatal|timeout|busy|refused|unexpected/i.test(line)) {
          s.lastError = line.slice(0, 200);
          recordError(key, 'kp2p', line);
        } else {
          console.log(`[kp2p ${key}] ${line}`);
        }
      }
    });

    kp.on('error', (err) => {
      s.lastError = `kp2p error: ${err.message}`;
      recordError(key, 'kp2p', err.message);
      destroySession(key, 'kp2p spawn error');
    });

    kp.on('close', (code) => {
      if (code && code !== 0 && !s.lastError) {
        s.lastError = `kp2p exited with code ${code}`;
        recordError(key, 'kp2p', s.lastError);
      }
      destroySession(key, `kp2p closed (${code})`);
    });
  }

  function startFfmpeg(inputFormat) {
    if (s.ffStarted || !sessions.has(key)) return;
    s.ffStarted = true;
    const isH264Out = transcode === 'h264';
    const ffArgs = [
      '-hide_banner',
      '-loglevel', 'warning',
      '-fflags', '+nobuffer+genpts',
      '-flags', 'low_delay',
      '-probesize', '65536',
      '-analyzeduration', '1500000',
      '-use_wallclock_as_timestamps', '1',
      '-f', inputFormat,
      '-i', 'pipe:0',
      '-an'
    ];
    if (isH264Out) {
      ffArgs.push(
        '-c:v', 'libx264',
        '-preset', 'ultrafast',
        '-tune', 'zerolatency',
        '-pix_fmt', 'yuv420p',
        '-g', '30',
        '-mpegts_flags', '+resend_headers+initial_discontinuity',
        '-flush_packets', '1',
        '-f', 'mpegts',
        'pipe:1'
      );
    } else {
      ffArgs.push(
        '-c:v', 'copy',
        '-mpegts_flags', '+resend_headers+initial_discontinuity',
        '-flush_packets', '1',
        '-f', 'mpegts',
        'pipe:1'
      );
    }

    const ff = spawn('ffmpeg', ffArgs, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    s.ff = ff;

    ff.stdout.on('data', (chunk) => {
      if (!s.firstByteAt) {
        s.firstByteAt = Date.now();
        recordLoadTime(`ch${channel + 1}_s${stream}`, s.firstByteAt - s.startedAt);
      }
      s.bytes += chunk.length;
      for (const client of s.clients) {
        if (!client.writableEnded) {
          try { client.write(chunk); } catch {}
        }
      }
    });

    ff.stderr.on('data', (buf) => {
      const text = buf.toString('utf8').trim();
      if (text) {
        s.lastError = text.slice(0, 200);
        recordError(key, 'ffmpeg', text);
      }
    });

    ff.stdin.on('error', () => {});
    ff.on('error', (err) => {
      s.lastError = `ffmpeg error: ${err.message}`;
      recordError(key, 'ffmpeg', err.message);
      destroySession(key, 'ffmpeg error');
    });
    ff.on('close', (code) => {
      destroySession(key, `ffmpeg closed (${code})`);
    });

    for (const c of s.pendingChunks) {
      try { ff.stdin.write(c); } catch {}
    }
    s.pendingChunks = [];
  }

  sessions.set(key, s);
  if (enableAudioOut) {
    // Ephemeral localhost TCP sink for incoming ADTS AAC camera mic audio (opt-in)
    const audioServer = net.createServer((sock) => {
      sock.on('data', (chunk) => {
        audioInLastBytesAt.set(channel, Date.now());
        const subs = audioInClients.get(channel);
        if (!subs || subs.size === 0) return;
        for (const client of subs) {
          if (!client.writableEnded) {
            try { client.write(chunk); } catch {}
          }
        }
      });
      sock.on('error', () => {});
    });
    audioServer.on('error', () => {});
    s.audioServer = audioServer;
    audioServer.listen(0, '127.0.0.1', () => {
      const addr = audioServer.address();
      spawnKp(addr && typeof addr === 'object' ? addr.port : 0);
    });
    audioServer.once('error', () => {
      spawnKp(0);
    });
  } else {
    spawnKp(0);
  }
  return s;
}

async function handleKp2pStream(req, res, channel, stream) {
  if (!isLoopback(req) && process.env.ALLOW_LAN_KP2P !== '1') {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'KP2P stream relay is restricted to localhost (go2rtc).' }));
    return;
  }

  const ch = Math.max(0, Math.min(15, Number(channel) || 0));
  const st = Number(stream) === 0 ? 0 : 1;

  const cfg = loadConfig();
  const nvr = cfg.nvr || {};
  const host = String(nvr.host || '').trim();
  const port = Number(nvr.kp2pPort || nvr.port || 10000);
  const username = String(nvr.username || 'admin').trim();
  const eseeid = String(nvr.eseeid || '').trim();
  const transcode = nvr.kp2pTranscode === 'h264' ? 'h264' : 'copy';
  const password = loadKp2pPassword() || String(nvr.password || '');

  if (!host) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'NVR host IP is not configured' }));
    return;
  }
  if (!password) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'KP2P device password not saved yet in data/kp2p.pass' }));
    return;
  }

  const ffInfo = await checkFfmpeg();
  if (!ffInfo.available) {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'ffmpeg is required on PATH to wrap KP2P H.265 streams for go2rtc' }));
    return;
  }

  const key = `${ch}:${st}:${transcode}`;
  let s = sessions.get(key);
  if (!s) {
    const enableAudioOut = nvr.kp2pAudioOut === true || Boolean(audioInClients.get(ch)?.size);
    s = createSession({ host, port, username, password, eseeid, channel: ch, stream: st, transcode, enableAudioOut });
  }
  if (s.idleTimer) {
    clearTimeout(s.idleTimer);
    s.idleTimer = null;
  }

  res.writeHead(200, {
    'Content-Type': 'video/mp2t',
    'Cache-Control': 'no-store',
    'Connection': 'close'
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  s.clients.add(res);

  const cleanup = () => {
    s.clients.delete(res);
    if (s.clients.size === 0 && sessions.has(key)) {
      const latestCfg = loadConfig();
      const prewarmOn = latestCfg.slideshow?.fastPrewarm !== false;
      const graceMs = Math.max(2500, Math.min(45000, (Number(latestCfg.slideshow?.warmStandbySec) || (prewarmOn ? 18 : 4)) * 1000));
      s.idleTimer = setTimeout(() => {
        if (s.clients.size === 0) {
          destroySession(key, 'no viewers (camera resting)');
        }
      }, graceMs);
      s.idleTimer.unref();
    }
  };
  req.on('close', cleanup);
  res.on('error', cleanup);
}

/**
 * Lookahead pre-warm: wakes the next camera session before rotation switches to it
 * so switching is near-instant instead of cold-starting Wi-Fi + KP2P + ffmpeg.
 */
async function warmupKp2pSession(channel, stream = 1, holdSec = 14) {
  const ch = Math.max(0, Math.min(15, Number(channel) || 0));
  const st = Number(stream) === 0 ? 0 : 1;
  const cfg = loadConfig();
  if (cfg.mode !== 'live') {
    return { ok: true, simulated: true, channel: ch, stream: st, alreadyWarm: false };
  }
  const nvr = cfg.nvr || {};
  const host = String(nvr.host || '').trim();
  const port = Number(nvr.kp2pPort || nvr.port || 10000);
  const username = String(nvr.username || 'admin').trim();
  const eseeid = String(nvr.eseeid || '').trim();
  const transcode = nvr.kp2pTranscode === 'h264' ? 'h264' : 'copy';
  const password = loadKp2pPassword() || String(nvr.password || '');
  if (!host || !password) {
    return { ok: false, skipped: true, error: 'KP2P host or password missing' };
  }
  const ffInfo = await checkFfmpeg();
  if (!ffInfo.available) {
    return { ok: false, skipped: true, error: 'ffmpeg missing' };
  }
  const key = `${ch}:${st}:${transcode}`;
  let s = sessions.get(key);
  const alreadyWarm = Boolean(s);
  if (!s) {
    s = createSession({ host, port, username, password, eseeid, channel: ch, stream: st, transcode });
    s.warmed = true;
  }
  if (s.idleTimer) clearTimeout(s.idleTimer);
  const holdMs = Math.max(5000, Math.min(35000, (Number(holdSec) || 14) * 1000));
  s.idleTimer = setTimeout(() => {
    if (s.clients.size === 0) {
      destroySession(key, 'prewarm expired');
    }
  }, holdMs);
  s.idleTimer.unref();
  return { ok: true, simulated: false, channel: ch, stream: st, alreadyWarm, codec: s.codec || 'pending', holdSec: Math.round(holdMs / 1000) };
}

/**
 * Runs a fast, password-free KP2P WebSocket handshake (--hello) against host:port.
 */
async function probeKp2pHello(host, port = 10000, timeoutMs = 4500) {
  const tcp = await testTcpPort(host, port, Math.min(2000, timeoutMs));
  if (!tcp.ok) {
    return { ok: false, latencyMs: tcp.latencyMs, detail: tcp.detail };
  }
  const start = Date.now();
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [KP2P_SCRIPT, '--host', String(host), '--port', String(port), '--hello'],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
    );
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      resolve({ ok: false, latencyMs: Date.now() - start, detail: 'KP2P handshake timed out' });
    }, timeoutMs);
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, latencyMs: Date.now() - start, detail: err.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const ok = code === 0 && /TEST OK/i.test(stderr);
      const summary = stderr.trim().split(/\r?\n/).pop() || `exit ${code}`;
      resolve({
        ok,
        latencyMs: Date.now() - start,
        detail: ok ? 'KP2P WebSocket handshake OK (port ' + port + ')' : summary.slice(0, 140)
      });
    });
  });
}

const TALK_FRAME = { CALL: 0x01, AUDIO: 0x02, HANGUP: 0x03, STATUS: 0x04, CONTROL: 0x05 };
const audioInEnabledByChannel = new Set();

function findSessionForChannel(ch) {
  for (const s of sessions.values()) {
    if (s.channel === ch && s.talkSock) return s;
  }
  return null;
}

function packTalkFrame(type, payloadBuf) {
  const body = payloadBuf ? (Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf)) : Buffer.alloc(0);
  const frame = Buffer.allocUnsafe(5 + body.length);
  frame[0] = type;
  frame.writeUInt32BE(body.length, 1);
  if (body.length) body.copy(frame, 5);
  return frame;
}

function connectTalkSocket(ch, sockPath, timeoutMs = 2000) {
  const existing = talkSockets.get(ch);
  if (existing && !existing.destroyed && existing.writable) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const sock = net.connect(sockPath);
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error('Talk socket timed out'));
    }, timeoutMs);
    sock.once('connect', () => {
      clearTimeout(timer);
      talkSockets.set(ch, sock);
      sock.on('close', () => {
        if (talkSockets.get(ch) === sock) talkSockets.delete(ch);
      });
      sock.on('error', () => {
        if (talkSockets.get(ch) === sock) talkSockets.delete(ch);
      });
      resolve(sock);
    });
    sock.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function sendTalkExpectReply(ch, sockPath, type, payloadBuf, timeoutMs = 2200) {
  return connectTalkSocket(ch, sockPath, timeoutMs).then((sock) => new Promise((resolve) => {
    let buf = '';
    const done = (res) => {
      clearTimeout(timer);
      sock.removeListener('data', onData);
      resolve(res);
    };
    const onData = (chunk) => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl >= 0) {
        const line = buf.slice(0, nl).trim();
        try { done(JSON.parse(line)); } catch { done({ ok: true, raw: line }); }
      }
    };
    const timer = setTimeout(() => done({ ok: true, pending: true }), timeoutMs);
    sock.on('data', onData);
    sock.write(packTalkFrame(type, payloadBuf));
  }));
}

async function talkStatus(channel) {
  const s = findSessionForChannel(channel);
  if (!s) return { ok: false, connected: false, state: 'idle', message: 'Open this camera live first to connect its KP2P talk socket.' };
  try {
    const reply = await sendTalkExpectReply(channel, s.talkSock, TALK_FRAME.STATUS, null, 1500);
    return { ok: true, connected: true, channel, talkSock: s.talkSock, ...reply };
  } catch (err) {
    return { ok: false, connected: false, state: 'error', message: err.message };
  }
}

async function talkCall(channel, { priority = 'normal', timeoutSec = 30 } = {}) {
  const s = findSessionForChannel(channel);
  if (!s) {
    return { ok: false, error: 'Open this camera live first so the KP2P session is awake.' };
  }
  try {
    const payload = Buffer.from(JSON.stringify({ priority, timeout_s: timeoutSec }), 'utf8');
    const reply = await sendTalkExpectReply(channel, s.talkSock, TALK_FRAME.CALL, payload, 2500);
    return { ok: reply.ok !== false, channel, ...reply };
  } catch (err) {
    return { ok: false, error: `Talk CALL failed: ${err.message}` };
  }
}

async function talkAudio(channel, alawBuf) {
  const s = findSessionForChannel(channel);
  if (!s) return { ok: false, error: 'Camera session offline' };
  try {
    const sock = await connectTalkSocket(channel, s.talkSock, 1500);
    sock.write(packTalkFrame(TALK_FRAME.AUDIO, alawBuf));
    return { ok: true, bytes: alawBuf.length };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function talkHangup(channel) {
  const s = findSessionForChannel(channel);
  if (!s) return { ok: true, state: 'idle' };
  try {
    const reply = await sendTalkExpectReply(channel, s.talkSock, TALK_FRAME.HANGUP, null, 1500);
    return { ok: true, ...reply };
  } catch (err) {
    return { ok: true, state: 'idle', note: err.message };
  }
}

async function sendControlCommand(channel, { action, on = true, durationSec = 60 } = {}) {
  const act = action === 'siren' ? 'siren' : 'spotlight';
  const s = findSessionForChannel(channel);
  if (!s) {
    return {
      ok: false,
      simulated: true,
      error: 'Open this camera live first so its KP2P control socket is connected (or test in Demo Mode).'
    };
  }
  try {
    const payload = Buffer.from(JSON.stringify({
      action: act,
      on: Boolean(on),
      duration_s: Math.max(2, Math.min(600, Number(durationSec) || 60))
    }), 'utf8');
    const reply = await sendTalkExpectReply(channel, s.talkSock, TALK_FRAME.CONTROL, payload, 3500);
    return { ok: reply.ok !== false, channel, action: act, on: Boolean(on), ...reply };
  } catch (err) {
    return { ok: false, error: `Control ${act} failed: ${err.message}` };
  }
}

function getAudioInStatus(channel) {
  const ch = Number(channel) || 0;
  const s = findSessionForChannel(ch);
  const lastAt = audioInLastBytesAt.get(ch) || 0;
  const subs = audioInClients.get(ch);
  return {
    channel: ch,
    listening: audioInEnabledByChannel.has(ch) || (subs ? subs.size > 0 : false),
    sessionActive: Boolean(s),
    receivingAudio: Boolean(lastAt && Date.now() - lastAt < 3500),
    listeners: subs ? subs.size : 0,
    streamUrl: `/api/audio-in/${ch}/stream`,
    note: 'Streams live ADTS AAC camera mic audio via kp2p.js --audio-out (test live on JA-D300 firmware).'
  };
}

function setAudioInEnabled(channel, enabled) {
  const ch = Number(channel) || 0;
  if (enabled) audioInEnabledByChannel.add(ch);
  else audioInEnabledByChannel.delete(ch);
  return getAudioInStatus(ch);
}

/**
 * Streams live incoming ADTS AAC camera microphone audio directly to the browser <audio> tag
 * (which also supports setSinkId() speaker routing in Chrome/Edge!).
 */
function handleAudioInStream(req, res, channel) {
  const ch = Math.max(0, Math.min(15, Number(channel) || 0));
  res.writeHead(200, {
    'Content-Type': 'audio/aac',
    'Cache-Control': 'no-store, no-cache',
    'Connection': 'close'
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  let subs = audioInClients.get(ch);
  if (!subs) {
    subs = new Set();
    audioInClients.set(ch, subs);
  }
  subs.add(res);
  audioInEnabledByChannel.add(ch);

  const cleanup = () => {
    subs.delete(res);
    if (subs.size === 0) {
      audioInClients.delete(ch);
      audioInEnabledByChannel.delete(ch);
    }
  };
  req.on('close', cleanup);
  res.on('error', cleanup);
}

/**
 * Transcodes any local audio file (.mp3/.wav/.ogg/.m4a/.webm) via ffmpeg to 8 kHz mono G.711 A-law
 * and streams it straight to the camera's KP2P VOP2P speaker socket.
 */
async function playAudioFileToCamera(channel, filePath, { maxDurationSec = 15 } = {}) {
  const ch = Math.max(0, Math.min(15, Number(channel) || 0));
  const cfg = loadConfig();
  if (cfg.mode !== 'live') {
    return { ok: true, simulated: true, channel: ch, note: 'Demo mode — camera speaker simulated' };
  }
  const s = findSessionForChannel(ch);
  if (!s) {
    return { ok: false, error: 'Open this camera live first so its KP2P talk socket is connected.' };
  }
  const ffInfo = await checkFfmpeg();
  if (!ffInfo.available) {
    return { ok: false, error: 'ffmpeg is required to send custom audio clips to camera speaker.' };
  }
  const callRes = await talkCall(ch).catch((e) => ({ ok: false, error: e.message }));
  if (callRes && callRes.ok === false) return callRes;

  return new Promise((resolve) => {
    const dur = Math.max(1, Math.min(30, Number(maxDurationSec) || 15));
    const ff = spawn('ffmpeg', [
      '-hide_banner', '-loglevel', 'error',
      '-i', filePath,
      '-t', String(dur),
      '-ac', '1',
      '-ar', '8000',
      '-f', 'alaw',
      'pipe:1'
    ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

    let bytesSent = 0;
    let buf = Buffer.alloc(0);
    const FRAME = 320; // 40ms of 8kHz G.711 A-law

    ff.stdout.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= FRAME) {
        const piece = buf.subarray(0, FRAME);
        buf = buf.subarray(FRAME);
        talkAudio(ch, piece);
        bytesSent += piece.length;
      }
    });
    ff.on('error', (err) => {
      talkHangup(ch).catch(() => {});
      resolve({ ok: false, error: err.message });
    });
    ff.on('close', () => {
      if (buf.length > 0) {
        talkAudio(ch, buf);
        bytesSent += buf.length;
      }
      setTimeout(() => { talkHangup(ch).catch(() => {}); }, 300).unref();
      resolve({ ok: true, channel: ch, bytesSent });
    });
  });
}

module.exports = {
  checkFfmpeg,
  getKp2pStatus,
  handleKp2pStream,
  warmupKp2pSession,
  recordLoadTime,
  probeKp2pHello,
  shutdownAll,
  talkCall,
  talkAudio,
  talkHangup,
  talkStatus,
  sendControlCommand,
  getAudioInStatus,
  setAudioInEnabled,
  handleAudioInStream,
  playAudioFileToCamera
};
