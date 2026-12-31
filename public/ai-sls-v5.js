/* EseeView v5 — Browser Live Object AI (COCO-SSD), Experimental SLS 2D Pose Tracker (MoveNet + Offline Fallback), & Talkbox (VOP2P + Spirit-Box) */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const COCO_MAP = {
    person: 'person',
    dog: 'pet',
    cat: 'pet',
    car: 'vehicle',
    truck: 'vehicle',
    bus: 'vehicle',
    motorcycle: 'vehicle'
  };

  // Standard MoveNet 17-keypoint bone pairs for classic Kinect SLS stick-figure overlay
  const POSE_EDGES = [
    [0, 1], [0, 2], [1, 3], [2, 4],
    [5, 6], [5, 7], [7, 9], [6, 8], [8, 10],
    [5, 11], [6, 12], [11, 12],
    [11, 13], [13, 15], [12, 14], [14, 16]
  ];

  const v5 = {
    liveAiOn: localStorage.getItem('esee_live_ai') === '1',
    slsOn: false,
    talkboxOpen: false,
    slsDropOnMap: true,
    cocoModel: null,
    cocoLoading: false,
    poseDetector: null,
    poseLoading: false,
    poseOfflineFallback: false,
    aiTimer: null,
    poseTimer: null,
    lastAlertByKey: new Map(), // `${camId}:${cat}` -> ts
    lastTrackByKey: new Map(),
    lastSlsMapAt: 0,
    prevMotionFrame: new Map(), // camId -> Float32Array
    // Talkback (VOP2P) state
    talking: false,
    talkStream: null,
    talkCtx: null,
    talkNode: null,
    talkChannel: 0,
    // Spirit-Box Web Audio state
    sbOn: false,
    sbCtx: null,
    sbGain: null,
    sbFilter: null,
    sbSource: null,
    sbAnalyser: null,
    sbSweepTimer: null,
    sbRaf: null,
    sbSpeed: 6,
    sbVolume: 0.25
  };

  function toast(msg, type = 'info') {
    if (window.EseeBridge?.toast) return window.EseeBridge.toast(msg, type);
    console.log(`[v5] ${msg}`);
  }

  async function api(url, opts = {}) {
    const init = {
      method: opts.method || 'GET',
      headers: opts.headers ? { ...opts.headers } : {}
    };
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    const res = await fetch(url, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function loadScriptOnce(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector(`script[data-lazy="${src}"]`)) return resolve();
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.dataset.lazy = src;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error(`Failed to load ${src}`));
      document.head.appendChild(s);
    });
  }

  function ensureTileCanvas(tile) {
    const host = $('.cam-stage', tile) || tile;
    let c = $('.ai-sls-canvas', host);
    if (!c) {
      c = document.createElement('canvas');
      c.className = 'ai-sls-canvas';
      host.appendChild(c);
    }
    const rect = host.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    return c;
  }

  function clearAllCanvases() {
    $$('.ai-sls-canvas').forEach((c) => {
      c.getContext('2d')?.clearRect(0, 0, c.width, c.height);
    });
  }

  function mediaReady(media) {
    if (!media) return false;
    if (media.tagName === 'VIDEO') return media.readyState >= 2 && media.videoWidth > 0 && media.videoHeight > 0;
    if (media.tagName === 'IMG') {
      const src = media.currentSrc || media.src || '';
      return media.complete && media.naturalWidth > 0 && !src.includes('/last-frame');
    }
    return false;
  }

  function mediaSize(media) {
    return {
      w: media.videoWidth || media.naturalWidth || 0,
      h: media.videoHeight || media.naturalHeight || 0
    };
  }

  function syncTopbarPills() {
    const aiBtn = $('#btn-live-ai');
    const slsBtn = $('#btn-sls-mode');
    const tbBtn = $('#btn-talkbox');
    if (aiBtn) {
      aiBtn.classList.toggle('ai-on', v5.liveAiOn);
      const lbl = $('span:last-child', aiBtn);
      if (lbl) lbl.textContent = v5.cocoLoading ? 'AI Loading…' : (v5.liveAiOn ? 'Live AI ON' : 'Live AI');
    }
    if (slsBtn) {
      slsBtn.classList.toggle('sls-on', v5.slsOn);
      const lbl = $('span:last-child', slsBtn);
      if (lbl) lbl.textContent = v5.poseLoading ? 'SLS Loading…' : (v5.slsOn ? 'SLS ON' : 'SLS Mode');
    }
    if (tbBtn) tbBtn.classList.toggle('talk-on', v5.talkboxOpen);
    document.body.classList.toggle('sls-skin', v5.slsOn);
  }

  // ---------- Browser Real-Time Object Tracking (COCO-SSD) ----------
  async function ensureCocoModel() {
    if (v5.cocoModel) return v5.cocoModel;
    if (v5.cocoLoading) return null;
    v5.cocoLoading = true;
    syncTopbarPills();
    try {
      toast('Loading browser Live AI model (first time only)…');
      await loadScriptOnce('https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js');
      await loadScriptOnce('https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js');
      v5.cocoModel = await window.cocoSsd.load({ base: 'lite_mobilenet_v2' });
      toast('Browser Live AI ready — tracking people, pets & vehicles onto map!');
      return v5.cocoModel;
    } catch (err) {
      toast(`Could not load browser AI model (offline?): ${err.message}. You can install local Python AI by re-running INSTALL-AUNTIES-EYES.bat (or Start Menu -> Auntie's Eyes -> Setup Python AI).`, 'error');
      v5.liveAiOn = false;
      localStorage.setItem('esee_live_ai', '0');
      return null;
    } finally {
      v5.cocoLoading = false;
      syncTopbarPills();
    }
  }

  async function runLiveAiTick() {
    if (!v5.liveAiOn || !v5.cocoModel) return;
    if ($('.view-section.active')?.id !== 'view-live') return;
    const bridgeState = window.EseeBridge?.getState();
    const isDemo = bridgeState?.mode === 'demo';
    const tiles = $$('.camera-grid .cam-tile');

    for (const tile of tiles) {
      const camId = tile.dataset.camId;
      const media = $('.cam-media', tile);
      if (!camId || !mediaReady(media)) continue;
      if (isDemo && (media.src || '').includes('/demo/')) {
        // Still allow testing detection box overlay visually in demo mode without firing real alarms
      }
      const { w: mw, h: mh } = mediaSize(media);
      if (!mw || !mh) continue;
      let preds = [];
      try {
        preds = await v5.cocoModel.detect(media, 6, 0.58);
      } catch {
        continue;
      }

      const canvas = ensureTileCanvas(tile);
      const ctx = canvas.getContext('2d');
      if (!v5.slsOn) ctx.clearRect(0, 0, canvas.width, canvas.height);

      for (const p of preds) {
        const category = COCO_MAP[p.class];
        if (!category) continue;
        const [px, py, pw, ph] = p.bbox;
        const bbox = {
          x: Math.max(0, Math.min(1, px / mw)),
          y: Math.max(0, Math.min(1, py / mh)),
          w: Math.max(0.02, Math.min(1, pw / mw)),
          h: Math.max(0.02, Math.min(1, ph / mh))
        };

        // Crisp detection box overlay
        const col = category === 'vehicle' ? '#60a5fa' : category === 'pet' ? '#2dd4bf' : '#38bdf8';
        ctx.strokeStyle = col;
        ctx.lineWidth = 2;
        ctx.strokeRect(bbox.x * canvas.width, bbox.y * canvas.height, bbox.w * canvas.width, bbox.h * canvas.height);
        const lbl = `${p.class} ${Math.round(p.score * 100)}%`;
        ctx.font = '600 11px Inter, sans-serif';
        const tw = ctx.measureText(lbl).width + 10;
        const lx = bbox.x * canvas.width;
        const ly = Math.max(18, bbox.y * canvas.height - 4);
        ctx.fillStyle = 'rgba(10,16,23,0.85)';
        ctx.fillRect(lx, ly - 15, tw, 17);
        ctx.fillStyle = col;
        ctx.fillText(lbl, lx + 5, ly - 3);

        const key = `${camId}:${category}`;
        const now = Date.now();
        // Smooth map tracking update every ~1.0s
        if (now - (v5.lastTrackByKey.get(key) || 0) >= 1000) {
          v5.lastTrackByKey.set(key, now);
          api('/api/map/track', {
            method: 'POST',
            body: {
              cameraId: camId,
              category,
              label: p.class.charAt(0).toUpperCase() + p.class.slice(1),
              bbox,
              trackId: `live_${category}`
            }
          }).catch(() => {});
        }
        // Send verification frame every ~2.5s so server verifier checks multi-frame persistence, motion & FP memory (skip in Demo mode)
        if (!isDemo && now - (v5.lastAlertByKey.get(key) || 0) >= 2500) {
          v5.lastAlertByKey.set(key, now);
          api('/api/detections', {
            method: 'POST',
            body: {
              cameraId: camId,
              category,
              label: `Detected ${p.class}`,
              confidence: Number(p.score.toFixed(3)),
              bbox,
              source: 'browser_coco',
              trackId: `live_${category}`
            }
          }).catch(() => {});
        }
      }
    }
  }

  async function toggleLiveAi() {
    v5.liveAiOn = !v5.liveAiOn;
    localStorage.setItem('esee_live_ai', v5.liveAiOn ? '1' : '0');
    syncTopbarPills();
    if (v5.liveAiOn) {
      const m = await ensureCocoModel();
      if (!m) return;
      if (v5.aiTimer) clearInterval(v5.aiTimer);
      v5.aiTimer = setInterval(runLiveAiTick, 1100);
      runLiveAiTick();
    } else {
      if (v5.aiTimer) { clearInterval(v5.aiTimer); v5.aiTimer = null; }
      if (!v5.slsOn) clearAllCanvases();
      toast('Browser Live AI paused');
    }
  }

  // ---------- Experimental SLS / Gait 2D Pose Tracker (MoveNet + Offline Fallback) ----------
  async function ensurePoseDetector() {
    if (v5.poseDetector || v5.poseOfflineFallback) return true;
    if (v5.poseLoading) return false;
    v5.poseLoading = true;
    syncTopbarPills();
    try {
      await loadScriptOnce('https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js');
      await loadScriptOnce('https://cdn.jsdelivr.net/npm/@tensorflow-models/pose-detection@2.1.3/dist/pose-detection.min.js');
      v5.poseDetector = await window.poseDetection.createDetector(
        window.poseDetection.SupportedModels.MoveNet,
        { modelType: window.poseDetection.movenet.modelType.SINGLEPOSE_LIGHTNING }
      );
      toast('SLS 2D Pose Tracker ready (experimental visual mode)');
      return true;
    } catch (err) {
      v5.poseOfflineFallback = true;
      toast('Using offline motion stick-figure fallback (experimental SLS mode)');
      return true;
    } finally {
      v5.poseLoading = false;
      syncTopbarPills();
    }
  }

  function drawStickSkeleton(ctx, keypoints, sx, sy, labelText) {
    ctx.save();
    ctx.strokeStyle = '#39ff14';
    ctx.fillStyle = '#a6ff96';
    ctx.lineWidth = 2.6;
    ctx.shadowColor = '#39ff14';
    ctx.shadowBlur = 10;

    for (const [a, b] of POSE_EDGES) {
      const ka = keypoints[a];
      const kb = keypoints[b];
      if (!ka || !kb || (ka.score ?? 1) < 0.25 || (kb.score ?? 1) < 0.25) continue;
      ctx.beginPath();
      ctx.moveTo(ka.x * sx, ka.y * sy);
      ctx.lineTo(kb.x * sx, kb.y * sy);
      ctx.stroke();
    }

    for (const kp of keypoints) {
      if ((kp.score ?? 1) < 0.25) continue;
      ctx.beginPath();
      ctx.arc(kp.x * sx, kp.y * sy, 3.6, 0, Math.PI * 2);
      ctx.fill();
    }

    if (keypoints[0] && labelText) {
      ctx.shadowBlur = 0;
      ctx.font = '700 11px "JetBrains Mono", monospace';
      const lx = Math.max(8, keypoints[0].x * sx - 36);
      const ly = Math.max(18, keypoints[0].y * sy - 18);
      ctx.fillStyle = 'rgba(2, 16, 6, 0.85)';
      ctx.fillRect(lx, ly - 13, 108, 16);
      ctx.fillStyle = '#39ff14';
      ctx.fillText(labelText, lx + 4, ly - 1);
    }
    ctx.restore();
  }

  function estimateOfflineMotionPose(camId, media) {
    const sw = 64, sh = 36;
    const off = document.createElement('canvas');
    off.width = sw; off.height = sh;
    const octx = off.getContext('2d', { willReadFrequently: true });
    try { octx.drawImage(media, 0, 0, sw, sh); } catch { return null; }
    const data = octx.getImageData(0, 0, sw, sh).data;
    const gray = new Float32Array(sw * sh);
    for (let i = 0; i < sw * sh; i++) {
      gray[i] = data[i * 4] * 0.3 + data[i * 4 + 1] * 0.59 + data[i * 4 + 2] * 0.11;
    }
    const prev = v5.prevMotionFrame.get(camId);
    v5.prevMotionFrame.set(camId, gray);
    if (!prev) return null;

    let minX = sw, maxX = 0, minY = sh, maxY = 0, hits = 0;
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const diff = Math.abs(gray[y * sw + x] - prev[y * sw + x]);
        if (diff > 22) {
          hits++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (hits < 8 || maxY - minY < 5) return null;
    const { w: mw, h: mh } = mediaSize(media);
    const cx = ((minX + maxX) / 2 / sw) * mw;
    const top = (minY / sh) * mh;
    const bot = (maxY / sh) * mh;
    const span = Math.max(24, (maxX - minX) / sw * mw);
    const h = Math.max(60, bot - top);
    const pts = [];
    for (let i = 0; i < 17; i++) pts.push({ x: cx, y: top + h * 0.5, score: 0.9 });
    pts[0] = { x: cx, y: top + h * 0.1, score: 0.9 };
    pts[5] = { x: cx - span * 0.28, y: top + h * 0.28, score: 0.9 };
    pts[6] = { x: cx + span * 0.28, y: top + h * 0.28, score: 0.9 };
    pts[7] = { x: cx - span * 0.42, y: top + h * 0.45, score: 0.9 };
    pts[8] = { x: cx + span * 0.42, y: top + h * 0.45, score: 0.9 };
    pts[9] = { x: cx - span * 0.48, y: top + h * 0.6, score: 0.9 };
    pts[10] = { x: cx + span * 0.48, y: top + h * 0.6, score: 0.9 };
    pts[11] = { x: cx - span * 0.2, y: top + h * 0.58, score: 0.9 };
    pts[12] = { x: cx + span * 0.2, y: top + h * 0.58, score: 0.9 };
    pts[13] = { x: cx - span * 0.22, y: top + h * 0.78, score: 0.9 };
    pts[14] = { x: cx + span * 0.22, y: top + h * 0.78, score: 0.9 };
    pts[15] = { x: cx - span * 0.25, y: bot, score: 0.9 };
    pts[16] = { x: cx + span * 0.25, y: bot, score: 0.9 };
    return { keypoints: pts, score: 0.6 };
  }

  async function runSlsPoseTick() {
    if (!v5.slsOn || document.hidden) return;
    if ($('.view-section.active')?.id !== 'view-live') return;
    const tile = $('.camera-grid .cam-tile.selected') || $('.camera-grid .cam-tile');
    if (!tile) return;
    const camId = tile.dataset.camId;
    const media = $('.cam-media', tile);
    if (!camId || !mediaReady(media)) return;
    const { w: mw, h: mh } = mediaSize(media);
    if (!mw || !mh) return;

    const canvas = ensureTileCanvas(tile);
    const ctx = canvas.getContext('2d');
    if (!v5.liveAiOn) ctx.clearRect(0, 0, canvas.width, canvas.height);

    const sx = canvas.width / mw;
    const sy = canvas.height / mh;

    let pose = null;
    if (v5.poseDetector) {
      try {
        const list = await v5.poseDetector.estimatePoses(media);
        if (list && list[0] && (list[0].score ?? 0) >= 0.22) pose = list[0];
      } catch { /* ignore */ }
    } else if (v5.poseOfflineFallback) {
      pose = estimateOfflineMotionPose(camId, media);
    }

    // Subtle SLS targeting HUD corners
    ctx.save();
    ctx.strokeStyle = 'rgba(57, 255, 20, 0.5)';
    ctx.lineWidth = 1.5;
    const m = 14, len = 22;
    [[m, m, 1, 1], [canvas.width - m, m, -1, 1], [m, canvas.height - m, 1, -1], [canvas.width - m, canvas.height - m, -1, -1]].forEach(([x, y, dx, dy]) => {
      ctx.beginPath(); ctx.moveTo(x, y + dy * len); ctx.lineTo(x, y); ctx.lineTo(x + dx * len, y); ctx.stroke();
    });
    ctx.restore();

    if (pose) {
      drawStickSkeleton(ctx, pose.keypoints, sx, sy, `SLS ${Math.round((pose.score || 0.6) * 100)}%`);
      if (v5.slsDropOnMap && Date.now() - v5.lastSlsMapAt >= 2000) {
        v5.lastSlsMapAt = Date.now();
        const valid = pose.keypoints.filter((k) => (k.score ?? 1) >= 0.25);
        if (valid.length >= 4) {
          const avgX = valid.reduce((a, k) => a + k.x, 0) / valid.length / mw;
          const maxY = Math.max(...valid.map((k) => k.y)) / mh;
          api('/api/sls/figure', {
            method: 'POST',
            body: {
              cameraId: camId,
              label: 'SLS Figure',
              framePt: { x: Math.max(0.05, Math.min(0.95, avgX)), y: Math.max(0.1, Math.min(0.95, maxY)) }
            }
          }).catch(() => {});
        }
      }
    }
  }

  async function toggleSlsMode() {
    v5.slsOn = !v5.slsOn;
    if (v5.slsOn) {
      v5.talkboxOpen = true;
      $('#talkbox-panel').hidden = false;
      syncTopbarPills();
      await ensurePoseDetector();
      if (v5.poseTimer) clearInterval(v5.poseTimer);
      v5.poseTimer = setInterval(runSlsPoseTick, 240);
      runSlsPoseTick();
    } else {
      if (v5.poseTimer) { clearInterval(v5.poseTimer); v5.poseTimer = null; }
      clearAllCanvases();
      stopSpiritBox();
      syncTopbarPills();
    }
  }

  // ---------- Pure-JS G.711 A-law Encoder (for VOP2P 8 kHz Mono Camera Speaker) ----------
  function linearToAlaw(sample) {
    let s = Math.max(-32768, Math.min(32767, Math.round(sample)));
    const sign = s < 0 ? 0 : 0x80;
    if (s < 0) s = -s;
    if (s > 32767) s = 32767;
    let exp = 7;
    for (let mask = 0x4000; (s & mask) === 0 && exp > 0; exp--, mask >>= 1) {}
    const mantissa = (s >> (exp === 0 ? 4 : exp + 3)) & 0x0f;
    return (sign | (exp << 4) | mantissa) ^ 0x55;
  }

  function floatToAlaw8k(float32, srcRate) {
    const ratio = srcRate / 8000;
    const outLen = Math.max(1, Math.floor(float32.length / ratio));
    const out = new Uint8Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const idx = Math.min(float32.length - 1, Math.floor(i * ratio));
      out[i] = linearToAlaw(float32[idx] * 32767);
    }
    return out;
  }

  function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function activeCameraInfo() {
    const st = window.EseeBridge?.getState();
    const cam = (st?.cameras || []).find((c) => c.id === st.selectedCameraId) || st?.cameras?.[0] || null;
    return cam;
  }

  async function startPushToTalk() {
    if (v5.talking) return;
    const cam = activeCameraInfo();
    const ch = Number(cam?.channel) || 0;
    v5.talkChannel = ch;
    const btn = $('#tb-ptt-btn');
    const stEl = $('#tb-talk-status');
    try {
      const callRes = await api(`/api/talk/${ch}/call`, { method: 'POST', body: { priority: 'normal', timeoutSec: 30 } });
      if (!callRes.ok) {
        if (stEl) stEl.textContent = callRes.error || 'Open camera live first';
        return toast(callRes.error || 'Camera talkback unavailable', 'error');
      }
      v5.talkStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      v5.talkCtx = new (window.AudioContext || window.webkitAudioContext)();
      const src = v5.talkCtx.createMediaStreamSource(v5.talkStream);
      const proc = v5.talkCtx.createScriptProcessor(2048, 1, 1);
      v5.talkNode = proc;
      v5.talking = true;
      btn?.classList.add('talking');
      if (btn) btn.textContent = `● Live on CH${ch + 1} — Release to stop`;
      if (stEl) stEl.textContent = `CH${ch + 1} VOP2P talking…`;

      proc.onaudioprocess = (ev) => {
        if (!v5.talking) return;
        const input = ev.inputBuffer.getChannelData(0);
        let peak = 0;
        for (let i = 0; i < input.length; i++) peak = Math.max(peak, Math.abs(input[i]));
        const meter = $('#tb-meter-fill');
        if (meter) meter.style.width = `${Math.min(100, Math.round(peak * 180))}%`;
        const alaw = floatToAlaw8k(input, v5.talkCtx.sampleRate);
        api(`/api/talk/${ch}/audio`, { method: 'POST', body: { alawBase64: bytesToBase64(alaw) } }).catch(() => {});
      };
      src.connect(proc);
      proc.connect(v5.talkCtx.destination);
    } catch (err) {
      if (stEl) stEl.textContent = err.message;
      toast(`Talkback error: ${err.message}`, 'error');
      stopPushToTalk();
    }
  }

  async function stopPushToTalk() {
    const wasTalking = v5.talking;
    v5.talking = false;
    const btn = $('#tb-ptt-btn');
    const meter = $('#tb-meter-fill');
    const stEl = $('#tb-talk-status');
    btn?.classList.remove('talking');
    if (btn) btn.textContent = 'Hold to Talk (or hold V)';
    if (meter) meter.style.width = '0%';
    try { v5.talkNode?.disconnect(); } catch {}
    try { v5.talkStream?.getTracks().forEach((t) => t.stop()); } catch {}
    try { v5.talkCtx?.close(); } catch {}
    v5.talkNode = null; v5.talkStream = null; v5.talkCtx = null;
    if (wasTalking) {
      await api(`/api/talk/${v5.talkChannel}/hangup`, { method: 'POST' }).catch(() => {});
      if (stEl) stEl.textContent = 'Ready (local browser mic)';
    }
  }

  function speakQuickPhrase(text) {
    const clean = String(text || '').trim();
    if (!clean) return;
    try {
      window.speechSynthesis?.cancel();
      const u = new SpeechSynthesisUtterance(clean);
      u.rate = 0.96;
      window.speechSynthesis?.speak(u);
      toast(`Spoke prompt: "${clean}"`);
    } catch {
      toast('Browser speech synthesis unavailable', 'error');
    }
  }

  // ---------- Synthesized Spirit-Box Radio Sweep (Browser Audio, Fun/Experimental) ----------
  function drawSbWave() {
    const canvas = $('#tb-wave-canvas');
    if (!canvas || !v5.sbOn || !v5.sbAnalyser) return;
    const ctx = canvas.getContext('2d');
    const data = new Uint8Array(v5.sbAnalyser.frequencyBinCount);
    v5.sbAnalyser.getByteTimeDomainData(data);
    ctx.fillStyle = '#020804';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#39ff14';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    const slice = canvas.width / data.length;
    for (let i = 0; i < data.length; i++) {
      const y = (data[i] / 255) * canvas.height;
      if (i === 0) ctx.moveTo(0, y);
      else ctx.lineTo(i * slice, y);
    }
    ctx.stroke();
    v5.sbRaf = requestAnimationFrame(drawSbWave);
  }

  function startSpiritBox() {
    if (v5.sbOn) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      const bufSize = ctx.sampleRate * 2;
      const buf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < bufSize; i++) data[i] = Math.random() * 2 - 1;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 1100;
      filter.Q.value = 6;

      const gain = ctx.createGain();
      gain.gain.value = v5.sbVolume * 0.25;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;

      src.connect(filter);
      filter.connect(gain);
      gain.connect(analyser);
      analyser.connect(ctx.destination);
      src.start();

      v5.sbCtx = ctx; v5.sbSource = src; v5.sbFilter = filter; v5.sbGain = gain; v5.sbAnalyser = analyser;
      v5.sbOn = true;

      const updateSweep = () => {
        if (v5.sbSweepTimer) clearInterval(v5.sbSweepTimer);
        const ms = Math.max(70, Math.round(620 - v5.sbSpeed * 52));
        v5.sbSweepTimer = setInterval(() => {
          if (!v5.sbFilter || !v5.sbCtx) return;
          const freq = 420 + Math.random() * 2800;
          v5.sbFilter.frequency.setTargetAtTime(freq, v5.sbCtx.currentTime, 0.025);
          v5.sbFilter.Q.setTargetAtTime(4 + Math.random() * 8, v5.sbCtx.currentTime, 0.025);
        }, ms);
      };
      updateSweep();
      const sbBtn = $('#tb-sb-toggle');
      if (sbBtn) { sbBtn.textContent = '■ Stop Spirit-Box Sweep'; sbBtn.classList.add('active'); }
      drawSbWave();
    } catch (err) {
      toast(`Audio error: ${err.message}`, 'error');
    }
  }

  function stopSpiritBox() {
    v5.sbOn = false;
    if (v5.sbSweepTimer) { clearInterval(v5.sbSweepTimer); v5.sbSweepTimer = null; }
    if (v5.sbRaf) { cancelAnimationFrame(v5.sbRaf); v5.sbRaf = null; }
    try { v5.sbSource?.stop(); } catch {}
    try { v5.sbCtx?.close(); } catch {}
    v5.sbSource = null; v5.sbCtx = null; v5.sbFilter = null; v5.sbGain = null; v5.sbAnalyser = null;
    const sbBtn = $('#tb-sb-toggle');
    if (sbBtn) { sbBtn.textContent = '▶ Start Spirit-Box Sweep'; sbBtn.classList.remove('active'); }
    const canvas = $('#tb-wave-canvas');
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#020804';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
  }

  function syncTalkboxCameraLabel() {
    const cam = activeCameraInfo();
    const lbl = $('#tb-cam-label');
    if (lbl) lbl.textContent = cam ? `CH${Number(cam.channel) + 1} · ${cam.name}` : 'No camera selected';
  }

  function bindEvents() {
    $('#btn-live-ai')?.addEventListener('click', toggleLiveAi);
    $('#btn-sls-mode')?.addEventListener('click', toggleSlsMode);
    $('#btn-talkbox')?.addEventListener('click', () => {
      v5.talkboxOpen = !v5.talkboxOpen;
      $('#talkbox-panel').hidden = !v5.talkboxOpen;
      syncTalkboxCameraLabel();
      syncTopbarPills();
    });
    $('#tb-close-btn')?.addEventListener('click', () => {
      v5.talkboxOpen = false;
      $('#talkbox-panel').hidden = true;
      syncTopbarPills();
    });
    $('#tb-sls-map-chk')?.addEventListener('change', (e) => {
      v5.slsDropOnMap = Boolean(e.target.checked);
    });

    const ptt = $('#tb-ptt-btn');
    if (ptt) {
      ptt.addEventListener('pointerdown', (e) => { e.preventDefault(); startPushToTalk(); });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => ptt.addEventListener(ev, () => stopPushToTalk()));
    }

    $$('.tb-phrase-chip').forEach((b) => {
      b.addEventListener('click', () => speakQuickPhrase(b.dataset.phrase));
    });
    $('#tb-speak-btn')?.addEventListener('click', () => {
      const inp = $('#tb-phrase-input');
      if (inp?.value.trim()) speakQuickPhrase(inp.value);
    });

    $('#tb-sb-toggle')?.addEventListener('click', () => (v5.sbOn ? stopSpiritBox() : startSpiritBox()));
    $('#tb-sb-speed')?.addEventListener('input', (e) => {
      v5.sbSpeed = Number(e.target.value) || 6;
      if (v5.sbOn) { stopSpiritBox(); startSpiritBox(); }
    });
    $('#tb-sb-volume')?.addEventListener('input', (e) => {
      v5.sbVolume = Math.max(0, Math.min(1, Number(e.target.value) / 100));
      if (v5.sbGain && v5.sbCtx) v5.sbGain.gain.setTargetAtTime(v5.sbVolume * 0.25, v5.sbCtx.currentTime, 0.03);
    });

    document.addEventListener('esee:camera-rendered', syncTalkboxCameraLabel);

    // Hold 'V' key anywhere outside text inputs for Push-to-Talk
    document.addEventListener('keydown', (e) => {
      if (e.repeat || e.target.matches('input, textarea, select')) return;
      if (e.key.toLowerCase() === 'v' && v5.talkboxOpen) startPushToTalk();
    });
    document.addEventListener('keyup', (e) => {
      if (e.key.toLowerCase() === 'v' && v5.talking) stopPushToTalk();
    });
  }

  function init() {
    bindEvents();
    syncTalkboxCameraLabel();
    syncTopbarPills();
    if (v5.liveAiOn) {
      ensureCocoModel().then((m) => {
        if (m) {
          v5.aiTimer = setInterval(runLiveAiTick, 1100);
          runLiveAiTick();
        }
      });
    }
  }

  window.EseeV5 = {
    isLiveAiOn: () => Boolean(v5.liveAiOn),
    isSlsOn: () => Boolean(v5.slsOn),
    isTalking: () => Boolean(v5.talking)
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(init, 200));
  } else {
    setTimeout(init, 200);
  }
})();
