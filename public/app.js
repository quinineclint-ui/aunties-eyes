'use strict';

(() => {
  const ROLE_OPTIONS = {
    person: [
      { value: 'kid', label: 'Kid' },
      { value: 'family', label: 'Family Member' },
      { value: 'visitor', label: 'Known Visitor' },
      { value: 'delivery', label: 'Delivery / Service' },
      { value: 'blocked', label: 'Watchlist / Alert' }
    ],
    pet: [
      { value: 'dog', label: 'Dog' },
      { value: 'cat', label: 'Cat' },
      { value: 'other', label: 'Other Pet' }
    ],
    vehicle: [
      { value: 'mine', label: 'My Vehicle' },
      { value: 'family', label: 'Family Vehicle' },
      { value: 'visitor', label: 'Known Visitor Car' },
      { value: 'delivery', label: 'Delivery Van' },
      { value: 'blocked', label: 'Watchlist / Alert' }
    ]
  };

  const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const ACTION_LABELS = {
    full_alarm: 'Full Alarm',
    notify: 'Notify',
    quiet_log: 'Quiet Log',
    suppress: 'Suppressed'
  };

  const state = {
    view: 'live',
    layout: 'focus',
    mode: 'demo',
    siteName: 'My Property',
    slideshow: {
      autoStart: false,
      defaultDurationSec: 12,
      pauseOnInteract: true,
      autoSwitchOnDetect: true,
      allLiveOnDetect: true,
      detectTrigger: 'full_alarm',
      detectHoldSec: 20,
      fastPrewarm: true,
      waitForFirstFrame: true,
      prewarmLeadSec: 9,
      warmStandbySec: 18,
      maxWaitLoadSec: 30,
      autoHdOnDetect: true,
      batteryAwareRotation: true
    },
    notifications: { soundEnabled: true, webhookUrl: '', webhookFormat: 'json', aiWorkerUrl: 'http://127.0.0.1:8000' },
    nvr: { host: '', port: 554, httpPort: 80, bubblePort: 34567, username: 'admin', hasPassword: false, protocol: 'rtsp', channels: 4 },
    cameras: [],
    identities: [],
    schedules: [],
    lighting: { lights: [], scenes: [], active: null },
    go2rtc: { connected: false },
    aiWorker: { connected: false },
    snapshots: [],
    events: [],
    selectedCameraId: null,
    activeSnapshotFilter: 'all',
    activeEventFilter: 'all',
    activeIdentityFilter: 'all',

    // Slideshow rotation runtime
    rotationPlaying: false,
    rotationCycleIndex: 0,
    rotationElapsedMs: 0,
    rotationDurationMs: 12000,
    rotationTimer: null,
    rotationPausedByInteract: false,
    rotationPausedByDetection: false,
    rotationHoldUntil: 0,
    rotationWaitingFirstFrame: false,
    rotationLoadStartMs: 0,
    rotationPrewarmedCamId: '',
    autoAllLiveActive: false,
    preDetectLayout: null,
    lastInteractAt: 0,

    // Interactive overlays
    tagDrawMode: false,
    pendingTag: null, // { eventId, cameraId, cropDataUrl, bbox, category, sourceText }
    activeAlarmEvent: null,
    overlayByCamera: {}, // cameraId -> latest detection event for bounding box overlay

    qualityOverrides: {},
    hdBoostByCam: {},   // cameraId -> expiresAtMs (ONLY cameras with active detection jump to HD!)
    hdBoostTimers: {},  // cameraId -> timeoutId
    nightOverrides: {},
    zoomLevels: {},
    activePlayers: new Map(),
    lightboxSnapshot: null,
    clockTimer: null,
    sse: null
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function toast(message, type = 'info') {
    const stack = $('#toast-stack');
    const el = document.createElement('div');
    el.className = `toast${type === 'error' ? ' error' : ''}`;
    el.textContent = message;
    stack.appendChild(el);
    setTimeout(() => el.remove(), 3600);
  }

  async function api(url, options = {}) {
    const init = { method: options.method || 'GET', headers: { ...(options.headers || {}) } };
    if (options.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    const res = await fetch(url, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status})`);
    return data;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatClock(date = new Date()) {
    return date.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function formatStamp(date = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  function formatRelative(iso) {
    const diffSec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
    if (diffSec < 60) return `${diffSec}s ago`;
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    return new Date(iso).toLocaleDateString();
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function enabledCameras() {
    return state.cameras.filter((c) => c.enabled !== false);
  }

  function getCameraById(id) {
    return state.cameras.find((c) => c.id === id) || null;
  }

  function isCamHdBoosted(camId) {
    return Boolean(camId && (state.hdBoostByCam[camId] || 0) > Date.now());
  }

  function boostCameraHdForDetection(camId, holdSec = 20) {
    if (!camId || state.slideshow.autoHdOnDetect === false) return false;
    const wasBoosted = isCamHdBoosted(camId);
    const ms = Math.max(5, Math.min(300, Number(holdSec) || 20)) * 1000;
    state.hdBoostByCam[camId] = Date.now() + ms;
    if (state.hdBoostTimers[camId]) clearTimeout(state.hdBoostTimers[camId]);
    state.hdBoostTimers[camId] = setTimeout(() => {
      delete state.hdBoostTimers[camId];
      delete state.hdBoostByCam[camId];
      if (state.view === 'live') renderLiveGrid();
    }, ms + 250);
    return !wasBoosted;
  }

  function clearAllHdBoosts() {
    for (const id of Object.keys(state.hdBoostTimers)) {
      clearTimeout(state.hdBoostTimers[id]);
    }
    state.hdBoostTimers = {};
    state.hdBoostByCam = {};
  }

  function cameraQuality(cam) {
    if (state.qualityOverrides[cam.id]) return state.qualityOverrides[cam.id];
    if (state.slideshow.autoHdOnDetect !== false) {
      return isCamHdBoosted(cam.id) ? 'main' : 'sub';
    }
    return cam.preferredQuality || 'main';
  }

  function cameraNight(cam) {
    return state.nightOverrides[cam.id] !== undefined ? state.nightOverrides[cam.id] : Boolean(cam.nightVision);
  }

  function cameraZoom(cam) {
    return state.zoomLevels[cam.id] || 1;
  }

  function cameraRotation(cam) {
    return {
      enabled: cam.rotation?.enabled !== false,
      durationSec: Math.max(3, Math.min(180, Number(cam.rotation?.durationSec) || state.slideshow.defaultDurationSec || 12)),
      frequency: Math.max(1, Math.min(10, Number(cam.rotation?.frequency) || 1))
    };
  }

  function playAlarmChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      [0, 0.22].forEach((offset, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = idx === 0 ? 880 : 660;
        gain.gain.setValueAtTime(0.0001, ctx.currentTime + offset);
        gain.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + offset + 0.2);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + offset);
        osc.stop(ctx.currentTime + offset + 0.22);
      });
    } catch { /* autoplay policy */ }
  }

  function markInteraction() {
    state.lastInteractAt = Date.now();
  }

  // ---------- Battery-Aware Rotation Throttle ----------
  function computeBatteryThrottle(cam, allCams = null) {
    const pct = (cam && cam.batteryPct !== null && cam.batteryPct !== undefined && cam.batteryPct !== '')
      ? Math.max(0, Math.min(100, Number(cam.batteryPct)))
      : null;
    if (pct === null || !Number.isFinite(pct)) {
      return { pct: null, level: 'unknown', icon: '', freqMult: 1, durMult: 1, skipPrewarm: false, reason: 'Click to enter battery %' };
    }
    if (state.slideshow.batteryAwareRotation === false) {
      return { pct, level: 'normal', icon: '', freqMult: 1, durMult: 1, skipPrewarm: false, reason: `Battery ${pct}% (throttling off)` };
    }
    const pool = (allCams || enabledCameras()).map((c) => c.batteryPct).filter((v) => typeof v === 'number' && Number.isFinite(v));
    const maxPct = pool.length ? Math.max(...pool) : pct;
    const drop = Math.max(0, maxPct - pct);
    if (pct < 15) {
      return { pct, level: 'critical', icon: '🐢', freqMult: 4, durMult: 0.4, skipPrewarm: true, reason: `Critical ${pct}% — every 4th cycle, -60% time, pre-warm skipped` };
    }
    if (drop >= 30 || pct < 30) {
      return { pct, level: 'low', icon: '🐢', freqMult: 3, durMult: 0.55, skipPrewarm: true, reason: `Low (${pct}% vs ${maxPct}% best) — every 3rd cycle, -45% time, pre-warm skipped` };
    }
    if (drop >= 15 || pct < 50) {
      return { pct, level: 'conserving', icon: '🍃', freqMult: 2, durMult: 0.75, skipPrewarm: false, reason: `Saving (${pct}% vs ${maxPct}% best) — every 2nd cycle, -25% time` };
    }
    return { pct, level: 'normal', icon: '', freqMult: 1, durMult: 1, skipPrewarm: false, reason: `Battery ${pct}% (normal rotation)` };
  }

  // ---------- Weighted Slideshow Rotation ----------
  function buildRotationQueue(cams, maxSteps = 24) {
    const eligible = cams.filter((c) => cameraRotation(c).enabled);
    if (eligible.length === 0) return cams.slice(0, 1);
    const queue = [];
    for (let cycle = 1; queue.length < maxSteps && cycle <= 16; cycle += 1) {
      let added = false;
      for (const cam of eligible) {
        const rot = cameraRotation(cam);
        const bt = computeBatteryThrottle(cam, eligible);
        const effFreq = Math.max(1, rot.frequency * bt.freqMult);
        const effDur = Math.max(4, Math.round(rot.durationSec * bt.durMult));
        if ((cycle - 1) % effFreq === 0) {
          queue.push({ id: cam.id, name: cam.name, durationSec: effDur, throttled: bt.freqMult > 1 });
          added = true;
          if (queue.length >= maxSteps) break;
        }
      }
      if (!added) break;
    }
    return queue.length ? queue : eligible.map((c) => ({ id: c.id, name: c.name, durationSec: cameraRotation(c).durationSec }));
  }

  function syncCurrentRotationDuration() {
    const cam = getCameraById(state.selectedCameraId);
    const baseSec = cam ? cameraRotation(cam).durationSec : (state.slideshow.defaultDurationSec || 12);
    const bt = cam ? computeBatteryThrottle(cam) : { durMult: 1 };
    const sec = Math.max(4, Math.round(baseSec * bt.durMult));
    state.rotationDurationMs = sec * 1000;
    state.rotationElapsedMs = 0;
    updateRotationProgressUi();
  }

  function updateRotationProgressUi() {
    const fill = $('.slide-progress-fill');
    const countdown = $('#patrol-countdown');
    if (!state.rotationPlaying) {
      if (fill) fill.style.width = '0%';
      if (countdown) countdown.hidden = true;
      return;
    }
    const pct = Math.min(100, (state.rotationElapsedMs / Math.max(1000, state.rotationDurationMs)) * 100);
    const remainSec = Math.max(0, Math.ceil((state.rotationDurationMs - state.rotationElapsedMs) / 1000));
    if (fill) fill.style.width = `${pct.toFixed(1)}%`;
    if (countdown) {
      countdown.hidden = false;
      if (state.rotationPausedByDetection) {
        const holdSec = Math.max(0, Math.ceil((state.rotationHoldUntil - Date.now()) / 1000));
        countdown.textContent = `Alert ${holdSec}s`;
      } else if (state.rotationWaitingFirstFrame && state.mode === 'live') {
        const waitedSec = Math.max(0, Math.round((Date.now() - state.rotationLoadStartMs) / 1000));
        countdown.textContent = `Waking ${waitedSec}s`;
      } else {
        countdown.textContent = state.rotationPausedByInteract ? 'Paused' : `${remainSec}s`;
      }
    }
  }

  function peekNextRotationCamera() {
    const cams = enabledCameras();
    if (cams.length < 2) return null;
    const queue = buildRotationQueue(cams, Math.max(12, cams.length * 4));
    if (queue.length < 2) return null;
    return queue[(state.rotationCycleIndex + 1) % queue.length] || null;
  }

  function advanceSlide(delta = 1) {
    const cams = enabledCameras();
    if (cams.length < 2) return;
    const queue = buildRotationQueue(cams, Math.max(12, cams.length * 4));
    if (queue.length === 0) return;

    state.rotationHoldUntil = 0;
    state.rotationPausedByDetection = false;
    state.rotationCycleIndex = (state.rotationCycleIndex + delta + queue.length) % queue.length;
    const next = queue[state.rotationCycleIndex];
    state.selectedCameraId = next.id;
    state.rotationPrewarmedCamId = '';
    state.rotationLoadStartMs = Date.now();
    state.rotationWaitingFirstFrame = state.mode === 'live' && state.slideshow.waitForFirstFrame !== false;
    syncCurrentRotationDuration();
    renderLiveGrid();
  }

  document.addEventListener('esee:live-frame', (ev) => {
    const camId = ev?.detail?.cameraId;
    if (camId && camId === state.selectedCameraId && state.rotationWaitingFirstFrame) {
      state.rotationWaitingFirstFrame = false;
      updateRotationProgressUi();
    }
  });

  function startRotation() {
    state.rotationPlaying = true;
    state.rotationPrewarmedCamId = '';
    state.rotationLoadStartMs = Date.now();
    state.rotationWaitingFirstFrame = state.mode === 'live' && state.slideshow.waitForFirstFrame !== false;
    if (state.layout !== 'focus' && state.layout !== '1x1') state.layout = 'focus';
    syncCurrentRotationDuration();
    if (state.rotationTimer) clearInterval(state.rotationTimer);
    state.rotationTimer = setInterval(() => {
      if (!state.rotationPlaying || state.view !== 'live') return;
      const holding = state.slideshow.autoSwitchOnDetect !== false && Date.now() < state.rotationHoldUntil;
      state.rotationPausedByDetection = holding;
      const busy = state.tagDrawMode || !$('#tag-modal').hidden || !$('#rotation-modal').hidden || (state.slideshow.pauseOnInteract && Date.now() - state.lastInteractAt < 4000);
      state.rotationPausedByInteract = busy;
      if (holding || busy) {
        updateRotationProgressUi();
        return;
      }
      // Wait for first live frame before burning the viewing countdown (safety cap skips truly offline cameras)
      if (state.rotationWaitingFirstFrame && state.mode === 'live' && state.slideshow.waitForFirstFrame !== false) {
        const maxWaitMs = Math.max(10, Math.min(60, Number(state.slideshow.maxWaitLoadSec) || 30)) * 1000;
        if (Date.now() - state.rotationLoadStartMs < maxWaitMs) {
          updateRotationProgressUi();
          return;
        }
        state.rotationWaitingFirstFrame = false;
      }
      state.rotationElapsedMs += 200;
      const remainMs = state.rotationDurationMs - state.rotationElapsedMs;
      // Lookahead pre-warm the NEXT camera before switching so handoff is near-instant!
      if (state.mode === 'live' && state.slideshow.fastPrewarm !== false) {
        const leadMs = Math.max(4, Math.min(25, Number(state.slideshow.prewarmLeadSec) || 9)) * 1000;
        if (remainMs <= leadMs && remainMs > 400) {
          const upcoming = peekNextRotationCamera();
          const upCam = upcoming ? getCameraById(upcoming.id) : null;
          if (upcoming && upcoming.id !== state.selectedCameraId && state.rotationPrewarmedCamId !== upcoming.id) {
            state.rotationPrewarmedCamId = upcoming.id;
            if (!upCam || !computeBatteryThrottle(upCam).skipPrewarm) {
              const warmStream = cameraQuality(upcoming) === 'sub' ? 1 : 0;
              fetch('/api/fastload/warmup', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ cameraId: upcoming.id, stream: warmStream, holdSec: Math.round(leadMs / 1000) + 8 })
              }).catch(() => {});
            }
          }
        }
      }
      if (state.rotationElapsedMs >= state.rotationDurationMs) {
        advanceSlide(1);
      } else {
        updateRotationProgressUi();
      }
    }, 200);
    renderHeader();
    renderLiveGrid();
  }

  function stopRotation() {
    state.rotationPlaying = false;
    state.rotationPausedByInteract = false;
    state.rotationPausedByDetection = false;
    state.rotationWaitingFirstFrame = false;
    state.rotationPrewarmedCamId = '';
    state.rotationHoldUntil = 0;
    if (state.rotationTimer) {
      clearInterval(state.rotationTimer);
      state.rotationTimer = null;
    }
    updateRotationProgressUi();
    renderHeader();
  }

  // ---------- Stream Player ----------
  function stopAllPlayers() {
    for (const player of state.activePlayers.values()) {
      try { player.stop(); } catch { /* ignore */ }
    }
    state.activePlayers.clear();
  }

  function attachStreamPlayer(cam, mediaWrap, fallbackEl) {
    const quality = cameraQuality(cam);
    const streamName = quality === 'sub' ? cam.subStreamName : cam.mainStreamName;

    if (state.mode === 'demo') {
      fallbackEl.hidden = true;
      const img = document.createElement('img');
      img.className = 'cam-media';
      img.src = cam.demoImage || '/demo/driveway.jpg';
      img.alt = cam.name;
      img.draggable = false;
      mediaWrap.replaceChildren(img);
      applyZoomTransform(cam.id, img);
      return { stop() {} };
    }

    let stopped = false;
    let pc = null;
    let ws = null;
    let pollTimer = null;

    const showFallback = (msg) => {
      if (stopped) return;
      fallbackEl.innerHTML = `<strong>${escapeHtml(cam.name)}</strong><span>${escapeHtml(msg)}</span>`;
      fallbackEl.hidden = false;
    };

    const startSnapshotPolling = () => {
      if (stopped) return;
      const img = document.createElement('img');
      img.className = 'cam-media';
      img.alt = cam.name;
      mediaWrap.replaceChildren(img);
      applyZoomTransform(cam.id, img);
      let failures = 0;
      const tick = () => {
        if (stopped) return;
        const src = `/api/cameras/${encodeURIComponent(cam.id)}/frame?q=${quality}&t=${Date.now()}`;
        const probe = new Image();
        probe.onload = () => {
          if (stopped) return;
          failures = 0;
          img.src = src;
          fallbackEl.hidden = true;
          document.dispatchEvent(new CustomEvent('esee:live-frame', { detail: { cameraId: cam.id } }));
          pollTimer = setTimeout(tick, 1200);
        };
        probe.onerror = () => {
          if (stopped) return;
          failures += 1;
          if (failures >= 2) {
            showFallback(state.go2rtc.connected
              ? `No video from ${streamName}. Check NVR IP/credentials.`
              : 'go2rtc gateway offline. Run with Docker Compose or switch to Demo Mode.');
          }
          pollTimer = setTimeout(tick, Math.min(5000, 1500 * failures));
        };
        probe.src = src;
      };
      tick();
    };

      const loadStartMs = Date.now();
      const reportLoad = (transport) => {
        const ms = Date.now() - loadStartMs;
        try {
          const cache = JSON.parse(localStorage.getItem('ae_fast_transport_v1') || '{}');
          cache[cam.id] = transport;
          localStorage.setItem('ae_fast_transport_v1', JSON.stringify(cache));
        } catch { /* ignore */ }
        fetch('/api/fastload/report-load', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cameraId: cam.id, loadMs: ms, transport })
        }).catch(() => {});
      };

      let diagTimer = null;
      let streamTimeoutTimer = null;
      let frameArrived = false;
      let activeAbort = null;
      let currentTransport = '';

      const clearStreamTimers = () => {
        if (diagTimer) { clearInterval(diagTimer); diagTimer = null; }
        if (streamTimeoutTimer) { clearTimeout(streamTimeoutTimer); streamTimeoutTimer = null; }
        if (activeAbort) { try { activeAbort.abort(); } catch { /* ignore */ } activeAbort = null; }
      };

      const renderDiagOverlay = async () => {
        if (stopped || frameArrived) return;
        const altQ = quality === 'sub' ? 'main' : 'sub';
        const altLabel = altQ === 'main' ? 'Try HD (main)' : 'Try SD (sub)';
        let detail = `Trying ${currentTransport || 'stream'} on ${streamName}…`;
        if (cam.protocol === 'kp2p') {
          try {
            const st = await fetch('/api/kp2p/status', { cache: 'no-store' }).then((r) => r.json());
            const chNum = Number(cam.channel) || 0;
            const sess = (st.active || []).find((x) => x.channel === chNum);
            if (!st.hasPassword) {
              detail = 'KP2P password missing (Setup → save Hub password).';
            } else if (st.ffmpeg && !st.ffmpeg.available) {
              detail = 'ffmpeg not found — re-run INSTALL-AUNTIES-EYES.bat.';
            } else if (sess) {
              const errTxt = sess.lastError ? ` • ${sess.lastError}` : '';
              detail = `CH${chNum + 1} s${sess.stream} (${sess.codec || 'pending'}) in=${Math.round((sess.bytesIn || 0) / 1024)}KB out=${Math.round((sess.bytes || 0) / 1024)}KB${errTxt}`;
            } else if (st.recentErrors && st.recentErrors.length) {
              detail = `Last error: ${st.recentErrors[0].message}`;
            } else {
              detail = `No active KP2P session yet for CH${chNum + 1} (${currentTransport || 'starting'}).`;
            }
          } catch { /* ignore */ }
        }
        if (stopped || frameArrived) return;
        fallbackEl.hidden = false;
        fallbackEl.innerHTML =
          `<div style="text-align:center;max-width:92%;display:flex;flex-direction:column;gap:8px;align-items:center">` +
          `<strong>${escapeHtml(cam.name)}</strong>` +
          `<div style="font-size:12px;opacity:.85;word-break:break-word">${escapeHtml(detail)}</div>` +
          `<div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin-top:4px">` +
          `<button type="button" class="btn btn-sm btn-primary" data-diag-q="${altQ}">${altLabel}</button>` +
          `<button type="button" class="btn btn-sm" data-diag-retry="1">Retry</button>` +
          `</div></div>`;
        const qBtn = fallbackEl.querySelector('[data-diag-q]');
        if (qBtn) {
          qBtn.onclick = (e) => {
            e.stopPropagation();
            state.qualityOverrides[cam.id] = altQ;
            if (state.view === 'live') renderLiveGrid();
          };
        }
        const rBtn = fallbackEl.querySelector('[data-diag-retry]');
        if (rBtn) {
          rBtn.onclick = (e) => {
            e.stopPropagation();
            if (state.view === 'live') renderLiveGrid();
          };
        }
      };

      const startDiagLoop = () => {
        if (diagTimer) return;
        setTimeout(() => { if (!stopped && !frameArrived) renderDiagOverlay(); }, 5000);
        diagTimer = setInterval(() => { if (!stopped && !frameArrived) renderDiagOverlay(); }, 5000);
      };

      const markFrameReady = (transport) => {
        if (stopped) return;
        frameArrived = true;
        clearStreamTimers();
        fallbackEl.hidden = true;
        reportLoad(transport);
        document.dispatchEvent(new CustomEvent('esee:live-frame', { detail: { cameraId: cam.id } }));
      };

      const startMseFallback = () => {
        if (stopped || !('MediaSource' in window)) return startSnapshotPolling();
        if (ws) { try { ws.close(); } catch { /* ignore */ } ws = null; }
        if (streamTimeoutTimer) { clearTimeout(streamTimeoutTimer); streamTimeoutTimer = null; }
        currentTransport = 'MSE';
        const video = document.createElement('video');
        video.className = 'cam-media';
        video.autoplay = true;
        video.muted = true;
        video.playsInline = true;
        video.addEventListener('loadeddata', () => markFrameReady('mse'));
        video.addEventListener('playing', () => markFrameReady('mse'));
        mediaWrap.replaceChildren(video);
        applyZoomTransform(cam.id, video);

        const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        try {
          ws = new WebSocket(`${wsProto}//${location.host}/go2rtc/api/ws?src=${encodeURIComponent(streamName)}`);
        } catch {
          return startSnapshotPolling();
        }
        ws.binaryType = 'arraybuffer';
        let ms;
        let sb;
        const queue = [];
        const flush = () => {
          if (sb && !sb.updating && queue.length) {
            try { sb.appendBuffer(queue.shift()); } catch { /* ignore */ }
          }
        };
        const codecs = ['avc1.640029', 'avc1.4D4029', 'avc1.42E01E'];
        if (MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L120.90"')) {
          codecs.unshift('hvc1.1.6.L120.90');
        }
        if (MediaSource.isTypeSupported('video/mp4; codecs="hev1.1.6.L120.90"')) {
          codecs.unshift('hev1.1.6.L120.90');
        }
        codecs.push('mp4a.40.2');

        streamTimeoutTimer = setTimeout(() => {
          if (!stopped && !frameArrived) {
            renderDiagOverlay();
            if (!sb) {
              try { ws.close(); } catch { /* ignore */ }
              startSnapshotPolling();
            }
          }
        }, 12000);

        ws.onopen = () => {
          ms = new MediaSource();
          video.src = URL.createObjectURL(ms);
          ms.addEventListener('sourceopen', () => {
            if (stopped) return;
            ws.send(JSON.stringify({ type: 'mse', value: codecs.join(',') }));
          });
        };
        ws.onmessage = (ev) => {
          if (stopped) return;
          if (typeof ev.data === 'string') {
            try {
              const msg = JSON.parse(ev.data);
              if (msg.type === 'mse' && ms && ms.readyState === 'open' && !sb) {
                sb = ms.addSourceBuffer(msg.value);
                sb.mode = 'segments';
                sb.addEventListener('updateend', flush);
              }
            } catch { /* ignore */ }
          } else {
            queue.push(new Uint8Array(ev.data));
            flush();
          }
        };
        ws.onerror = () => { if (!stopped && !frameArrived) startSnapshotPolling(); };
        ws.onclose = () => { if (!stopped && !frameArrived) startSnapshotPolling(); };
      };

      const startWebRtc = async () => {
        if (!state.go2rtc.connected || typeof RTCPeerConnection === 'undefined') return startSnapshotPolling();
        currentTransport = 'WebRTC';
        const video = document.createElement('video');
        video.className = 'cam-media';
        video.autoplay = true;
        video.muted = !cam.audioEnabled;
        video.playsInline = true;
        video.addEventListener('loadeddata', () => markFrameReady('webrtc'));
        video.addEventListener('playing', () => markFrameReady('webrtc'));
        mediaWrap.replaceChildren(video);
        applyZoomTransform(cam.id, video);

        let fellBack = false;
        const fallbackToMse = () => {
          if (stopped || frameArrived || fellBack) return;
          fellBack = true;
          if (streamTimeoutTimer) { clearTimeout(streamTimeoutTimer); streamTimeoutTimer = null; }
          if (activeAbort) { try { activeAbort.abort(); } catch { /* ignore */ } activeAbort = null; }
          if (pc) { try { pc.close(); } catch { /* ignore */ } pc = null; }
          startMseFallback();
        };

        pc = new RTCPeerConnection({ iceServers: [] });
        pc.addTransceiver('video', { direction: 'recvonly' });
        if (cam.audioEnabled) pc.addTransceiver('audio', { direction: 'recvonly' });
        pc.ontrack = (ev) => {
          if (stopped) return;
          if (!video.srcObject) video.srcObject = ev.streams[0];
        };
        pc.onconnectionstatechange = () => {
          if (!stopped && pc && (pc.connectionState === 'failed' || pc.connectionState === 'disconnected')) {
            fallbackToMse();
          }
        };

        streamTimeoutTimer = setTimeout(fallbackToMse, 9000);
        try {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          activeAbort = new AbortController();
          const res = await fetch(`/go2rtc/api/webrtc?src=${encodeURIComponent(streamName)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/sdp' },
            body: offer.sdp,
            signal: activeAbort.signal
          });
          activeAbort = null;
          if (!res.ok) throw new Error(`WebRTC HTTP ${res.status}`);
          const answerSdp = await res.text();
          if (stopped || fellBack) return;
          await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
        } catch {
          fallbackToMse();
        }
      };

      showFallback('Connecting to stream…');
      startDiagLoop();
      let preferred = 'webrtc';
      try {
        const cache = JSON.parse(localStorage.getItem('ae_fast_transport_v1') || '{}');
        if (cache[cam.id] === 'mse') preferred = 'mse';
      } catch { /* ignore */ }
      if (preferred === 'mse' && state.go2rtc.connected) startMseFallback();
      else startWebRtc();

    return {
      stop() {
        stopped = true;
        clearStreamTimers();
        if (pollTimer) clearTimeout(pollTimer);
        if (ws) { try { ws.close(); } catch { /* ignore */ } }
        if (pc) { try { pc.close(); } catch { /* ignore */ } }
      }
    };
  }

  function applyZoomTransform(camId, mediaEl) {
    if (!mediaEl) {
      const tile = $(`.cam-tile[data-cam-id="${camId}"]`);
      mediaEl = tile ? $('.cam-media', tile) : null;
    }
    if (!mediaEl) return;
    const z = state.zoomLevels[camId] || 1;
    mediaEl.style.transform = z > 1 ? `scale(${z.toFixed(2)})` : '';
  }

  // ---------- Crop Helper ----------
  function cropFromCameraMedia(cam, bbox) {
    const tile = $(`.cam-tile[data-cam-id="${cam.id}"]`);
    const media = tile ? $('.cam-media', tile) : null;
    if (!media) return null;
    const natW = media.videoWidth || media.naturalWidth || 0;
    const natH = media.videoHeight || media.naturalHeight || 0;
    if (!natW || !natH) return null;

    const sx = Math.max(0, Math.round(bbox.x * natW));
    const sy = Math.max(0, Math.round(bbox.y * natH));
    const sw = Math.max(16, Math.min(natW - sx, Math.round(bbox.w * natW)));
    const sh = Math.max(16, Math.min(natH - sy, Math.round(bbox.h * natH)));

    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 360 / Math.max(sw, sh));
    canvas.width = Math.max(64, Math.round(sw * scale));
    canvas.height = Math.max(64, Math.round(sh * scale));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(media, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.88);
  }

  // ---------- Rendering ----------
  function renderHeader() {
    $('#site-name-label').textContent = state.siteName;
    $('#snapshot-count').textContent = String(state.snapshots.length);
    $('#identities-count').textContent = String(state.identities.length);
    $('#schedules-active-count').textContent = String(state.schedules.filter((s) => s.activeNow).length);

    const isLive = state.mode === 'live';
    $('#mode-dot').className = `status-dot ${isLive ? (state.go2rtc.connected ? 'live' : 'offline') : ''}`;
    $('#mode-label').textContent = isLive ? 'Live' : 'Demo';
    $('#footer-mode-note').textContent = isLive
      ? (state.go2rtc.connected ? `Live via go2rtc (${state.nvr.host || 'custom URLs'})` : 'Live mode — go2rtc gateway offline')
      : 'Demo Mode — click Setup to connect your EseeCloud cameras';

    const cams = enabledCameras();
    $('#camera-summary').textContent = `${cams.length} camera${cams.length === 1 ? '' : 's'}`;

    $$('.layout-btn').forEach((btn) => btn.classList.toggle('active', btn.dataset.layout === state.layout));
    $$('.nav-tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.view === state.view));
    $$('.view-section').forEach((sec) => sec.classList.toggle('active', sec.id === `view-${state.view}`));

    $('#layout-switcher').style.display = state.view === 'live' ? 'flex' : 'none';
    $('#btn-patrol').classList.toggle('active', state.rotationPlaying);
    $('#patrol-icon').textContent = state.rotationPlaying ? '⏸' : '▶';
    $('#patrol-btn-label').textContent = state.rotationPlaying ? 'Pause' : 'Rotate';
    const battBadge = $('#patrol-batt-badge');
    if (battBadge) {
      const cams = enabledCameras();
      const throttled = cams
        .map((c) => ({ cam: c, bt: computeBatteryThrottle(c, cams) }))
        .filter((x) => x.bt.freqMult > 1);
      if (throttled.length > 0) {
        const worst = throttled.some((x) => x.bt.level === 'critical')
          ? 'critical'
          : (throttled.some((x) => x.bt.level === 'low') ? 'low' : 'conserving');
        const icon = worst === 'conserving' ? '🍃' : '🐢';
        battBadge.hidden = false;
        battBadge.className = `batt-rot-badge ${worst}`;
        battBadge.textContent = `${icon} ${throttled.length} Saving`;
        battBadge.title = throttled.map((x) => `${x.cam.name}: ${x.bt.reason}`).join('\n');
      } else {
        battBadge.hidden = true;
      }
    }
    $('#btn-tag-region').classList.toggle('active', state.tagDrawMode);
    $('#btn-tag-region').textContent = state.tagDrawMode ? 'Drawing… (Esc)' : 'Tag region';
  }

  function renderLiveGrid() {
    stopAllPlayers();
    const grid = $('#camera-grid');
    const strip = $('#focus-strip');
    const inspector = $('#inspector-panel');
    const cams = enabledCameras();

    grid.className = `camera-grid layout-${state.layout}`;
    if (cams.length === 0) {
      grid.innerHTML = `<div class="empty-state"><p>No enabled cameras</p><span>Open <strong>Setup</strong> or click <strong>+ Camera</strong> to configure your EseeCloud system.</span></div>`;
      strip.hidden = true;
      inspector.hidden = true;
      return;
    }

    if (!state.selectedCameraId || !cams.some((c) => c.id === state.selectedCameraId)) {
      state.selectedCameraId = cams[0].id;
    }

    const isFocused = state.layout === 'focus' || state.layout === '1x1';
    const visibleCams = isFocused ? cams.filter((c) => c.id === state.selectedCameraId) : cams;

    grid.replaceChildren();
    for (const cam of visibleCams) {
      grid.appendChild(createCameraTile(cam, isFocused));
    }

    if (state.layout === 'focus' && cams.length > 1) {
      strip.hidden = false;
      strip.replaceChildren();
      for (const cam of cams) {
        const rot = cameraRotation(cam);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `strip-thumb${cam.id === state.selectedCameraId ? ' active' : ''}${cameraNight(cam) ? ' night-vision' : ''}`;
        btn.dataset.thumbId = cam.id;
        const lastUrl = cam.lastFrame?.url || `/api/cameras/${encodeURIComponent(cam.id)}/last-frame?t=${Date.now()}`;
        const src = state.mode === 'demo' ? (cam.demoImage || '/demo/driveway.jpg') : lastUrl;
        btn.innerHTML = `<img src="${escapeHtml(src)}" alt="${escapeHtml(cam.name)}" /><span class="strip-thumb-label">${escapeHtml(cam.name)} <span style="opacity:.65;font-size:10px">${rot.enabled ? `${rot.durationSec}s` : 'skip'}</span></span>`;
        btn.addEventListener('click', () => {
          state.selectedCameraId = cam.id;
          syncCurrentRotationDuration();
          renderLiveGrid();
        });
        strip.appendChild(btn);
      }
    } else {
      strip.hidden = true;
    }

    if (isFocused) {
      inspector.hidden = false;
      renderInspector(getCameraById(state.selectedCameraId));
    } else {
      inspector.hidden = true;
    }

    updateClocks();
    updateRotationProgressUi();
    document.dispatchEvent(new CustomEvent('esee:camera-rendered', {
      detail: {
        layout: state.layout,
        selectedCameraId: state.selectedCameraId,
        mode: state.mode,
        cameras: enabledCameras().map((c) => ({ id: c.id, name: c.name, channel: c.channel, demoImage: c.demoImage, lastFrame: c.lastFrame, protocol: c.protocol, location: c.location }))
      }
    }));
  }

  function createCameraTile(cam, isMainFocus = false) {
    const quality = cameraQuality(cam);
    const night = cameraNight(cam);
    const bt = computeBatteryThrottle(cam);
    const tile = document.createElement('article');
    tile.className = `cam-tile${night ? ' night-vision' : ''}${state.mode === 'demo' ? ' demo-breathing' : ''}${cam.id === state.selectedCameraId ? ' selected' : ''}`;
    tile.dataset.camId = cam.id;
    tile.tabIndex = 0;

    tile.innerHTML = `
      <div class="cam-osd-top">
        <div class="cam-id-badge">
          <span class="status-dot ${state.mode === 'demo' || state.go2rtc.connected ? 'live' : 'offline'}"></span>
          <span class="cam-name">${escapeHtml(cam.name)}</span>
          <span class="cam-ch">CH${Number(cam.channel) + 1}</span>
        </div>
        <div class="cam-osd-right">
          <button type="button" class="batt-chip ${bt.level}" data-act="battery" title="${escapeHtml(bt.reason)} — click to update %">🔋${bt.pct !== null ? ` ${bt.pct}%` : ' --'}${bt.icon ? ` ${bt.icon}` : ''}</button>
          <span class="osd-rec"><span class="rec-dot"></span>REC</span>
          <span class="osd-pill"${isCamHdBoosted(cam.id) && quality === 'main' ? ' style="background:rgba(245,158,11,0.28);border-color:#f59e0b;color:#fde68a"' : ''}>${quality === 'main' ? (isCamHdBoosted(cam.id) ? 'HD·DET' : 'HD') : 'SD'}</span>
          <span class="osd-clock" data-clock></span>
        </div>
      </div>
      <div class="cam-stage">
        <div class="cam-media-wrap"></div>
        <div class="cam-overlay-layer${state.tagDrawMode && isMainFocus ? ' draw-mode' : ''}"></div>
        <div class="cam-fallback" hidden></div>
        <div class="cam-toolbar">
        <span class="cam-meta-bottom">${escapeHtml(cam.demoResolution || '1920x1080')} · ${escapeHtml(cam.demoCodec || 'H.264')} · ${escapeHtml(String(cam.protocol || 'rtsp').toUpperCase())}</span>
        <div class="cam-actions">
          <button class="tile-btn" data-act="quality" type="button" title="Toggle HD/SD">${quality === 'main' ? 'HD' : 'SD'}</button>
          <button class="tile-btn${night ? ' active' : ''}" data-act="night" type="button" title="Toggle IR Night Filter">IR</button>
          <button class="tile-btn" data-act="snapshot" type="button" title="Snapshot (S)">
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
          </button>
          <button class="tile-btn" data-act="edit" type="button" title="Edit camera">
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>
          </button>
          <button class="tile-btn" data-act="focus" type="button" title="Focus / Grid">
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
          </button>
        </div>
      </div>
      ${isMainFocus ? '<div class="slide-progress-track"><div class="slide-progress-fill"></div></div>' : ''}
      <div class="cam-snapshot-flash"></div>
      </div>
    `;

    const mediaWrap = $('.cam-media-wrap', tile);
    const fallbackEl = $('.cam-fallback', tile);
    const overlay = $('.cam-overlay-layer', tile);
    const player = attachStreamPlayer(cam, mediaWrap, fallbackEl);
    state.activePlayers.set(cam.id, player);

    // Draw existing detection bounding box overlay if any
    const det = state.overlayByCamera[cam.id];
    if (det && det.bbox) {
      const box = document.createElement('button');
      box.type = 'button';
      const cls = !det.identityId ? 'unknown' : (det.category === 'pet' ? 'pet' : (det.category === 'vehicle' ? 'vehicle' : ''));
      box.className = `det-box ${cls}`;
      box.style.left = `${det.bbox.x * 100}%`;
      box.style.top = `${det.bbox.y * 100}%`;
      box.style.width = `${det.bbox.w * 100}%`;
      box.style.height = `${det.bbox.h * 100}%`;
      const lbl = `${det.label || det.category}${det.confidence ? ` ${Math.round(det.confidence * 100)}%` : ''}`;
      box.innerHTML = `<span class="det-label">${escapeHtml(lbl)} · Click to tag</span>`;
      box.addEventListener('click', (e) => {
        e.stopPropagation();
        openTagModal({
          eventId: det.id,
          cameraId: cam.id,
          bbox: det.bbox,
          category: det.category || 'person',
          cropDataUrl: det.cropUrl ? null : cropFromCameraMedia(cam, det.bbox),
          existingCropUrl: det.cropUrl,
          sourceText: `${cam.name} · ${lbl}`
        });
      });
      overlay.appendChild(box);
    }

    // Drag-to-tag drawing on main focus window
    if (isMainFocus && state.tagDrawMode) {
      let startX = 0;
      let startY = 0;
      let draft = null;
      overlay.addEventListener('pointerdown', (e) => {
        if (e.target.closest('.det-box')) return;
        const rect = overlay.getBoundingClientRect();
        startX = (e.clientX - rect.left) / rect.width;
        startY = (e.clientY - rect.top) / rect.height;
        draft = document.createElement('div');
        draft.className = 'det-box draw-preview';
        overlay.appendChild(draft);
        overlay.setPointerCapture(e.pointerId);
      });
      overlay.addEventListener('pointermove', (e) => {
        if (!draft) return;
        const rect = overlay.getBoundingClientRect();
        const curX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const curY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
        draft.style.left = `${Math.min(startX, curX) * 100}%`;
        draft.style.top = `${Math.min(startY, curY) * 100}%`;
        draft.style.width = `${Math.abs(curX - startX) * 100}%`;
        draft.style.height = `${Math.abs(curY - startY) * 100}%`;
      });
      overlay.addEventListener('pointerup', (e) => {
        if (!draft) return;
        const rect = overlay.getBoundingClientRect();
        const endX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const endY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
        const bbox = {
          x: Math.min(startX, endX),
          y: Math.min(startY, endY),
          w: Math.abs(endX - startX),
          h: Math.abs(endY - startY)
        };
        draft.remove();
        draft = null;
        if (bbox.w < 0.04 || bbox.h < 0.04) return;
        const cropDataUrl = cropFromCameraMedia(cam, bbox);
        state.tagDrawMode = false;
        renderHeader();
        overlay.classList.remove('draw-mode');
        openTagModal({
          eventId: null,
          cameraId: cam.id,
          bbox,
          category: 'person',
          cropDataUrl,
          sourceText: `Manual tag on ${cam.name}`
        });
      });
    }

    tile.addEventListener('dblclick', (e) => {
      if (state.tagDrawMode || e.target.closest('button')) return;
      state.selectedCameraId = cam.id;
      state.layout = state.layout === 'focus' ? '2x2' : 'focus';
      renderHeader();
      renderLiveGrid();
    });

    tile.addEventListener('click', (e) => {
      if (state.tagDrawMode) return;
      const btn = e.target.closest('[data-act]');
      if (!btn) {
        state.selectedCameraId = cam.id;
        markInteraction();
        $$('.cam-tile').forEach((t) => t.classList.toggle('selected', t.dataset.camId === cam.id));
        return;
      }
      e.stopPropagation();
      const act = btn.dataset.act;
      if (act === 'battery') {
        const cur = (cam.batteryPct !== null && cam.batteryPct !== undefined) ? String(cam.batteryPct) : '';
        const raw = prompt(`Set ${cam.name} battery % (0–100, or blank to clear).\nLower-battery cameras automatically appear less often during rotation!`, cur);
        if (raw === null) return;
        const clean = raw.trim();
        const val = clean === '' ? null : Math.max(0, Math.min(100, Math.round(Number(clean))));
        if (clean !== '' && !Number.isFinite(val)) return toast('Enter a number between 0 and 100', 'error');
        api(`/api/cameras/${encodeURIComponent(cam.id)}/battery`, { method: 'POST', body: { batteryPct: val, source: 'manual' } })
          .then((res) => {
            cam.batteryPct = res.batteryPct;
            cam.batteryUpdatedAt = res.batteryUpdatedAt;
            renderHeader();
            renderLiveGrid();
            const bt = computeBatteryThrottle(cam);
            toast(val === null ? `${cam.name}: battery cleared` : `${cam.name}: ${val}% (${bt.freqMult > 1 ? `rotation throttled 1/${bt.freqMult}` : 'normal rotation'})`);
          })
          .catch((err) => toast(err.message, 'error'));
        return;
      }
      if (act === 'focus') {
        state.selectedCameraId = cam.id;
        state.layout = (state.layout === 'focus' || state.layout === '1x1') ? '2x2' : 'focus';
        renderHeader();
        renderLiveGrid();
      } else if (act === 'quality') {
        const nextQ = cameraQuality(cam) === 'main' ? 'sub' : 'main';
        state.qualityOverrides[cam.id] = nextQ;
        if (nextQ === 'sub' && state.hdBoostTimers[cam.id]) {
          clearTimeout(state.hdBoostTimers[cam.id]);
          delete state.hdBoostTimers[cam.id];
          delete state.hdBoostByCam[cam.id];
        }
        renderLiveGrid();
      } else if (act === 'night') {
        state.nightOverrides[cam.id] = !cameraNight(cam);
        tile.classList.toggle('night-vision', state.nightOverrides[cam.id]);
        btn.classList.toggle('active', state.nightOverrides[cam.id]);
        const stripThumb = $(`.strip-thumb[data-thumb-id="${cam.id}"]`);
        if (stripThumb) stripThumb.classList.toggle('night-vision', state.nightOverrides[cam.id]);
        if (state.selectedCameraId === cam.id) renderInspector(cam);
      } else if (act === 'snapshot') {
        captureSnapshot(cam);
      } else if (act === 'edit') {
        openCameraModal(cam);
      }
    });

    return tile;
  }

  function renderInspector(cam) {
    if (!cam) return;
    const rot = cameraRotation(cam);
    $('#insp-title').textContent = cam.name;
    $('#insp-location').textContent = cam.location || `Channel ${Number(cam.channel) + 1}`;
    $('#insp-protocol').textContent = String(cam.protocol || 'rtsp').toUpperCase();
    $('#insp-channel').textContent = `CH ${Number(cam.channel) + 1}`;
    $('#insp-res').textContent = cameraQuality(cam) === 'sub' ? '640x360' : (cam.demoResolution || '1920x1080');
    $('#insp-codec').textContent = `${cam.demoCodec || 'H.264'} · ${cam.demoFps || 20} fps`;
    $('#insp-rotation').textContent = rot.enabled ? `${rot.durationSec}s · ${rot.frequency === 1 ? 'every' : `1/${rot.frequency}`} cycle` : 'Skipped';
    $('#insp-zoom-val').textContent = `${cameraZoom(cam).toFixed(1)}×`;
    $('#insp-url').textContent = (cameraQuality(cam) === 'sub' ? cam.maskedSubUrl : cam.maskedMainUrl) || 'Configure NVR IP to generate URL';
    $('#insp-quality-main').classList.toggle('active', cameraQuality(cam) === 'main');
    $('#insp-quality-sub').classList.toggle('active', cameraQuality(cam) === 'sub');
    $('#insp-night').classList.toggle('active', cameraNight(cam));
    $('#insp-ptz-block').style.display = cam.ptzEnabled ? 'flex' : 'none';
    $('#ptz-feedback').textContent = state.mode === 'demo' ? 'Simulated' : '';
  }

  // ---------- Identities View ----------
  function renderIdentities() {
    const grid = $('#identities-grid');
    $$('#identity-filters .filter-pill').forEach((b) => b.classList.toggle('active', b.dataset.cat === state.activeIdentityFilter));
    const list = state.activeIdentityFilter === 'all'
      ? state.identities
      : state.identities.filter((i) => i.category === state.activeIdentityFilter);

    if (list.length === 0) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><p>No identities in this category yet.</p><span>Click <strong>+ Add identity</strong> to preload photos of your kids, pets, or vehicles.</span></div>`;
      return;
    }

    const STATUS_LABELS = {
      ok: 'All Clear',
      watch: 'Watch',
      medical: 'Medical / Sick',
      danger: 'Danger / Alert',
      restricted: 'Restricted'
    };

    grid.innerHTML = list.map((item) => {
      const firstPhoto = item.photos?.[0]?.url;
      const initials = item.name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
      const sTag = item.statusTag || 'ok';
      const showStatus = sTag !== 'ok' || Boolean(item.statusLabel);
      const packetText = item.infoPacket || '';
      return `
        <article class="ident-card">
          <div class="ident-head">
            <div class="ident-avatar">${firstPhoto ? `<img src="${escapeHtml(firstPhoto)}" alt="${escapeHtml(item.name)}" />` : escapeHtml(initials)}</div>
            <div class="ident-info">
              <h3 class="ident-name">${escapeHtml(item.name)}</h3>
              <div class="ident-tags">
                <span class="pill-tag ${escapeHtml(item.category)}">${escapeHtml(item.role || item.category)}</span>
                <span class="pill-tag ${escapeHtml(item.alertTier)}">${escapeHtml(item.alertTier)}</span>
                ${showStatus ? `<span class="status-pill status-${escapeHtml(sTag)}">${escapeHtml(item.statusLabel || STATUS_LABELS[sTag] || sTag)}</span>` : ''}
                ${item.plate ? `<span class="pill-tag">${escapeHtml(item.plate)}</span>` : ''}
              </div>
            </div>
          </div>
          ${packetText ? `<div class="ident-info-preview status-${escapeHtml(sTag)}">${escapeHtml(packetText)}</div>` : ''}
          ${item.notes ? `<p class="ident-notes">${escapeHtml(item.notes)}</p>` : ''}
          ${item.photos && item.photos.length ? `<div class="ident-photo-strip">${item.photos.slice(0, 6).map((p) => `<img class="ident-mini-photo" src="${escapeHtml(p.url)}" alt="" />`).join('')}</div>` : `<div class="ident-notes" style="font-style:italic">No reference photos yet — upload or tag from camera view.</div>`}
          <div class="ident-foot">
            <span class="snap-time">${item.photos?.length || 0} photo${(item.photos?.length || 0) === 1 ? '' : 's'}</span>
            <button class="btn-secondary" data-edit-ident="${escapeHtml(item.id)}" type="button">Edit / Info Packet</button>
          </div>
        </article>
      `;
    }).join('');

    $$('[data-edit-ident]', grid).forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = state.identities.find((i) => i.id === btn.dataset.editIdent);
        if (item) openIdentityModal(item);
      });
    });
  }

  function populateRoleSelect(selectEl, category, selectedValue = '') {
    const opts = ROLE_OPTIONS[category] || ROLE_OPTIONS.person;
    selectEl.innerHTML = opts.map((o) => `<option value="${o.value}"${o.value === selectedValue ? ' selected' : ''}>${o.label}</option>`).join('');
  }

  function openIdentityModal(item = null) {
    const isNew = !item;
    $('#id-modal-title').textContent = isNew ? 'Add Identity' : `Edit ${item.name}`;
    $('#ident-id').value = isNew ? '' : item.id;
    $('#ident-name').value = isNew ? '' : item.name;
    const cat = isNew ? 'person' : item.category;
    $('#ident-category').value = cat;
    populateRoleSelect($('#ident-role'), cat, isNew ? 'kid' : item.role);
    $('#ident-tier').value = isNew ? 'trusted' : item.alertTier;
    $('#ident-plate').value = isNew ? '' : (item.plate || '');
    $('#ident-plate-wrap').hidden = cat !== 'vehicle';
    $('#ident-status-tag').value = isNew ? 'ok' : (item.statusTag || 'ok');
    $('#ident-status-label').value = isNew ? '' : (item.statusLabel || '');
    $('#ident-info-packet').value = isNew ? '' : (item.infoPacket || '');
    $('#ident-notes').value = isNew ? '' : (item.notes || '');
    $('#ident-photos-input').value = '';
    $('#btn-delete-identity').hidden = isNew;

    const existing = $('#ident-existing-photos');
    if (isNew || !item.photos?.length) {
      existing.innerHTML = '';
    } else {
      existing.innerHTML = item.photos.map((p) => `
        <div class="photo-thumb-item">
          <img src="${escapeHtml(p.url)}" alt="" />
          <button type="button" class="photo-thumb-del" data-del-photo="${escapeHtml(p.filename)}" title="Remove photo">✕</button>
        </div>
      `).join('');
      $$('[data-del-photo]', existing).forEach((b) => {
        b.addEventListener('click', async () => {
          try {
            const res = await api(`/api/identities/${encodeURIComponent(item.id)}/photos/${encodeURIComponent(b.dataset.delPhoto)}`, { method: 'DELETE' });
            const idx = state.identities.findIndex((i) => i.id === item.id);
            if (idx !== -1) state.identities[idx] = res.identity;
            openIdentityModal(res.identity);
            renderIdentities();
          } catch (err) { toast(err.message, 'error'); }
        });
      });
    }
    $('#identity-modal').hidden = false;
  }

  function readFilesAsDataUrls(fileList) {
    return Promise.all(Array.from(fileList || []).map((file) => new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsDataURL(file);
    })));
  }

  // ---------- Tag Detection Modal ----------
  function openTagModal(info) {
    state.pendingTag = info;
    $('#tag-source-info').textContent = info.sourceText || 'Camera detection crop';
    $('#tag-crop-preview').src = info.cropDataUrl || info.existingCropUrl || '/icon.svg';
    $('#tag-add-photo').checked = Boolean(info.cropDataUrl || info.existingCropUrl);
    $('#tag-new-name').value = '';
    $('#tag-new-plate').value = '';
    $('#tag-new-category').value = info.category || 'person';
    populateRoleSelect($('#tag-new-role'), info.category || 'person', info.category === 'pet' ? 'dog' : info.category === 'vehicle' ? 'mine' : 'kid');

    const sel = $('#tag-existing-select');
    sel.innerHTML = `<option value="">— Select existing person / pet / vehicle —</option>` +
      state.identities.map((i) => `<option value="${escapeHtml(i.id)}">${escapeHtml(i.name)} (${escapeHtml(i.role)})</option>`).join('');
    $('#tag-modal').hidden = false;
  }

  // ---------- Schedules View ----------
  function formatTargetLabel(target) {
    const map = {
      any: 'Any person, pet, or vehicle',
      'category:person': 'Any Person',
      'category:pet': 'Any Pet',
      'category:vehicle': 'Any Vehicle',
      'role:kid': 'Kids',
      'role:dog': 'Dogs',
      'role:cat': 'Cats',
      'role:mine': 'My Vehicles',
      unknown: 'Any Unknown',
      unknown_person: 'Unknown Person',
      unknown_pet: 'Unknown Pet',
      unknown_vehicle: 'Unknown Vehicle',
      known: 'Any Known Identity'
    };
    if (map[target]) return map[target];
    if (String(target).startsWith('identity:')) {
      const id = target.slice('identity:'.length);
      const item = state.identities.find((i) => i.id === id);
      return item ? item.name : id;
    }
    return target;
  }

  function buildTargetOptions(selectedValue = 'any') {
    const base = [
      ['any', 'Any person, pet, or vehicle'],
      ['role:kid', 'Kids'],
      ['category:person', 'Any Person'],
      ['unknown_person', 'Unknown Person'],
      ['category:pet', 'Any Pet (dogs/cats)'],
      ['role:dog', 'Dogs'],
      ['unknown_pet', 'Unknown Pet / Animal'],
      ['role:mine', 'My Vehicles'],
      ['category:vehicle', 'Any Vehicle'],
      ['unknown_vehicle', 'Unknown Vehicle'],
      ['unknown', 'Any Unknown']
    ];
    const specific = state.identities.map((i) => [`identity:${i.id}`, `${i.name} (${i.role})`]);
    return [...base, ...specific]
      .map(([v, label]) => `<option value="${escapeHtml(v)}"${v === selectedValue ? ' selected' : ''}>${escapeHtml(label)}</option>`)
      .join('');
  }

  function renderScheduleSimulatorDropdowns() {
    const camSel = $('#sim-rule-cam');
    camSel.innerHTML = state.cameras.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join('');
    const subSel = $('#sim-rule-subject');
    subSel.innerHTML =
      `<option value="unknown:person">Unknown person</option>` +
      `<option value="unknown:pet">Unknown pet</option>` +
      `<option value="unknown:vehicle">Unknown vehicle</option>` +
      state.identities.map((i) => `<option value="id:${escapeHtml(i.id)}">${escapeHtml(i.name)} (${escapeHtml(i.role)})</option>`).join('');
    $('#sim-rule-day').value = String(new Date().getDay());
  }

  function renderSchedules() {
    renderScheduleSimulatorDropdowns();
    const list = $('#schedules-list');
    if (state.schedules.length === 0) {
      list.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><p>No schedules configured.</p><span>Click <strong>+ New rule</strong> to add daytime quiet rules or nighttime full alarms.</span></div>`;
      return;
    }

    list.innerHTML = state.schedules.map((r) => {
      const daysText = (!r.days || r.days.length === 7) ? 'Every day' : r.days.map((d) => DAY_NAMES[d]).join(', ');
      const camsText = (!r.cameraIds || r.cameraIds.length === 0)
        ? 'All cameras'
        : r.cameraIds.map((id) => getCameraById(id)?.name || id).join(', ');
      const sceneName = r.lightSceneId ? (state.lighting.scenes.find((s) => s.id === r.lightSceneId)?.name || 'Light scene') : '';
      const flags = [r.sound ? 'Sound' : '', r.snapshot ? 'Snapshot' : '', r.webhook ? 'Webhook' : '', sceneName ? `Light: ${sceneName}` : ''].filter(Boolean).join(' · ') || 'Log only';
      return `
        <article class="sch-card${r.enabled ? '' : ' disabled'}">
          <div class="sch-head">
            <div>
              <div class="sch-title">
                <span class="status-dot ${r.activeNow ? 'live' : ''}" title="${r.activeNow ? 'Active right now' : 'Inactive right now'}"></span>
                ${escapeHtml(r.name)}
              </div>
              <div class="sch-window">${escapeHtml(r.startTime)} → ${escapeHtml(r.endTime)} · ${escapeHtml(daysText)}</div>
            </div>
            <span class="action-pill ${escapeHtml(r.action)}">${escapeHtml(ACTION_LABELS[r.action] || r.action)}</span>
          </div>
          <div class="sch-meta">
            <span>Target: <strong>${escapeHtml(formatTargetLabel(r.target))}</strong></span>
            <span>·</span>
            <span>${escapeHtml(camsText)}</span>
          </div>
          <div class="sch-meta">
            <span>Priority ${Number(r.priority) || 50}</span>
            <span>·</span>
            <span>${escapeHtml(flags)}</span>
            ${r.activeNow ? '<span>· <strong style="color:#86efac">Active now</strong></span>' : ''}
          </div>
          <div class="sch-foot">
            <label class="check-item"><input type="checkbox" data-toggle-sch="${escapeHtml(r.id)}" ${r.enabled ? 'checked' : ''} /> Enabled</label>
            <button class="btn-secondary" data-edit-sch="${escapeHtml(r.id)}" type="button">Edit</button>
          </div>
        </article>
      `;
    }).join('');

    $$('[data-toggle-sch]', list).forEach((chk) => {
      chk.addEventListener('change', async () => {
        try {
          const res = await api(`/api/schedules/${encodeURIComponent(chk.dataset.toggleSch)}`, { method: 'PUT', body: { enabled: chk.checked } });
          const idx = state.schedules.findIndex((s) => s.id === res.schedule.id);
          if (idx !== -1) state.schedules[idx] = res.schedule;
          renderHeader();
          renderSchedules();
        } catch (err) { toast(err.message, 'error'); }
      });
    });

    $$('[data-edit-sch]', list).forEach((btn) => {
      btn.addEventListener('click', () => {
        const rule = state.schedules.find((s) => s.id === btn.dataset.editSch);
        if (rule) openScheduleModal(rule);
      });
    });
  }

  function openScheduleModal(rule = null) {
    const isNew = !rule;
    $('#sch-modal-title').textContent = isNew ? 'New Behavior Schedule' : `Edit: ${rule.name}`;
    $('#sch-id').value = isNew ? '' : rule.id;
    $('#sch-name').value = isNew ? '' : rule.name;
    $('#sch-start').value = isNew ? '07:00' : rule.startTime;
    $('#sch-end').value = isNew ? '21:30' : rule.endTime;
    $('#sch-action').value = isNew ? 'quiet_log' : rule.action;
    $('#sch-priority').value = isNew ? 50 : (rule.priority || 50);
    $('#sch-enabled').checked = isNew ? true : rule.enabled !== false;
    $('#sch-sound').checked = isNew ? false : Boolean(rule.sound);
    $('#sch-snapshot').checked = isNew ? true : Boolean(rule.snapshot);
    $('#sch-webhook').checked = isNew ? false : Boolean(rule.webhook);
    $('#sch-notes').value = isNew ? '' : (rule.notes || '');
    $('#sch-target').innerHTML = buildTargetOptions(isNew ? 'category:pet' : rule.target);
    const lightSel = $('#sch-light-scene');
    if (lightSel) {
      lightSel.innerHTML = `<option value="">None</option>` +
        state.lighting.scenes.map((s) => `<option value="${escapeHtml(s.id)}"${(!isNew && rule.lightSceneId === s.id) ? ' selected' : ''}>${escapeHtml(s.name)} (${escapeHtml(s.pattern)})</option>`).join('');
    }
    $('#btn-delete-schedule').hidden = isNew;

    const days = isNew ? [0, 1, 2, 3, 4, 5, 6] : (rule.days || [0, 1, 2, 3, 4, 5, 6]);
    $$('#sch-days .day-pill').forEach((p) => p.classList.toggle('active', days.includes(Number(p.dataset.day))));

    const selectedCams = isNew ? [] : (rule.cameraIds || []);
    $('#sch-cameras').innerHTML = state.cameras.map((c) => `
      <label class="check-item"><input type="checkbox" value="${escapeHtml(c.id)}" ${selectedCams.includes(c.id) ? 'checked' : ''} /> ${escapeHtml(c.name)}</label>
    `).join('');

    $('#schedule-modal').hidden = false;
  }

  // ---------- Rotation Settings Modal ----------
  function updateRotationCyclePreview() {
    const tempCams = state.cameras.filter((c) => c.enabled !== false).map((cam) => {
      const row = $(`#rot-table-body tr[data-cam-id="${cam.id}"]`);
      if (!row) return cam;
      return {
        ...cam,
        rotation: {
          enabled: $('.rot-enabled', row).checked,
          durationSec: Math.max(3, Number($('.rot-dur', row).value) || 12),
          frequency: Math.max(1, Number($('.rot-freq', row).value) || 1)
        }
      };
    });
    const preview = buildRotationQueue(tempCams, 8).map((s) => `${s.name} (${s.durationSec}s)`).join(' → ');
    $('#rot-cycle-preview').textContent = preview || 'Enable at least one camera';
  }

  function openRotationModal() {
    $('#rot-default-sec').value = state.slideshow.defaultDurationSec || 12;
    $('#rot-pause-interact').checked = state.slideshow.pauseOnInteract !== false;
    $('#rot-autostart').checked = Boolean(state.slideshow.autoStart);
    $('#rot-auto-switch-detect').checked = state.slideshow.autoSwitchOnDetect !== false;
    $('#rot-all-live-detect').checked = state.slideshow.allLiveOnDetect !== false;
    $('#rot-detect-trigger').value = ['full_alarm', 'alerts', 'all'].includes(state.slideshow.detectTrigger) ? state.slideshow.detectTrigger : 'alerts';
    $('#rot-detect-hold-sec').value = Math.max(5, Math.min(300, Number(state.slideshow.detectHoldSec) || 20));

    const tbody = $('#rot-table-body');
    tbody.innerHTML = state.cameras.map((cam) => {
      const rot = cameraRotation(cam);
      return `
        <tr data-cam-id="${escapeHtml(cam.id)}">
          <td><input type="checkbox" class="rot-enabled" ${rot.enabled ? 'checked' : ''} /></td>
          <td><strong>${escapeHtml(cam.name)}</strong></td>
          <td><input type="number" class="rot-dur" min="3" max="180" value="${rot.durationSec}" /></td>
          <td>
            <select class="rot-freq">
              <option value="1"${rot.frequency === 1 ? ' selected' : ''}>Every cycle</option>
              <option value="2"${rot.frequency === 2 ? ' selected' : ''}>Every 2nd cycle</option>
              <option value="3"${rot.frequency === 3 ? ' selected' : ''}>Every 3rd cycle</option>
              <option value="4"${rot.frequency === 4 ? ' selected' : ''}>Every 4th cycle</option>
            </select>
          </td>
        </tr>
      `;
    }).join('');
    $$('input, select', tbody).forEach((el) => el.addEventListener('change', updateRotationCyclePreview));
    updateRotationCyclePreview();
    $('#rotation-modal').hidden = false;
  }

  // ---------- Snapshots & Activity ----------
  function renderSnapshots() {
    const grid = $('#snapshots-grid');
    const empty = $('#snapshots-empty');
    const filters = $('#snapshot-filters');
    const keys = ['all', ...new Set(state.snapshots.map((s) => s.cameraKey))];
    filters.innerHTML = keys.map((k) => `<button class="filter-pill${state.activeSnapshotFilter === k ? ' active' : ''}" data-key="${escapeHtml(k)}" type="button">${escapeHtml(k === 'all' ? 'All cameras' : k.replace(/_/g, ' '))}</button>`).join('');
    $$('.filter-pill', filters).forEach((btn) => btn.addEventListener('click', () => { state.activeSnapshotFilter = btn.dataset.key; renderSnapshots(); }));
    const filtered = state.activeSnapshotFilter === 'all' ? state.snapshots : state.snapshots.filter((s) => s.cameraKey === state.activeSnapshotFilter);
    if (filtered.length === 0) { grid.innerHTML = ''; empty.hidden = false; return; }
    empty.hidden = true;
    grid.innerHTML = filtered.map((snap) => `
      <article class="snap-card">
        <img class="snap-thumb" src="${escapeHtml(snap.url)}" alt="${escapeHtml(snap.label)}" data-open-snap="${escapeHtml(snap.filename)}" loading="lazy" />
        <div class="snap-meta">
          <div>
            <div class="snap-name">${escapeHtml(snap.label)}</div>
            <div class="snap-time">${escapeHtml(formatStamp(new Date(snap.createdAt)))} · ${formatBytes(snap.sizeBytes)}</div>
          </div>
          <a class="icon-btn" href="${escapeHtml(snap.url)}" download="${escapeHtml(snap.filename)}" title="Download">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          </a>
        </div>
      </article>
    `).join('');
    $$('[data-open-snap]', grid).forEach((img) => img.addEventListener('click', () => {
      const snap = state.snapshots.find((s) => s.filename === img.dataset.openSnap);
      if (snap) openLightbox(snap);
    }));
  }

  function renderEvents() {
    const list = $('#events-list');
    $$('#activity-filters .filter-pill').forEach((btn) => btn.classList.toggle('active', btn.dataset.type === state.activeEventFilter));
    const filtered = state.events.filter((e) => {
      if (state.activeEventFilter === 'all') return true;
      if (state.activeEventFilter === 'full_alarm') return e.action === 'full_alarm';
      return e.type === state.activeEventFilter;
    });
    if (filtered.length === 0) {
      list.innerHTML = `<div class="empty-state"><p>No matching events</p></div>`;
      return;
    }
    list.innerHTML = filtered.map((evt) => {
      const badgeClass = evt.action || evt.type;
      const badgeText = evt.action ? (ACTION_LABELS[evt.action] || evt.action) : evt.type;
      const cropHtml = evt.cropUrl
        ? `<img class="event-crop" src="${escapeHtml(evt.cropUrl)}" alt="" />`
        : `<div class="event-crop-empty">${escapeHtml(evt.category ? evt.category.slice(0, 3) : '—')}</div>`;
      const tagBtn = evt.type === 'detection'
        ? `<button class="text-btn" data-tag-evt="${escapeHtml(evt.id)}" type="button">${evt.identityId ? 'Re-tag' : 'Tag'}</button>`
        : `<span></span>`;
      return `
        <div class="event-row">
          ${cropHtml}
          <span class="event-type ${escapeHtml(badgeClass)}">${escapeHtml(badgeText)}</span>
          <span class="event-cam">${escapeHtml(evt.cameraName || 'System')}</span>
          <span class="event-msg">${escapeHtml(evt.message)}</span>
          ${tagBtn}
          <span class="event-time" title="${escapeHtml(evt.timestamp)}">${escapeHtml(formatRelative(evt.timestamp))}</span>
        </div>
      `;
    }).join('');
    $$('[data-tag-evt]', list).forEach((btn) => {
      btn.addEventListener('click', () => {
        const evt = state.events.find((e) => e.id === btn.dataset.tagEvt);
        if (!evt) return;
        const cam = getCameraById(evt.cameraId);
        const cropDataUrl = (!evt.cropUrl && cam && evt.bbox) ? cropFromCameraMedia(cam, evt.bbox) : null;
        openTagModal({
          eventId: evt.id,
          cameraId: evt.cameraId,
          bbox: evt.bbox,
          category: evt.category || 'person',
          cropDataUrl,
          existingCropUrl: evt.cropUrl,
          sourceText: `${evt.cameraName} · ${evt.label || evt.category}`
        });
      });
    });
  }

  // ---------- Snapshot Capture ----------
  async function captureSnapshot(cam) {
    const tile = $(`.cam-tile[data-cam-id="${cam.id}"]`);
    const media = tile ? $('.cam-media', tile) : null;
    if (tile) {
      const flash = $('.cam-snapshot-flash', tile);
      if (flash) { flash.classList.remove('flash'); void flash.offsetWidth; flash.classList.add('flash'); }
    }
    const canvas = document.createElement('canvas');
    const w = (media && (media.videoWidth || media.naturalWidth)) || 1280;
    const h = (media && (media.videoHeight || media.naturalHeight)) || 720;
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    try {
      if (!media || (!media.videoWidth && !media.naturalWidth)) throw new Error('Media not ready');
      if (cameraNight(cam)) ctx.filter = 'grayscale(100%) contrast(1.2) sepia(12%) hue-rotate(68deg)';
      ctx.drawImage(media, 0, 0, w, h);
      ctx.filter = 'none';
    } catch {
      toast(`Could not capture ${cam.name} frame`, 'error');
      return;
    }
    const stamp = `${cam.name}  ·  ${formatStamp()}`;
    ctx.fillStyle = 'rgba(0,0,0,0.52)';
    ctx.fillRect(16, 16, Math.max(260, stamp.length * 10.2), 34);
    ctx.fillStyle = '#f3f6fa';
    ctx.font = '600 18px "JetBrains Mono", monospace';
    ctx.fillText(stamp, 28, 39);
    try {
      const res = await api('/api/snapshots', { method: 'POST', body: { cameraId: cam.id, cameraName: cam.name, cameraKey: cam.streamKey, dataUrl: canvas.toDataURL('image/jpeg', 0.9) } });
      state.snapshots.unshift(res.snapshot);
      if (res.event) state.events.unshift(res.event);
      renderHeader();
      if (state.view === 'snapshots') renderSnapshots();
      if (state.view === 'activity') renderEvents();
      toast(`Snapshot saved — ${cam.name}`);
    } catch (err) { toast(`Snapshot failed: ${err.message}`, 'error'); }
  }

  function openLightbox(snap) {
    state.lightboxSnapshot = snap;
    $('#lightbox-title').textContent = snap.label;
    $('#lightbox-meta').textContent = `${formatStamp(new Date(snap.createdAt))} · ${formatBytes(snap.sizeBytes)}`;
    $('#lightbox-img').src = snap.url;
    const dl = $('#lightbox-download');
    dl.href = snap.url; dl.download = snap.filename;
    $('#lightbox-modal').hidden = false;
  }

  // ---------- Simulated Detection ----------
  async function simulateDetection(preset) {
    const map = {
      kid_driveway: { cameraId: 'cam_driveway', category: 'person', identityId: 'id_kid_1', label: 'Alex', confidence: 0.93, bbox: { x: 0.50, y: 0.36, w: 0.14, h: 0.36 } },
      dog_backyard: { cameraId: 'cam_backyard', category: 'pet', identityId: 'id_pet_dog', label: 'Buddy', confidence: 0.91, bbox: { x: 0.45, y: 0.48, w: 0.16, h: 0.19 } },
      suv_driveway: { cameraId: 'cam_driveway', category: 'vehicle', identityId: 'id_veh_suv', label: 'Family SUV', confidence: 0.96, bbox: { x: 0.23, y: 0.21, w: 0.17, h: 0.19 } },
      unknown_porch: { cameraId: 'cam_porch', category: 'person', identityId: null, label: 'Unknown person', confidence: 0.85, bbox: { x: 0.48, y: 0.28, w: 0.16, h: 0.42 } },
      unknown_vehicle: { cameraId: 'cam_driveway', category: 'vehicle', identityId: null, label: 'Unknown vehicle', confidence: 0.88, bbox: { x: 0.04, y: 0.24, w: 0.18, h: 0.18 } }
    };
    const spec = map[preset];
    if (!spec) return;
    const cam = getCameraById(spec.cameraId) || enabledCameras()[0];
    if (!cam) return;
    state.selectedCameraId = cam.id;
    state.layout = 'focus';
    renderHeader();
    renderLiveGrid();
    // Wait briefly so image is painted before crop
    await new Promise((r) => setTimeout(r, 120));
    const cropDataUrl = cropFromCameraMedia(cam, spec.bbox);
    try {
      await api('/api/detections', {
        method: 'POST',
        body: { ...spec, cameraId: cam.id, cropDataUrl }
      });
    } catch (err) { toast(err.message, 'error'); }
  }

  function applyAutoAllLiveState(wantActive, triggerCameraId = null) {
    if (wantActive) {
      if (!state.autoAllLiveActive) {
        state.preDetectLayout = state.layout || 'focus';
        state.autoAllLiveActive = true;
      }
      if (triggerCameraId && enabledCameras().some((c) => c.id === triggerCameraId)) {
        state.selectedCameraId = triggerCameraId;
      }
      const modalOpen = Boolean($('.modal-backdrop:not([hidden])'));
      if (state.view === 'live' && !modalOpen && !state.tagDrawMode) {
        state.layout = '2x2';
        for (const c of enabledCameras()) state.qualityOverrides[c.id] = 'sub';
      }
      document.dispatchEvent(new CustomEvent('esee:detection-all-live', { detail: { active: true, cameraId: triggerCameraId } }));
      renderHeader();
      renderLiveGrid();
      return;
    }
    if (!state.autoAllLiveActive) return;
    state.autoAllLiveActive = false;
    state.rotationHoldUntil = 0;
    state.rotationPausedByDetection = false;
    state.qualityOverrides = {};
    if (state.preDetectLayout) {
      state.layout = state.preDetectLayout;
      state.preDetectLayout = null;
    }
    clearAllHdBoosts();
    document.dispatchEvent(new CustomEvent('esee:detection-all-live', { detail: { active: false } }));
    renderHeader();
    renderLiveGrid();
    toast('Quiet — returned to normal Solar Eco / SD view');
  }

  function handleIncomingDetection(msg) {
    const evt = msg.event;
    if (!evt) return;
    state.events.unshift(evt);
    const action = msg.evaluation?.action || evt.action;

    const verdict = msg.verification?.verdict || evt.verification?.verdict || '';
    // Auto-pause rotation, suspend Solar Saver & wake all 4 cameras live ONLY on verified matching detections
    const triggerMode = ['full_alarm', 'alerts', 'all'].includes(state.slideshow.detectTrigger)
      ? state.slideshow.detectTrigger
      : 'full_alarm';
    const matchesTrigger = (verdict === 'checking' || verdict === 'suppressed')
      ? false
      : (triggerMode === 'full_alarm'
        ? action === 'full_alarm'
        : (triggerMode === 'all' ? action !== 'suppress' : (action === 'full_alarm' || action === 'notify')));

    let switchedCamera = false;
    let boostedToHd = false;
    if (matchesTrigger && evt.cameraId && (state.slideshow.autoSwitchOnDetect !== false || state.slideshow.allLiveOnDetect !== false || state.slideshow.autoHdOnDetect !== false)) {
      const targetCam = enabledCameras().find((c) => c.id === evt.cameraId);
      if (targetCam) {
        const holdSec = Math.max(5, Math.min(300, Number(state.slideshow.detectHoldSec) || 20));
        // Switch ONLY this detecting camera to HD; co-viewed non-detecting cameras stay in SD!
        boostedToHd = boostCameraHdForDetection(targetCam.id, holdSec);
        state.rotationHoldUntil = Date.now() + holdSec * 1000;
        if (state.rotationPlaying) state.rotationPausedByDetection = true;
        if (state.slideshow.allLiveOnDetect !== false) {
          applyAutoAllLiveState(true, targetCam.id);
          switchedCamera = true;
        } else {
          const modalOpen = Boolean($('.modal-backdrop:not([hidden])'));
          const isEmg = document.body.classList.contains('emergency-active');
          if (state.view === 'live' && !modalOpen && !state.tagDrawMode && state.selectedCameraId !== targetCam.id) {
            state.selectedCameraId = targetCam.id;
            if (!isEmg && state.rotationPlaying && state.layout !== 'focus' && state.layout !== '1x1') {
              state.layout = 'focus';
            }
            syncCurrentRotationDuration();
            switchedCamera = true;
          }
        }
        updateRotationProgressUi();
      }
    }

    if (evt.cameraId && evt.bbox) {
      state.overlayByCamera[evt.cameraId] = evt;
    }
    if (state.view === 'live' && !switchedCamera && (boostedToHd || (evt.cameraId && evt.bbox && (state.selectedCameraId === evt.cameraId || state.layout !== 'focus')))) {
      renderHeader();
      renderLiveGrid();
    }
    if (state.view === 'activity') renderEvents();

    if (action === 'full_alarm' || action === 'notify') {
      state.activeAlarmEvent = evt;
      const banner = $('#alarm-banner');
      banner.hidden = false;
      banner.className = `alarm-banner${action === 'notify' ? ' notify' : ''}`;
      $('#alarm-badge').textContent = action === 'full_alarm' ? 'FULL ALARM' : 'ALERT';
      $('#alarm-title').textContent = evt.label || `Detection on ${evt.cameraName}`;
      $('#alarm-detail').textContent = `${evt.cameraName} · ${msg.evaluation?.ruleName || 'Schedule rule'}${state.autoAllLiveActive ? ' · All 4 cameras live' : (switchedCamera ? ' · Switched live view' : '')}`;
      if (action === 'full_alarm' && msg.soundEnabled) playAlarmChime();
    } else {
      toast(`${evt.label} (${ACTION_LABELS[action] || action}) — ${msg.evaluation?.ruleName || ''}`);
    }
  }

  function renderLightingStatus() {
    const active = state.lighting.active;
    const btn = $('#btn-lights');
    const lbl = $('#lights-btn-label');
    const bar = $('#active-light-bar');
    if (btn) {
      btn.classList.toggle('lit-active', Boolean(active));
      btn.classList.toggle('lit-flash', Boolean(active && active.pattern !== 'solid'));
      btn.style.setProperty('--light-color', active?.color || '#ef4444');
    }
    if (lbl) lbl.textContent = active ? active.sceneName : 'Lights';
    if (bar) {
      bar.hidden = !active;
      if (active) {
        const dot = $('#active-light-dot');
        dot.style.background = active.color;
        dot.classList.toggle('flashing', active.pattern !== 'solid');
        $('#active-light-text').textContent = `${active.sceneName} (${active.pattern}) · ${active.lightNames?.join(', ') || 'lights'} — ${active.reason || ''}`;
      }
    }
  }

  function syncLightFormFields() {
    const type = $('#lt-type').value;
    const isHttp = type === 'http';
    const isDemo = type === 'demo';
    $$('.lt-field-host').forEach((el) => { el.hidden = isDemo || isHttp; });
    $$('.lt-field-entity').forEach((el) => { el.hidden = isDemo || isHttp || type === 'wled'; });
    $$('.lt-field-token').forEach((el) => { el.hidden = isDemo || isHttp || type === 'wled'; });
    $$('.lt-field-http').forEach((el) => { el.hidden = !isHttp; });
  }

  function resetSceneForm(scene = null) {
    $('#lsc-id').value = scene ? scene.id : '';
    $('#lsc-name').value = scene ? scene.name : '';
    $('#lsc-pattern').value = scene ? scene.pattern : 'flash';
    $('#lsc-color').value = scene ? scene.color : '#ef4444';
    $('#lsc-brightness').value = scene ? scene.brightness : 100;
    $('#lsc-duration').value = scene ? scene.durationSec : 30;
    $('#lsc-autorevert').checked = scene ? scene.autoRevert !== false : true;
    $('#btn-delete-scene').hidden = !scene;
    const selected = new Set(scene ? (scene.lightIds || []) : []);
    $('#lsc-lights-checks').innerHTML = state.lighting.lights.map((l) => `
      <label class="check-item"><input type="checkbox" value="${escapeHtml(l.id)}" ${selected.has(l.id) ? 'checked' : ''} /> ${escapeHtml(l.name)}</label>
    `).join('');
  }

  function resetLightForm(light = null) {
    $('#lt-id').value = light ? light.id : '';
    $('#lt-name').value = light ? light.name : '';
    $('#lt-room').value = light ? (light.room || 'Indoor') : 'Indoor';
    $('#lt-type').value = light ? light.type : 'home_assistant';
    $('#lt-host').value = light ? (light.host || '') : '';
    $('#lt-entity').value = light ? (light.entityId || '') : '';
    $('#lt-token').value = '';
    $('#lt-token').placeholder = (light && light.hasToken) ? '•••••••• (saved)' : 'Long-lived token or Hue API key';
    $('#lt-on-url').value = light ? (light.onUrl || '') : '';
    $('#lt-off-url').value = light ? (light.offUrl || '') : '';
    $('#btn-delete-light').hidden = !light;
    syncLightFormFields();
  }

  function renderLightsModal() {
    renderLightingStatus();
    const activeIds = new Set(state.lighting.active?.lightIds || []);
    const scenesEl = $('#light-scenes-list');
    scenesEl.innerHTML = state.lighting.scenes.map((s) => {
      const isLive = state.lighting.active?.sceneId === s.id;
      const names = (s.lightIds || []).map((id) => state.lighting.lights.find((l) => l.id === id)?.name).filter(Boolean).join(', ') || 'No lights selected';
      return `
        <article class="light-card">
          <div class="light-card-head">
            <span class="bulb-dot${isLive && s.pattern !== 'solid' ? ' flashing' : ''}" style="background:${escapeHtml(s.color)}"></span>
            <span>${escapeHtml(s.name)}</span>
          </div>
          <div class="light-card-meta">${escapeHtml(s.pattern)} · ${s.brightness}% · ${s.autoRevert ? `${s.durationSec}s revert` : 'manual off'}</div>
          <div class="light-card-meta">${escapeHtml(names)}</div>
          <div class="light-card-actions">
            <button class="btn-secondary" data-trigger-scene="${escapeHtml(s.id)}" type="button">Test</button>
            <button class="btn-ghost" data-edit-scene="${escapeHtml(s.id)}" type="button">Edit</button>
          </div>
        </article>
      `;
    }).join('');
    $$('[data-trigger-scene]', scenesEl).forEach((b) => b.addEventListener('click', async () => {
      try {
        const res = await api(`/api/lights/scenes/${encodeURIComponent(b.dataset.triggerScene)}/trigger`, { method: 'POST' });
        state.lighting.active = res.active;
        renderLightsModal();
        toast(`Triggered: ${res.active.sceneName}`);
      } catch (err) { toast(err.message, 'error'); }
    }));
    $$('[data-edit-scene]', scenesEl).forEach((b) => b.addEventListener('click', () => {
      const s = state.lighting.scenes.find((x) => x.id === b.dataset.editScene);
      if (s) resetSceneForm(s);
    }));

    const devsEl = $('#lights-devices-list');
    devsEl.innerHTML = state.lighting.lights.map((l) => {
      const isOn = activeIds.has(l.id);
      const col = isOn ? state.lighting.active.color : '#4b5563';
      return `
        <article class="light-card">
          <div class="light-card-head">
            <span class="bulb-dot${isOn && state.lighting.active.pattern !== 'solid' ? ' flashing' : ''}" style="background:${escapeHtml(col)}"></span>
            <span>${escapeHtml(l.name)}</span>
          </div>
          <div class="light-card-meta">${escapeHtml(l.room || 'Indoor')} · ${escapeHtml(l.type.replace('_', ' '))}</div>
          <div class="light-card-actions">
            <button class="btn-secondary" data-test-light="${escapeHtml(l.id)}" type="button">Pulse</button>
            <button class="btn-ghost" data-edit-light="${escapeHtml(l.id)}" type="button">Edit</button>
          </div>
        </article>
      `;
    }).join('');
    $$('[data-test-light]', devsEl).forEach((b) => b.addEventListener('click', async () => {
      try {
        const res = await api(`/api/lights/${encodeURIComponent(b.dataset.testLight)}/test`, { method: 'POST', body: { color: '#f59e0b', pattern: 'pulse', brightness: 100 } });
        toast(res.simulated ? `Simulated pulse on ${res.name}` : `Pulsed ${res.name}`);
      } catch (err) { toast(err.message, 'error'); }
    }));
    $$('[data-edit-light]', devsEl).forEach((b) => b.addEventListener('click', () => {
      const l = state.lighting.lights.find((x) => x.id === b.dataset.editLight);
      if (l) resetLightForm(l);
    }));
  }

  function connectSse() {
    if (state.sse) state.sse.close();
    const es = new EventSource('/api/stream/events');
    es.addEventListener('detection', (e) => {
      try { handleIncomingDetection(JSON.parse(e.data)); } catch { /* ignore */ }
    });
    es.addEventListener('camera_battery', (e) => {
      try {
        const d = JSON.parse(e.data);
        const cam = getCameraById(d?.cameraId);
        if (cam) {
          cam.batteryPct = d.batteryPct;
          cam.batteryUpdatedAt = d.batteryUpdatedAt;
          renderHeader();
          if (state.view === 'live') renderLiveGrid();
        }
      } catch { /* ignore */ }
    });
    es.addEventListener('lighting', (e) => {
      try {
        const msg = JSON.parse(e.data);
        state.lighting.active = msg.active || null;
        renderLightingStatus();
        if (!$('#lights-modal').hidden) renderLightsModal();
      } catch { /* ignore */ }
    });
    state.sse = es;
  }

  // ---------- NVR / Settings Modal ----------
  function updateWizardPreview() {
    const protocol = ($('input[name="nvr-protocol"]:checked') || {}).value || 'kp2p';
    const host = $('#nvr-host').value.trim() || '192.168.1.100';
    const port = Number($('#nvr-port').value) || (protocol === 'kp2p' ? 10000 : protocol === 'bubble' ? 34567 : protocol === 'eseecloud' ? 80 : 554);
    const user = encodeURIComponent($('#nvr-username').value.trim() || 'admin');
    if (protocol === 'kp2p') {
      $('#wizard-preview-main').textContent = `http://127.0.0.1:3000/api/kp2p/stream/0/0  (via ${host}:${port})`;
      $('#wizard-preview-sub').textContent = `http://127.0.0.1:3000/api/kp2p/stream/0/1  (SD 800×448)`;
    } else if (protocol === 'rtsp') {
      $('#wizard-preview-main').textContent = `rtsp://${user}@${host}:${port}/ch0_0.264`;
      $('#wizard-preview-sub').textContent = `rtsp://${user}@${host}:${port}/ch0_1.264`;
    } else if (protocol === 'bubble') {
      $('#wizard-preview-main').textContent = `bubble://${user}@${host}:${port}/bubble/live?ch=0&stream=0`;
      $('#wizard-preview-sub').textContent = `bubble://${user}@${host}:${port}/bubble/live?ch=0&stream=1`;
    } else {
      $('#wizard-preview-main').textContent = `eseecloud://${user}@${host}:${port}/livestream/11`;
      $('#wizard-preview-sub').textContent = `eseecloud://${user}@${host}:${port}/livestream/12`;
    }
    const kpRow = $('#kp2p-options-row');
    if (kpRow) kpRow.hidden = protocol !== 'kp2p';
    $$('.proto-card').forEach((c) => c.classList.toggle('active', $('input', c).checked));
  }

  async function openNvrModal(tab = 'wizard') {
    $('#nvr-host').value = state.nvr.host || '192.168.1.100';
    const proto = state.nvr.protocol === 'custom' ? 'kp2p' : (state.nvr.protocol || 'kp2p');
    const radio = $(`input[name="nvr-protocol"][value="${proto}"]`);
    if (radio) radio.checked = true;
    $('#nvr-port').value = state.nvr.port || (proto === 'kp2p' ? 10000 : proto === 'bubble' ? 34567 : proto === 'eseecloud' ? 80 : 554);
    $('#nvr-http-port').value = state.nvr.httpPort || 80;
    $('#nvr-channels').value = String(state.nvr.channels || 4);
    $('#nvr-username').value = state.nvr.username || 'admin';
    $('#nvr-password').value = '';
    $('#nvr-password').placeholder = (state.nvr.hasPassword || state.nvr.hasKp2pPassword)
      ? '•••••••• (saved locally)'
      : (proto === 'kp2p' ? 'Saved locally in data/kp2p.pass' : 'Leave blank if none');
    if ($('#nvr-kp2p-h264')) $('#nvr-kp2p-h264').checked = state.nvr.kp2pTranscode === 'h264';
    $('#nvr-test-result').hidden = true;

    $('#pref-webhook-url').value = state.notifications.webhookUrl || '';
    $('#pref-webhook-format').value = state.notifications.webhookFormat || 'json';
    $('#pref-ai-url').value = state.notifications.aiWorkerUrl || 'http://127.0.0.1:8000';
    $('#pref-sound-enabled').checked = state.notifications.soundEnabled !== false;
    $('#ai-worker-status-box').className = `test-result ${state.aiWorker?.connected ? 'ok' : 'warn'}`;
    $('#ai-worker-status-box').textContent = state.aiWorker?.connected
      ? `Local AI worker connected (${state.aiWorker.detector || 'ready'} · ${state.aiWorker.identitiesLoaded ?? state.identities.length} identities loaded)`
      : 'Local AI worker offline — Demo tagging & schedules work without it. Run `docker compose --profile ai up -d` on your server for live recognition.';

    $('#pref-site-name').value = state.siteName;
    $('#pref-default-layout').value = state.layout;
    $('#pref-cycle-seconds').value = state.slideshow.defaultDurationSec || 12;

    updateWizardPreview();
    switchModalTab(tab);
    $('#nvr-modal').hidden = false;
  }

  function switchModalTab(tabName) {
    $$('#nvr-modal .modal-tab').forEach((t) => t.classList.toggle('active', t.dataset.modalTab === tabName));
    $$('#nvr-modal .modal-pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === tabName));
    if (tabName === 'yaml') loadYamlPreview();
  }

  async function loadYamlPreview() {
    try {
      const data = await api('/api/go2rtc/config?format=json');
      $('#yaml-preview').textContent = data.yaml;
      $('#yaml-go2rtc-status').textContent = data.status?.connected
        ? `go2rtc connected (${data.status.streamCount} streams)`
        : 'go2rtc not running — start via Docker Compose to stream live';
    } catch (err) { $('#yaml-preview').textContent = `Error: ${err.message}`; }
  }

  function syncCustomUrlFields() {
    const isCustom = $('#cam-protocol').value === 'custom';
    $$('.custom-url-field').forEach((el) => { el.hidden = !isCustom; });
  }

  function openCameraModal(cam = null) {
    const isNew = !cam;
    $('#camera-modal-title').textContent = isNew ? 'Add Camera' : `Edit ${cam.name}`;
    $('#cam-id').value = isNew ? '' : cam.id;
    $('#cam-name').value = isNew ? '' : cam.name;
    $('#cam-location').value = isNew ? '' : (cam.location || '');
    $('#cam-protocol').value = isNew ? (state.nvr.protocol || 'rtsp') : (cam.protocol || 'rtsp');
    $('#cam-channel').value = isNew ? state.cameras.length : (cam.channel ?? 0);
    $('#cam-host').value = isNew ? '' : (cam.host || '');
    $('#cam-port').value = isNew ? '' : (cam.port || '');
    $('#cam-username').value = isNew ? '' : (cam.username || '');
    $('#cam-password').value = '';
    $('#cam-password').placeholder = (!isNew && cam.hasPassword) ? '•••••••• (saved)' : 'Leave blank to use NVR password';
    $('#cam-custom-main').value = isNew ? '' : (cam.customMainUrl || '');
    $('#cam-custom-sub').value = isNew ? '' : (cam.customSubUrl || '');
    $('#cam-snapshot-url').value = isNew ? '' : (cam.snapshotUrl || '');
    $('#cam-quality').value = isNew ? 'main' : (cam.preferredQuality || 'main');
    $('#cam-enabled').checked = isNew ? true : cam.enabled !== false;
    $('#cam-ptz').checked = isNew ? false : Boolean(cam.ptzEnabled);
    $('#cam-audio').checked = isNew ? true : cam.audioEnabled !== false;
    $('#btn-delete-cam').hidden = isNew;
    syncCustomUrlFields();
    $('#camera-modal').hidden = false;
  }

  async function sendPtz(command) {
    const cam = getCameraById(state.selectedCameraId);
    if (!cam) return;
    markInteraction();
    $('#ptz-feedback').textContent = command.replace('_', ' ');
    try {
      const res = await api(`/api/cameras/${encodeURIComponent(cam.id)}/ptz`, { method: 'POST', body: { command } });
      $('#ptz-feedback').textContent = res.mode === 'demo' ? `Simulated: ${command.replace('_', ' ')}` : `Sent: ${command}`;
    } catch (err) {
      $('#ptz-feedback').textContent = 'PTZ error';
      toast(err.message, 'error');
    }
  }

  function updateClocks() {
    const now = new Date();
    $('#system-clock').textContent = formatClock(now);
    const stamp = formatStamp(now);
    $$('[data-clock]').forEach((el) => { el.textContent = stamp; });
  }

  function applyServerState(data) {
    state.siteName = data.siteName || 'My Property';
    state.mode = data.mode === 'live' ? 'live' : 'demo';
    state.slideshow = data.slideshow || state.slideshow;
    state.notifications = data.notifications || state.notifications;
    state.nvr = data.nvr || state.nvr;
    state.cameras = Array.isArray(data.cameras) ? data.cameras : [];
    state.identities = Array.isArray(data.identities) ? data.identities : [];
    state.schedules = Array.isArray(data.schedules) ? data.schedules : [];
    if (data.lighting) {
      state.lighting = {
        lights: Array.isArray(data.lighting.lights) ? data.lighting.lights : [],
        scenes: Array.isArray(data.lighting.scenes) ? data.lighting.scenes : [],
        active: data.lighting.active || null
      };
    }
    state.go2rtc = data.go2rtc || { connected: false };
    state.aiWorker = data.aiWorker || { connected: false };
    renderLightingStatus();
  }

  async function init() {
    try {
      const [appState, snapRes, evtRes] = await Promise.all([
        api('/api/state'),
        api('/api/snapshots'),
        api('/api/events')
      ]);
      applyServerState(appState);
      state.layout = appState.defaultLayout || 'focus';
      state.snapshots = snapRes.snapshots || [];
      state.events = evtRes.events || [];
    } catch (err) {
      toast(`Failed to load state: ${err.message}`, 'error');
    }

    renderHeader();
    renderLiveGrid();
    renderIdentities();
    renderSchedules();
    renderSnapshots();
    renderEvents();

    if (state.clockTimer) clearInterval(state.clockTimer);
    state.clockTimer = setInterval(updateClocks, 1000);
    updateClocks();
    connectSse();

    if (state.slideshow.autoStart) startRotation();
    bindEvents();
  }

  function bindEvents() {
    $('#btn-brand-home').addEventListener('click', () => { state.view = 'live'; renderHeader(); });

    $$('.nav-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        state.view = tab.dataset.view;
        renderHeader();
        if (state.view === 'identities') renderIdentities();
        if (state.view === 'schedules') renderSchedules();
        if (state.view === 'snapshots') renderSnapshots();
        if (state.view === 'activity') renderEvents();
      });
    });

    $$('.layout-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.layout = btn.dataset.layout;
        renderHeader();
        renderLiveGrid();
      });
    });

    // Slideshow controls
    $('#btn-patrol').addEventListener('click', () => (state.rotationPlaying ? stopRotation() : startRotation()));
    $('#btn-slide-prev').addEventListener('click', () => advanceSlide(-1));
    $('#btn-slide-next').addEventListener('click', () => advanceSlide(1));
    $('#btn-rotation-settings').addEventListener('click', openRotationModal);

    $('#btn-save-rotation').addEventListener('click', async () => {
      const camsPayload = $$('#rot-table-body tr').map((tr) => ({
        id: tr.dataset.camId,
        enabled: $('.rot-enabled', tr).checked,
        durationSec: Number($('.rot-dur', tr).value) || 12,
        frequency: Number($('.rot-freq', tr).value) || 1
      }));
      try {
        const res = await api('/api/rotation', {
          method: 'PUT',
          body: {
            slideshow: {
              defaultDurationSec: Number($('#rot-default-sec').value) || 12,
              pauseOnInteract: $('#rot-pause-interact').checked,
              autoStart: $('#rot-autostart').checked,
              autoSwitchOnDetect: $('#rot-auto-switch-detect').checked,
              allLiveOnDetect: $('#rot-all-live-detect').checked,
              detectTrigger: $('#rot-detect-trigger').value || 'alerts',
              detectHoldSec: Math.max(5, Math.min(300, Number($('#rot-detect-hold-sec').value) || 20))
            },
            cameras: camsPayload
          }
        });
        applyServerState(res);
        if (!$('#rot-auto-switch-detect').checked) {
          state.rotationHoldUntil = 0;
          state.rotationPausedByDetection = false;
        }
        syncCurrentRotationDuration();
        $('#rotation-modal').hidden = true;
        renderHeader();
        renderLiveGrid();
        toast('Slideshow rotation updated');
      } catch (err) { toast(err.message, 'error'); }
    });

    // Tag region mode
    $('#btn-tag-region').addEventListener('click', () => {
      state.tagDrawMode = !state.tagDrawMode;
      if (state.tagDrawMode && state.layout !== 'focus' && state.layout !== '1x1') state.layout = 'focus';
      renderHeader();
      renderLiveGrid();
      if (state.tagDrawMode) toast('Click and drag a box over a person, pet, or vehicle');
    });

    // Test Event dropdown
    $('#btn-sim-menu').addEventListener('click', (e) => {
      e.stopPropagation();
      $('#sim-menu').hidden = !$('#sim-menu').hidden;
    });
    document.addEventListener('click', () => { $('#sim-menu').hidden = true; });
    $$('[data-sim]').forEach((btn) => {
      btn.addEventListener('click', () => {
        $('#sim-menu').hidden = true;
        simulateDetection(btn.dataset.sim);
      });
    });

    // Alarm banner
    $('#btn-alarm-view').addEventListener('click', () => {
      if (state.activeAlarmEvent?.cameraId) {
        state.selectedCameraId = state.activeAlarmEvent.cameraId;
        state.view = 'live';
        state.layout = 'focus';
        renderHeader();
        renderLiveGrid();
      }
    });
    $('#btn-alarm-tag').addEventListener('click', () => {
      const evt = state.activeAlarmEvent;
      if (!evt) return;
      const cam = getCameraById(evt.cameraId);
      const cropDataUrl = (!evt.cropUrl && cam && evt.bbox) ? cropFromCameraMedia(cam, evt.bbox) : null;
      openTagModal({
        eventId: evt.id,
        cameraId: evt.cameraId,
        bbox: evt.bbox,
        category: evt.category || 'person',
        cropDataUrl,
        existingCropUrl: evt.cropUrl,
        sourceText: `${evt.cameraName} · ${evt.label || evt.category}`
      });
    });
    $('#btn-alarm-dismiss').addEventListener('click', () => { $('#alarm-banner').hidden = true; });

    // Mode switch & global actions
    $('#btn-mode-toggle').addEventListener('click', async () => {
      const nextMode = state.mode === 'demo' ? 'live' : 'demo';
      if (nextMode === 'live' && !state.nvr.host) {
        openNvrModal('wizard');
        toast('Enter your EseeCloud NVR IP address to switch to Live Mode');
        return;
      }
      try {
        const updated = await api('/api/settings', { method: 'PUT', body: { mode: nextMode } });
        applyServerState(updated);
        renderHeader();
        renderLiveGrid();
        toast(nextMode === 'live' ? 'Switched to Live EseeCloud Mode' : 'Switched to Demo Mode');
      } catch (err) { toast(err.message, 'error'); }
    });

    $('#btn-nvr-setup').addEventListener('click', () => openNvrModal('wizard'));
    $('#btn-add-camera').addEventListener('click', () => openCameraModal(null));
    $('#btn-global-snapshot').addEventListener('click', async () => {
      for (const cam of enabledCameras()) await captureSnapshot(cam);
    });
    $('#btn-toggle-fullscreen').addEventListener('click', () => {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
      else document.exitFullscreen?.().catch(() => {});
    });

    // Inspector controls
    $('#btn-close-inspector').addEventListener('click', () => { state.layout = '2x2'; renderHeader(); renderLiveGrid(); });
    $('#insp-quality-main').addEventListener('click', () => { const c = getCameraById(state.selectedCameraId); if (c) { state.qualityOverrides[c.id] = 'main'; renderLiveGrid(); } });
    $('#insp-quality-sub').addEventListener('click', () => { const c = getCameraById(state.selectedCameraId); if (c) { state.qualityOverrides[c.id] = 'sub'; renderLiveGrid(); } });
    $('#insp-snapshot').addEventListener('click', () => { const c = getCameraById(state.selectedCameraId); if (c) captureSnapshot(c); });
    $('#insp-night').addEventListener('click', () => {
      const cam = getCameraById(state.selectedCameraId);
      if (!cam) return;
      state.nightOverrides[cam.id] = !cameraNight(cam);
      const tile = $(`.cam-tile[data-cam-id="${cam.id}"]`);
      if (tile) tile.classList.toggle('night-vision', state.nightOverrides[cam.id]);
      const thumb = $(`.strip-thumb[data-thumb-id="${cam.id}"]`);
      if (thumb) thumb.classList.toggle('night-vision', state.nightOverrides[cam.id]);
      renderInspector(cam);
    });
    $('#insp-zoom-in').addEventListener('click', () => {
      const cam = getCameraById(state.selectedCameraId);
      if (!cam) return;
      markInteraction();
      state.zoomLevels[cam.id] = Math.min(4, (state.zoomLevels[cam.id] || 1) + 0.5);
      applyZoomTransform(cam.id);
      renderInspector(cam);
    });
    $('#insp-zoom-reset').addEventListener('click', () => {
      const cam = getCameraById(state.selectedCameraId);
      if (!cam) return;
      state.zoomLevels[cam.id] = 1;
      applyZoomTransform(cam.id);
      renderInspector(cam);
    });
    $('#insp-edit-cam').addEventListener('click', () => { const c = getCameraById(state.selectedCameraId); if (c) openCameraModal(c); });
    $$('[data-ptz]').forEach((btn) => btn.addEventListener('click', () => sendPtz(btn.dataset.ptz)));

    // Identities events
    $$('#identity-filters .filter-pill').forEach((btn) => {
      btn.addEventListener('click', () => { state.activeIdentityFilter = btn.dataset.cat; renderIdentities(); });
    });
    $('#btn-add-identity').addEventListener('click', () => openIdentityModal(null));
    $('#ident-category').addEventListener('change', (e) => {
      populateRoleSelect($('#ident-role'), e.target.value);
      $('#ident-plate-wrap').hidden = e.target.value !== 'vehicle';
    });
    $('#identity-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = $('#ident-id').value;
      const files = $('#ident-photos-input').files;
      const dataUrls = await readFilesAsDataUrls(files);
      const payload = {
        name: $('#ident-name').value.trim(),
        category: $('#ident-category').value,
        role: $('#ident-role').value,
        alertTier: $('#ident-tier').value,
        plate: $('#ident-plate').value.trim(),
        statusTag: $('#ident-status-tag').value || 'ok',
        statusLabel: $('#ident-status-label').value.trim(),
        infoPacket: $('#ident-info-packet').value.trim(),
        notes: $('#ident-notes').value.trim()
      };
      try {
        let saved;
        if (id) {
          saved = (await api(`/api/identities/${encodeURIComponent(id)}`, { method: 'PUT', body: payload })).identity;
          for (const dataUrl of dataUrls) {
            saved = (await api(`/api/identities/${encodeURIComponent(id)}/photos`, { method: 'POST', body: { dataUrl } })).identity;
          }
          const idx = state.identities.findIndex((i) => i.id === id);
          if (idx !== -1) state.identities[idx] = saved;
          toast('Identity updated');
        } else {
          saved = (await api('/api/identities', { method: 'POST', body: { ...payload, photos: dataUrls } })).identity;
          state.identities.push(saved);
          toast('Identity added');
        }
        $('#identity-modal').hidden = true;
        renderHeader();
        renderIdentities();
      } catch (err) { toast(err.message, 'error'); }
    });
    $('#btn-delete-identity').addEventListener('click', async () => {
      const id = $('#ident-id').value;
      if (!id) return;
      try {
        await api(`/api/identities/${encodeURIComponent(id)}`, { method: 'DELETE' });
        state.identities = state.identities.filter((i) => i.id !== id);
        $('#identity-modal').hidden = true;
        renderHeader();
        renderIdentities();
        toast('Identity deleted');
      } catch (err) { toast(err.message, 'error'); }
    });

    // Tag modal events
    $('#tag-new-category').addEventListener('change', (e) => populateRoleSelect($('#tag-new-role'), e.target.value));
    $('#tag-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const pending = state.pendingTag;
      if (!pending) return;
      const existingId = $('#tag-existing-select').value;
      const newName = $('#tag-new-name').value.trim();
      const addPhoto = $('#tag-add-photo').checked;

      try {
        if (pending.eventId) {
          const res = await api(`/api/detections/${encodeURIComponent(pending.eventId)}/tag`, {
            method: 'POST',
            body: {
              identityId: existingId || null,
              newIdentity: !existingId && newName ? {
                name: newName,
                category: $('#tag-new-category').value,
                role: $('#tag-new-role').value,
                plate: $('#tag-new-plate').value.trim()
              } : null,
              cropDataUrl: pending.cropDataUrl,
              addPhoto
            }
          });
          const eIdx = state.events.findIndex((ev) => ev.id === pending.eventId);
          if (eIdx !== -1) state.events[eIdx] = res.event;
          if (state.overlayByCamera[pending.cameraId]?.id === pending.eventId) state.overlayByCamera[pending.cameraId] = res.event;
          const iIdx = state.identities.findIndex((i) => i.id === res.identity.id);
          if (iIdx !== -1) state.identities[iIdx] = res.identity;
          else state.identities.push(res.identity);
          toast(`Tagged as ${res.identity.name}`);
        } else {
          // Manual drag-to-tag directly onto an identity
          let targetIdentity;
          if (existingId) {
            if (addPhoto && pending.cropDataUrl) {
              targetIdentity = (await api(`/api/identities/${encodeURIComponent(existingId)}/photos`, { method: 'POST', body: { dataUrl: pending.cropDataUrl, source: 'manual-tag' } })).identity;
              const idx = state.identities.findIndex((i) => i.id === targetIdentity.id);
              if (idx !== -1) state.identities[idx] = targetIdentity;
            } else {
              targetIdentity = state.identities.find((i) => i.id === existingId);
            }
          } else if (newName) {
            targetIdentity = (await api('/api/identities', {
              method: 'POST',
              body: {
                name: newName,
                category: $('#tag-new-category').value,
                role: $('#tag-new-role').value,
                plate: $('#tag-new-plate').value.trim(),
                photos: addPhoto && pending.cropDataUrl ? [pending.cropDataUrl] : []
              }
            })).identity;
            state.identities.push(targetIdentity);
          } else {
            return toast('Pick an identity or enter a new name', 'error');
          }
          if (pending.cameraId && pending.bbox && targetIdentity) {
            state.overlayByCamera[pending.cameraId] = {
              id: null,
              cameraId: pending.cameraId,
              identityId: targetIdentity.id,
              label: targetIdentity.name,
              category: targetIdentity.category,
              bbox: pending.bbox
            };
          }
          toast(`Saved crop to ${targetIdentity.name}`);
        }
        $('#tag-modal').hidden = true;
        renderHeader();
        renderIdentities();
        if (state.view === 'live') renderLiveGrid();
        if (state.view === 'activity') renderEvents();
      } catch (err) { toast(err.message, 'error'); }
    });

    // Schedules events
    $('#btn-add-schedule').addEventListener('click', () => openScheduleModal(null));
    $$('#sch-days .day-pill').forEach((p) => p.addEventListener('click', () => p.classList.toggle('active')));
    $('#schedule-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = $('#sch-id').value;
      const days = $$('#sch-days .day-pill.active').map((p) => Number(p.dataset.day));
      const cameraIds = $$('#sch-cameras input:checked').map((i) => i.value);
      const payload = {
        name: $('#sch-name').value.trim(),
        startTime: $('#sch-start').value,
        endTime: $('#sch-end').value,
        days, cameraIds,
        target: $('#sch-target').value,
        action: $('#sch-action').value,
        priority: Number($('#sch-priority').value) || 50,
        enabled: $('#sch-enabled').checked,
        sound: $('#sch-sound').checked,
        snapshot: $('#sch-snapshot').checked,
        webhook: $('#sch-webhook').checked,
        lightSceneId: $('#sch-light-scene').value || null,
        notes: $('#sch-notes').value.trim()
      };
      try {
        if (id) {
          const res = await api(`/api/schedules/${encodeURIComponent(id)}`, { method: 'PUT', body: payload });
          const idx = state.schedules.findIndex((s) => s.id === id);
          if (idx !== -1) state.schedules[idx] = res.schedule;
          toast('Rule updated');
        } else {
          const res = await api('/api/schedules', { method: 'POST', body: payload });
          state.schedules.push(res.schedule);
          toast('Rule created');
        }
        $('#schedule-modal').hidden = true;
        renderHeader();
        renderSchedules();
      } catch (err) { toast(err.message, 'error'); }
    });

    // In-house Lighting Sync modal bindings
    $('#btn-lights').addEventListener('click', () => {
      renderLightsModal();
      resetSceneForm(null);
      resetLightForm(null);
      $('#lights-modal').hidden = false;
    });
    $$('#lights-modal [data-lights-tab]').forEach((tab) => tab.addEventListener('click', () => {
      $$('#lights-modal [data-lights-tab]').forEach((t) => t.classList.toggle('active', t === tab));
      $$('#lights-modal [data-lights-pane]').forEach((p) => p.classList.toggle('active', p.dataset.lightsPane === tab.dataset.lightsTab));
    }));
    $('#btn-lights-restore').addEventListener('click', async () => {
      try {
        await api('/api/lights/restore', { method: 'POST' });
        state.lighting.active = null;
        renderLightsModal();
        toast('Lights restored / turned off');
      } catch (err) { toast(err.message, 'error'); }
    });
    $('#lt-type').addEventListener('change', syncLightFormFields);
    $('#btn-reset-scene-form').addEventListener('click', () => resetSceneForm(null));
    $('#btn-reset-light-form').addEventListener('click', () => resetLightForm(null));
    $('#scene-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = $('#lsc-id').value;
      const payload = {
        name: $('#lsc-name').value.trim(),
        pattern: $('#lsc-pattern').value,
        color: $('#lsc-color').value,
        brightness: Number($('#lsc-brightness').value) || 100,
        durationSec: Number($('#lsc-duration').value) || 30,
        autoRevert: $('#lsc-autorevert').checked,
        lightIds: $$('#lsc-lights-checks input:checked').map((i) => i.value)
      };
      try {
        if (id) {
          const res = await api(`/api/lights/scenes/${encodeURIComponent(id)}`, { method: 'PUT', body: payload });
          const idx = state.lighting.scenes.findIndex((s) => s.id === id);
          if (idx !== -1) state.lighting.scenes[idx] = res.scene;
          toast('Scene updated');
        } else {
          const res = await api('/api/lights/scenes', { method: 'POST', body: payload });
          state.lighting.scenes.push(res.scene);
          toast('Scene created');
        }
        resetSceneForm(null);
        renderLightsModal();
      } catch (err) { toast(err.message, 'error'); }
    });
    $('#btn-delete-scene').addEventListener('click', async () => {
      const id = $('#lsc-id').value;
      if (!id) return;
      try {
        await api(`/api/lights/scenes/${encodeURIComponent(id)}`, { method: 'DELETE' });
        state.lighting.scenes = state.lighting.scenes.filter((s) => s.id !== id);
        resetSceneForm(null);
        renderLightsModal();
        toast('Scene deleted');
      } catch (err) { toast(err.message, 'error'); }
    });
    $('#light-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = $('#lt-id').value;
      const payload = {
        name: $('#lt-name').value.trim(),
        room: $('#lt-room').value.trim(),
        type: $('#lt-type').value,
        host: $('#lt-host').value.trim(),
        entityId: $('#lt-entity').value.trim(),
        token: $('#lt-token').value,
        onUrl: $('#lt-on-url').value.trim(),
        offUrl: $('#lt-off-url').value.trim()
      };
      try {
        if (id) {
          const res = await api(`/api/lights/${encodeURIComponent(id)}`, { method: 'PUT', body: payload });
          const idx = state.lighting.lights.findIndex((l) => l.id === id);
          if (idx !== -1) state.lighting.lights[idx] = res.light;
          toast('Light updated');
        } else {
          const res = await api('/api/lights', { method: 'POST', body: payload });
          state.lighting.lights.push(res.light);
          toast('Light added');
        }
        resetLightForm(null);
        resetSceneForm(null);
        renderLightsModal();
      } catch (err) { toast(err.message, 'error'); }
    });
    $('#btn-delete-light').addEventListener('click', async () => {
      const id = $('#lt-id').value;
      if (!id) return;
      try {
        await api(`/api/lights/${encodeURIComponent(id)}`, { method: 'DELETE' });
        state.lighting.lights = state.lighting.lights.filter((l) => l.id !== id);
        for (const s of state.lighting.scenes) s.lightIds = (s.lightIds || []).filter((lid) => lid !== id);
        resetLightForm(null);
        renderLightsModal();
        toast('Light deleted');
      } catch (err) { toast(err.message, 'error'); }
    });
    $('#btn-delete-schedule').addEventListener('click', async () => {
      const id = $('#sch-id').value;
      if (!id) return;
      try {
        await api(`/api/schedules/${encodeURIComponent(id)}`, { method: 'DELETE' });
        state.schedules = state.schedules.filter((s) => s.id !== id);
        $('#schedule-modal').hidden = true;
        renderHeader();
        renderSchedules();
        toast('Rule deleted');
      } catch (err) { toast(err.message, 'error'); }
    });

    $('#btn-run-rule-sim').addEventListener('click', async () => {
      const subject = $('#sim-rule-subject').value;
      const payload = {
        cameraId: $('#sim-rule-cam').value,
        day: Number($('#sim-rule-day').value),
        time: $('#sim-rule-time').value
      };
      if (subject.startsWith('id:')) payload.identityId = subject.slice(3);
      else payload.category = subject.split(':')[1];
      try {
        const res = await api('/api/schedules/test', { method: 'POST', body: payload });
        $('#sim-rule-output').innerHTML = `Result: <strong class="action-${escapeHtml(res.action)}">${escapeHtml(ACTION_LABELS[res.action] || res.action)}</strong> via <em>${escapeHtml(res.ruleName)}</em>${res.sound ? ' (chime)' : ''}`;
      } catch (err) { toast(err.message, 'error'); }
    });

    // Activity filters
    $$('#activity-filters .filter-pill').forEach((btn) => btn.addEventListener('click', () => { state.activeEventFilter = btn.dataset.type; renderEvents(); }));
    $('#btn-clear-events').addEventListener('click', async () => {
      await api('/api/events', { method: 'DELETE' });
      state.events = [];
      state.overlayByCamera = {};
      renderEvents();
      toast('Activity log cleared');
    });

    // Modal close helpers
    $$('[data-close-modal]').forEach((btn) => btn.addEventListener('click', () => { $(`#${btn.dataset.closeModal}`).hidden = true; }));
    $$('.modal-backdrop').forEach((b) => b.addEventListener('click', (e) => { if (e.target === b) b.hidden = true; }));

    // NVR modal tabs
    $$('#nvr-modal .modal-tab').forEach((tab) => tab.addEventListener('click', () => switchModalTab(tab.dataset.modalTab)));
    $$('input[name="nvr-protocol"]').forEach((r) => r.addEventListener('change', () => {
      $('#nvr-port').value = r.value === 'kp2p' ? 10000 : r.value === 'bubble' ? 34567 : r.value === 'eseecloud' ? 80 : 554;
      updateWizardPreview();
    }));
    ['#nvr-host', '#nvr-port', '#nvr-username'].forEach((s) => $(s).addEventListener('input', updateWizardPreview));

    $('#btn-test-nvr').addEventListener('click', async () => {
      const box = $('#nvr-test-result');
      box.hidden = false; box.className = 'test-result'; box.textContent = 'Testing reachability…';
      try {
        const res = await api('/api/nvr/test', {
          method: 'POST',
          body: {
            host: $('#nvr-host').value.trim(),
            protocol: ($('input[name="nvr-protocol"]:checked') || {}).value || 'kp2p',
            port: Number($('#nvr-port').value),
            httpPort: Number($('#nvr-http-port').value),
            username: $('#nvr-username').value.trim(),
            password: $('#nvr-password').value
          }
        });
        box.className = `test-result ${res.streamPort?.ok ? 'ok' : 'warn'}`;
        box.innerHTML =
          `<div><strong>Port ${res.port} (${escapeHtml((res.protocol || '').toUpperCase())}):</strong> ${res.streamPort?.ok ? 'OK' : 'Unreachable'} (${res.streamPort?.latencyMs || 0} ms) — ${escapeHtml(res.streamPort?.detail || '')}</div>` +
          (res.ffmpeg ? `<div><strong>ffmpeg:</strong> ${res.ffmpeg.available ? 'Ready' : 'Missing — run INSTALL-AUNTIES-EYES.bat to install'}</div>` : '') +
          (res.protocol === 'kp2p' ? `<div><strong>Local password file:</strong> ${res.hasKp2pPassword ? 'Saved (data/kp2p.pass)' : 'Not saved yet — enter password above and click Apply'}</div>` : '') +
          (res.snapshot ? `<div><strong>Snapshot CGI:</strong> ${escapeHtml(res.snapshot.detail)}</div>` : '');
      } catch (err) { box.className = 'test-result warn'; box.textContent = err.message; }
    });

    $('#btn-apply-nvr').addEventListener('click', async () => {
      const host = $('#nvr-host').value.trim();
      if (!host) return toast('Enter your EseeCloud NVR IP address', 'error');
      try {
        const res = await api('/api/nvr/apply', {
          method: 'POST',
          body: {
            host,
            protocol: ($('input[name="nvr-protocol"]:checked') || {}).value || 'kp2p',
            port: Number($('#nvr-port').value),
            httpPort: Number($('#nvr-http-port').value),
            channels: Number($('#nvr-channels').value),
            username: $('#nvr-username').value.trim(),
            password: $('#nvr-password').value,
            kp2pTranscode: $('#nvr-kp2p-h264')?.checked ? 'h264' : 'copy',
            switchToLive: true
          }
        });
        applyServerState(res);
        $('#nvr-modal').hidden = true;
        renderHeader(); renderLiveGrid();
        toast(res.sync?.synced ? 'Connected & synced with go2rtc' : 'Saved NVR config & updated go2rtc.yaml');
      } catch (err) { toast(err.message, 'error'); }
    });

    $('#btn-test-webhook').addEventListener('click', async () => {
      try {
        const res = await api('/api/settings/test-webhook', {
          method: 'POST',
          body: { webhookUrl: $('#pref-webhook-url').value.trim(), webhookFormat: $('#pref-webhook-format').value }
        });
        toast(res.ok ? `Webhook sent (HTTP ${res.status})` : `Webhook failed (HTTP ${res.status})`, res.ok ? 'info' : 'error');
      } catch (err) { toast(err.message, 'error'); }
    });

    $('#btn-save-alerts').addEventListener('click', async () => {
      try {
        const res = await api('/api/settings', {
          method: 'PUT',
          body: {
            notifications: {
              webhookUrl: $('#pref-webhook-url').value.trim(),
              webhookFormat: $('#pref-webhook-format').value,
              aiWorkerUrl: $('#pref-ai-url').value.trim(),
              soundEnabled: $('#pref-sound-enabled').checked
            }
          }
        });
        applyServerState(res);
        toast('Alert & AI settings saved');
      } catch (err) { toast(err.message, 'error'); }
    });

    $('#btn-copy-yaml').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText($('#yaml-preview').textContent); toast('Copied go2rtc.yaml'); }
      catch { toast('Copy blocked by browser', 'error'); }
    });

    $('#btn-save-prefs').addEventListener('click', async () => {
      try {
        const res = await api('/api/settings', {
          method: 'PUT',
          body: {
            siteName: $('#pref-site-name').value.trim(),
            defaultLayout: $('#pref-default-layout').value,
            cycleSeconds: Number($('#pref-cycle-seconds').value)
          }
        });
        applyServerState(res);
        state.layout = $('#pref-default-layout').value;
        $('#nvr-modal').hidden = true;
        renderHeader(); renderLiveGrid();
        toast('Preferences saved');
      } catch (err) { toast(err.message, 'error'); }
    });

    // Camera modal
    $('#cam-protocol').addEventListener('change', syncCustomUrlFields);
    $('#camera-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = $('#cam-id').value;
      const payload = {
        name: $('#cam-name').value.trim(),
        location: $('#cam-location').value.trim(),
        protocol: $('#cam-protocol').value,
        channel: Number($('#cam-channel').value) || 0,
        host: $('#cam-host').value.trim(),
        port: Number($('#cam-port').value) || 0,
        username: $('#cam-username').value.trim(),
        password: $('#cam-password').value,
        customMainUrl: $('#cam-custom-main').value.trim(),
        customSubUrl: $('#cam-custom-sub').value.trim(),
        snapshotUrl: $('#cam-snapshot-url').value.trim(),
        preferredQuality: $('#cam-quality').value,
        enabled: $('#cam-enabled').checked,
        ptzEnabled: $('#cam-ptz').checked,
        audioEnabled: $('#cam-audio').checked
      };
      try {
        if (id) await api(`/api/cameras/${encodeURIComponent(id)}`, { method: 'PUT', body: payload });
        else await api('/api/cameras', { method: 'POST', body: payload });
        applyServerState(await api('/api/state'));
        $('#camera-modal').hidden = true;
        renderHeader(); renderLiveGrid();
        toast(id ? 'Camera updated' : 'Camera added');
      } catch (err) { toast(err.message, 'error'); }
    });
    $('#btn-delete-cam').addEventListener('click', async () => {
      const id = $('#cam-id').value;
      if (!id) return;
      try {
        await api(`/api/cameras/${encodeURIComponent(id)}`, { method: 'DELETE' });
        applyServerState(await api('/api/state'));
        $('#camera-modal').hidden = true;
        renderHeader(); renderLiveGrid();
        toast('Camera deleted');
      } catch (err) { toast(err.message, 'error'); }
    });

    // Lightbox delete
    $('#lightbox-delete').addEventListener('click', async () => {
      const snap = state.lightboxSnapshot;
      if (!snap) return;
      try {
        await api(`/api/snapshots/${encodeURIComponent(snap.filename)}`, { method: 'DELETE' });
        state.snapshots = state.snapshots.filter((s) => s.filename !== snap.filename);
        $('#lightbox-modal').hidden = true;
        renderHeader(); renderSnapshots();
        toast('Snapshot deleted');
      } catch (err) { toast(err.message, 'error'); }
    });

    // Stop Auntie's Eyes server directly from browser (localhost only)
    $('#btn-stop-server')?.addEventListener('click', async () => {
      if (!confirm("Stop Auntie's Eyes and go2rtc on this PC?\n\nYou can start it back up anytime using your \"Start Auntie's Eyes\" Desktop shortcut.")) return;
      try {
        await api('/api/server/stop', { method: 'POST' });
        stopAllPlayers();
        const ov = $('#stopped-overlay');
        if (ov) ov.hidden = false;
      } catch (err) {
        toast(err.message || 'Could not stop server from here', 'error');
      }
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      if (e.target.matches('input, textarea, select')) return;
      if (e.key === 'Escape') {
        if (state.tagDrawMode) { state.tagDrawMode = false; renderHeader(); renderLiveGrid(); return; }
        const openModal = $('.modal-backdrop:not([hidden])');
        if (openModal) openModal.hidden = true;
        return;
      }
      if ($('.modal-backdrop:not([hidden])')) return;

      const cams = enabledCameras();
      if (/^[1-9]$/.test(e.key)) {
        const idx = Number(e.key) - 1;
        if (cams[idx]) { state.selectedCameraId = cams[idx].id; state.layout = 'focus'; state.view = 'live'; syncCurrentRotationDuration(); renderHeader(); renderLiveGrid(); }
      } else if (e.key === ' ') {
        e.preventDefault();
        state.rotationPlaying ? stopRotation() : startRotation();
      } else if (e.key.toLowerCase() === 't') {
        $('#btn-tag-region').click();
      } else if (e.key.toLowerCase() === 'g') {
        state.layout = '2x2'; state.view = 'live'; renderHeader(); renderLiveGrid();
      } else if (e.key.toLowerCase() === 'e') {
        $('#btn-emergency')?.click();
      } else if (e.key.toLowerCase() === 'f') {
        $('#btn-toggle-fullscreen').click();
      } else if (e.key.toLowerCase() === 's') {
        const c = getCameraById(state.selectedCameraId); if (c) captureSnapshot(c);
      } else if (e.key === 'ArrowRight') {
        advanceSlide(1);
      } else if (e.key === 'ArrowLeft') {
        advanceSlide(-1);
      }
    });
  }

  window.EseeBridge = {
    getState: () => ({
      layout: state.layout,
      view: state.view,
      mode: state.mode,
      selectedCameraId: state.selectedCameraId,
      cameras: enabledCameras().map((c) => ({
        id: c.id,
        name: c.name,
        channel: c.channel,
        location: c.location,
        demoImage: c.demoImage,
        lastFrame: c.lastFrame
      }))
    }),
    focusCamera: (camId, keepLayout = false) => {
      const c = getCameraById(camId);
      if (!c) return;
      state.selectedCameraId = c.id;
      if (!keepLayout) state.layout = 'focus';
      state.view = 'live';
      syncCurrentRotationDuration();
      renderHeader();
      renderLiveGrid();
    },
    setLayout: (layout) => {
      state.layout = layout;
      state.view = 'live';
      renderHeader();
      renderLiveGrid();
    },
    setAllQuality: (quality) => {
      for (const c of enabledCameras()) {
        state.qualityOverrides[c.id] = quality;
      }
      renderLiveGrid();
    },
    clearQualityOverrides: () => {
      state.qualityOverrides = {};
      renderLiveGrid();
    },
    renderLive: () => {
      renderHeader();
      renderLiveGrid();
    },
    updateLastFrame: (camId, lastFrame) => {
      const c = getCameraById(camId);
      if (c && lastFrame) c.lastFrame = lastFrame;
    },
    isDetectionHoldActive: () => Date.now() < state.rotationHoldUntil || Boolean(state.autoAllLiveActive),
    isRotating: () => Boolean(state.rotationPlaying),
    setAutoAllLive: (active, triggerCameraId = null) => applyAutoAllLiveState(Boolean(active), triggerCameraId),
    toast
  };

  setInterval(() => {
    if (state.autoAllLiveActive && state.rotationHoldUntil > 0 && Date.now() >= state.rotationHoldUntil) {
      applyAutoAllLiveState(false);
    } else if (state.rotationPausedByDetection && state.rotationHoldUntil > 0 && Date.now() >= state.rotationHoldUntil) {
      state.rotationPausedByDetection = false;
      updateRotationProgressUi();
    }
  }, 1000);

  init();
})();
