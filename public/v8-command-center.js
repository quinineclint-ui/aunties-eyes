/* Auntie's Eyes v8.0 — Unified Hands-Free Command Center, Wake-Word Voice, Auto-Pilot & Customize Studio */
(() => {
  'use strict';

  const PREF_KEY = 'ae_v8_prefs_v1';
  const $ = (sel, root = document) => root.querySelector(sel);

  const THEMES = [
    { id: 'obsidian', name: 'Obsidian Command', bar: 'linear-gradient(90deg,#0b111a,#38bdf8)' },
    { id: 'emerald', name: 'Emerald Tactical', bar: 'linear-gradient(90deg,#06140c,#34d399)' },
    { id: 'amber', name: 'Amber Hearth', bar: 'linear-gradient(90deg,#181009,#f59e0b)' },
    { id: 'oled', name: 'Stealth OLED', bar: 'linear-gradient(90deg,#000000,#60a5fa)' },
    { id: 'daylight', name: 'Daylight Crisp', bar: 'linear-gradient(90deg,#e2e8f0,#0284c7)' }
  ];

  const PIN_DEFS = [
    { id: 'soundboard', icon: '🎛️', label: 'Soundboard', title: 'Open Soundboard & Audio I/O', act: () => clickEl('#btn-v11-soundboard') },
    { id: 'talkbox', icon: '📡', label: 'Talkbox', title: 'Open Talkbox & Comms', act: () => clickEl('#btn-talkbox') },
    { id: 'lights', icon: '💡', label: 'Lights', title: 'Open Lights & Alert Scenes', act: () => clickEl('#btn-lights') },
    { id: 'stop_alarms', icon: '🛑', label: 'Stop Alarms', title: 'Stop all alarms & restore lights', danger: true, act: () => { clickEl('#btn-alarm-stop-all'); clickEl('#btn-lights-restore'); showVoiceBanner('All alarms stopped & lights restored.', '🛑'); } },
    { id: 'map', icon: '🗺️', label: 'Map', title: 'Toggle Property Map', act: () => clickEl('#btn-toggle-map') },
    { id: 'sentry', icon: '🔍', label: 'Sentry', title: 'Open Sentry Search Mode', act: () => clickEl('#btn-v9-sentry') },
    { id: 'recordings', icon: '⏺️', label: 'Recordings', title: 'Open Recordings', act: () => clickEl('#btn-v7-recordings') },
    { id: 'verify_ai', icon: '🛡️', label: 'Verify AI', title: 'Open Verify AI & Fast-Load', act: () => clickEl('#btn-v9-verify') }
  ];

  const DEFAULT_PREFS = {
    unifiedUi: true,
    theme: 'obsidian',
    accent: '',
    density: 'comfortable', // compact | comfortable | walltv
    radius: 12,
    blur: 14,
    hideCmdBar: true,
    hideMap: false,
    hideBadges: false,
    handsFree: false,
    autoHideSec: 8,
    autoPilot: true,
    voiceReply: true,
    visualOnly: false,
    touchLarge: false,
    pinnedFavorites: ['soundboard', 'stop_alarms'],
    wakeWordEnabled: true,
    wakeWords: ['hey auntie', 'auntie', 'hey anti', 'anti']
  };

  function loadPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
      return { ...DEFAULT_PREFS, ...(raw && typeof raw === 'object' ? raw : {}) };
    } catch {
      return { ...DEFAULT_PREFS };
    }
  }

  function savePrefs(patch) {
    state.prefs = { ...state.prefs, ...patch };
    try { localStorage.setItem(PREF_KEY, JSON.stringify(state.prefs)); } catch { /* ignore */ }
    applyPrefs();
    return state.prefs;
  }

  const state = {
    prefs: loadPrefs(),
    listening: false,
    recognition: null,
    restartTimer: null,
    idleTimer: null,
    bannerTimer: null,
    hubTab: 'security'
  };

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function clickEl(sel) {
    const el = $(sel);
    if (el) { el.click(); return true; }
    return false;
  }

  function showVoiceBanner(text, icon = '🎙️') {
    let b = $('#ae-voice-banner');
    if (!b) {
      b = document.createElement('div');
      b.id = 'ae-voice-banner';
      b.className = 'ae-voice-banner';
      b.hidden = true;
      document.body.appendChild(b);
    }
    b.innerHTML = `<span>${esc(icon)}</span><span>${esc(text)}</span>`;
    b.hidden = false;
    clearTimeout(state.bannerTimer);
    state.bannerTimer = setTimeout(() => { b.hidden = true; }, state.prefs.visualOnly ? 6500 : 4200);
    wakeChrome();
  }

  function speakAuntie(text) {
    if (state.prefs.visualOnly || !state.prefs.voiceReply || !window.speechSynthesis) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(String(text || '').slice(0, 220));
      const voices = window.speechSynthesis.getVoices() || [];
      const pick = ['Aria', 'Michelle', 'Ava', 'Jenny', 'Zira', 'Samantha', 'Google US English']
        .map((n) => voices.find((v) => v.name.includes(n) && /^en/i.test(v.lang)))
        .find(Boolean);
      if (pick) u.voice = pick;
      u.rate = 0.98;
      u.pitch = 0.96;
      window.speechSynthesis.speak(u);
    } catch { /* ignore */ }
  }

  function announce(msg, icon = '🎙️') {
    showVoiceBanner(msg, icon);
    speakAuntie(msg);
  }

  function renderPinnedFavorites() {
    const host = $('#ae-dock-pins');
    if (!host) return;
    const pinned = Array.isArray(state.prefs.pinnedFavorites) ? state.prefs.pinnedFavorites : [];
    const items = PIN_DEFS.filter((d) => pinned.includes(d.id));
    host.innerHTML = items.map((d) =>
      `<button type="button" class="ae-pin-btn${d.danger ? ' danger' : ''}" data-pin-id="${esc(d.id)}" title="${esc(d.title)}" aria-label="${esc(d.label)}"><span>${d.icon}</span><span class="ae-pin-lbl">${esc(d.label)}</span></button>`
    ).join('');
    host.querySelectorAll('[data-pin-id]').forEach((btn) => {
      btn.onclick = () => {
        const def = PIN_DEFS.find((d) => d.id === btn.dataset.pinId);
        def?.act?.();
      };
    });
  }

  // ---------- Theme, Density, Auto-Hide & Layout Application ----------
  function applyPrefs() {
    const p = state.prefs;
    document.body.classList.toggle('ae-v8-unified', Boolean(p.unifiedUi));
    document.body.setAttribute('data-ae-theme', THEMES.some((t) => t.id === p.theme) ? p.theme : 'obsidian');
    document.body.classList.remove('ae-density-compact', 'ae-density-comfortable', 'ae-density-walltv');
    document.body.classList.add(`ae-density-${['compact', 'comfortable', 'walltv'].includes(p.density) ? p.density : 'comfortable'}`);
    document.body.classList.toggle('ae-hide-cmdbar', Boolean(p.hideCmdBar));
    document.body.classList.toggle('ae-hide-map', Boolean(p.hideMap));
    document.body.classList.toggle('ae-hide-badges', Boolean(p.hideBadges));
    document.body.classList.toggle('ae-v8-handsfree', Boolean(p.handsFree));
    document.body.classList.toggle('ae-touch-large', Boolean(p.touchLarge));
    document.body.classList.toggle('ae-visual-only', Boolean(p.visualOnly));

    const root = document.documentElement.style;
    root.setProperty('--ae-radius', `${Math.max(4, Math.min(24, Number(p.radius) || 12))}px`);
    root.setProperty('--ae-blur', `${Math.max(0, Math.min(24, Number(p.blur) || 14))}px`);
    if (p.accent && /^#[0-9a-fA-F]{6}$/.test(p.accent)) {
      root.setProperty('--ae-accent', p.accent);
      root.setProperty('--ae-accent-soft', `${p.accent}29`);
      root.setProperty('--ae-accent-glow', `${p.accent}66`);
    } else {
      root.removeProperty('--ae-accent');
      root.removeProperty('--ae-accent-soft');
      root.removeProperty('--ae-accent-glow');
    }

    const dock = $('#ae-dock');
    if (dock) dock.hidden = !p.unifiedUi;
    const apBtn = $('#ae-ap-pill');
    if (apBtn) {
      apBtn.classList.toggle('on', Boolean(p.autoPilot));
      const lbl = apBtn.querySelector('.ae-ap-lbl');
      if (lbl) lbl.textContent = p.autoPilot ? 'Auto-Pilot ON' : 'Auto-Pilot OFF';
    }
    const wfBtn = $('#ae-btn-walltv');
    if (wfBtn) wfBtn.classList.toggle('active', Boolean(p.handsFree));
    const vp = $('#ae-voice-pill');
    if (vp) {
      vp.classList.toggle('listening', state.listening);
      vp.innerHTML = state.listening
        ? '<span>🎙️</span><span>Listening… “Hey Auntie”</span>'
        : '<span>🎤</span><span>Hey Auntie</span>';
    }
    renderPinnedFavorites();
    if (p.handsFree) wakeChrome();
    else document.body.classList.remove('ae-chrome-idle');
  }

  function wakeChrome() {
    document.body.classList.remove('ae-chrome-idle');
    clearTimeout(state.idleTimer);
    if (!state.prefs.handsFree) return;
    const sec = Math.max(3, Math.min(60, Number(state.prefs.autoHideSec) || 8));
    state.idleTimer = setTimeout(() => {
      if (state.prefs.handsFree && !$('#ae-hub-backdrop:not([hidden])') && !$('#ae-cust-backdrop:not([hidden])')) {
        document.body.classList.add('ae-chrome-idle');
      }
    }, sec * 1000);
  }

  // ---------- Auto-Pilot Sync (Turns all smart automatic systems ON cleanly!) ----------
  async function setAutoPilot(enabled) {
    savePrefs({ autoPilot: Boolean(enabled) });
    const on = Boolean(enabled);
    const body = {
      slideshow: {
        fastPrewarm: on,
        waitForFirstFrame: on,
        autoHdOnDetect: on,
        batteryAwareRotation: on
      }
    };
    await fetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).catch(() => {});
    await fetch('/api/verifier/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: on, requireMotionForStatic: on })
    }).catch(() => {});
    const st = window.EseeBridge?.getState?.();
    if (st?.slideshow) Object.assign(st.slideshow, body.slideshow);
    announce(on ? 'Auto-Pilot engaged. Smart HD, battery rotation, and AI verification are all on.' : 'Auto-Pilot paused.', on ? '🤖' : '⏸️');
  }

  // ---------- Full Hands-Free Voice Command Router ----------
  async function runVoiceCommand(rawText) {
    const clean = String(rawText || '').trim();
    if (!clean) return;
    const lower = clean.toLowerCase();

    // Strip leading wake phrase if present
    let cmd = lower;
    for (const w of state.prefs.wakeWords || []) {
      const idx = cmd.indexOf(w);
      if (idx !== -1 && idx < 18) {
        cmd = cmd.slice(idx + w.length).replace(/^[\s,.:;!?]+/, '');
        break;
      }
    }
    if (!cmd) {
      announce("Yes, Nephew? I'm listening.", '👂');
      return;
    }

    // 1. Themes & Display / Zero-Touch
    if (/\b(wall mode|wall tv|hands free|zero touch|tv mode)\b/.test(cmd)) {
      const turnOff = /\b(off|exit|stop|disable)\b/.test(cmd);
      savePrefs({ handsFree: !turnOff, density: turnOff ? 'comfortable' : 'walltv' });
      return announce(turnOff ? 'Wall TV mode off.' : 'Wall TV hands-free mode enabled.', '📺');
    }
    if (/\b(big text|large text|bigger text)\b/.test(cmd)) { savePrefs({ density: 'walltv' }); return announce('Switched to large Wall TV text.', '🔎'); }
    if (/\b(normal text|comfortable text|compact)\b/.test(cmd)) { savePrefs({ density: /\bcompact\b/.test(cmd) ? 'compact' : 'comfortable' }); return announce('Display density updated.', '🔎'); }
    if (/\bemerald theme|green theme\b/.test(cmd)) { savePrefs({ theme: 'emerald', accent: '' }); return announce('Emerald Tactical theme on.', '🎨'); }
    if (/\bamber theme|warm theme|night theme\b/.test(cmd)) { savePrefs({ theme: 'amber', accent: '' }); return announce('Amber Hearth night theme on.', '🎨'); }
    if (/\bstealth|oled|pure black\b/.test(cmd)) { savePrefs({ theme: 'oled', accent: '' }); return announce('Stealth OLED theme on.', '🎨'); }
    if (/\bdaylight|light theme|bright theme\b/.test(cmd)) { savePrefs({ theme: 'daylight', accent: '' }); return announce('Daylight Crisp theme on.', '🎨'); }
    if (/\bobsidian|default theme|dark theme\b/.test(cmd)) { savePrefs({ theme: 'obsidian', accent: '' }); return announce('Obsidian Command theme on.', '🎨'); }

    // 2. Panels & Hub
    if (/\bclose panel|close all|hide menu|close menu\b/.test(cmd)) {
      ['#ae-hub-backdrop', '#ae-cust-backdrop', '#soundboard-panel', '#talkbox-panel'].forEach((s) => { const e = $(s); if (e) e.hidden = true; });
      return announce('Cleared the screen.', '✨');
    }
    if (/\bsoundboard\b/.test(cmd)) { clickEl('#btn-v11-soundboard'); return announce('Opened Soundboard.', '🎛️'); }
    if (/\btalkbox|comms\b/.test(cmd)) { clickEl('#btn-talkbox'); return announce('Opened Talkbox.', '📡'); }
    if (/\bdeterrent/.test(cmd)) { clickEl('#btn-v8-deterrents'); return announce('Opened Deterrents.', '🔊'); }
    if (/\bverify|false positive/.test(cmd)) { clickEl('#btn-v9-verify'); return announce('Opened Verify AI.', '🛡️'); }
    if (/\bsentry\b/.test(cmd)) {
      if (/\bstop\b/.test(cmd)) {
        await fetch('/api/sentry/stop-all', { method: 'POST' }).catch(() => {});
        return announce('Stopped all Sentry sweeps.', '🛑');
      }
      if (/\bstart\b/.test(cmd)) {
        const st = window.EseeBridge?.getState?.();
        const cid = st?.selectedCameraId || st?.cameras?.[0]?.id;
        await fetch('/api/sentry/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cameraId: cid }) }).catch(() => {});
        return announce('Sentry search started.', '🔍');
      }
      clickEl('#btn-v9-sentry');
      return announce('Opened Sentry Search.', '🔍');
    }
    if (/\btranscript/.test(cmd)) { clickEl('#btn-v7-transcripts'); return announce('Opened Transcripts.', '📝'); }
    if (/\brecording/.test(cmd)) { clickEl('#btn-v7-recordings'); return announce('Opened Recordings.', '⏺️'); }
    if (/\bbug report|report a? ?bug\b/.test(cmd)) { clickEl('#btn-v9-bug'); return announce('Opened Bug Report.', '🐞'); }
    if (/\bcustomize|themes|settings\b/.test(cmd)) { openCustomize(); return announce('Opened Customize Studio.', '🎨'); }
    if (/\btools|hub|menu\b/.test(cmd)) { openHub(); return announce('Opened Tools Hub.', '🧰'); }
    if (/\bauto ?pilot\b/.test(cmd)) {
      const off = /\b(off|stop|pause|disable)\b/.test(cmd);
      return setAutoPilot(!off);
    }

    // 3. Camera Navigation & Rotation
    if (/\b(show all|grid|four cameras|2x2)\b/.test(cmd)) { clickEl('[data-layout="2x2"]'); return announce('Showing all four cameras.', '▦'); }
    if (/\b(focus|single|big view)\b/.test(cmd)) { clickEl('[data-layout="focus"]'); return announce('Focused main camera.', '▣'); }
    if (/\b(next camera|next)\b/.test(cmd)) { clickEl('#btn-slide-next'); return announce('Next camera.', '▶️'); }
    if (/\b(previous camera|back camera|previous)\b/.test(cmd)) { clickEl('#btn-slide-prev'); return announce('Previous camera.', '◀️'); }
    if (/\b(start|resume|play)\s*(rotation|patrol|slideshow)\b/.test(cmd)) {
      if ($('#patrol-btn-label')?.textContent?.toLowerCase() === 'rotate') clickEl('#btn-patrol');
      return announce('Rotation started.', '🔄');
    }
    if (/\b(pause|stop)\s*(rotation|patrol|slideshow)\b/.test(cmd)) {
      if ($('#patrol-btn-label')?.textContent?.toLowerCase() === 'pause') clickEl('#btn-patrol');
      return announce('Rotation paused.', '⏸️');
    }
    if (/\bfull ?screen\b/.test(cmd)) { clickEl('#btn-toggle-fullscreen'); return announce('Toggled fullscreen.', '⛶'); }
    if (/\b(stop all alarms|stop alarms|silence)\b/.test(cmd)) {
      clickEl('#btn-alarm-stop-all');
      clickEl('#btn-lights-restore');
      return announce('All alarms stopped and lights restored.', '🛑');
    }

    // 4. Camera Mic Listen
    if (/\b(listen|hear)\s*(camera|mic)?\b/.test(cmd) && !/\bstop\b/.test(cmd)) {
      if (!$('#sb-listen-btn')?.classList.contains('active')) clickEl('#sb-listen-btn');
      return announce('Listening to camera microphone.', '🔊');
    }
    if (/\bstop listening|mute mic\b/.test(cmd)) {
      if ($('#sb-listen-btn')?.classList.contains('active')) clickEl('#sb-listen-btn');
      return announce('Camera mic muted.', '🔇');
    }

    // 5. Fallback to Auntie's existing server command bar (/api/commands)
    try {
      const res = await fetch('/api/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: clean, source: 'owner_voice' })
      });
      const data = await res.json().catch(() => ({}));
      if (data.reply) announce(data.reply, '💬');
      else announce(`Heard: "${cmd}"`, '🎙️');
    } catch {
      announce(`Could not run "${cmd}"`, '⚠️');
    }
  }

  function startContinuousVoice() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      showVoiceBanner('Continuous voice requires Chrome or Edge.', '⚠️');
      return;
    }
    if (state.recognition) {
      try { state.recognition.stop(); } catch {}
    }
    const rec = new SR();
    rec.continuous = true;
    rec.interimResults = false;
    rec.lang = 'en-US';
    rec.onresult = (ev) => {
      for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
        if (!ev.results[i].isFinal) continue;
        const transcript = String(ev.results[i][0]?.transcript || '').trim();
        if (!transcript) continue;
        const low = transcript.toLowerCase();
        const capEl = $('#ae-dock-caption');
        if (capEl) capEl.textContent = `“${transcript}”`;
        const hasWake = (state.prefs.wakeWords || []).some((w) => low.includes(w));
        if (!state.prefs.wakeWordEnabled || hasWake) {
          runVoiceCommand(transcript);
        }
      }
    };
    rec.onerror = (ev) => {
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
        state.listening = false;
        applyPrefs();
        showVoiceBanner('Microphone permission blocked by browser.', '⚠️');
      }
    };
    rec.onend = () => {
      if (state.listening) {
        clearTimeout(state.restartTimer);
        state.restartTimer = setTimeout(() => {
          try { if (state.listening) rec.start(); } catch {}
        }, 450);
      }
    };
    state.recognition = rec;
    state.listening = true;
    applyPrefs();
    try {
      rec.start();
      showVoiceBanner('Listening continuously — say “Hey Auntie, …”', '🎙️');
    } catch {
      state.listening = false;
      applyPrefs();
    }
  }

  function stopContinuousVoice() {
    state.listening = false;
    clearTimeout(state.restartTimer);
    if (state.recognition) {
      try { state.recognition.stop(); } catch {}
      state.recognition = null;
    }
    applyPrefs();
    showVoiceBanner('Hands-free voice paused.', '🔇');
  }

  // ---------- Unified Tools Hub ----------
  const HUB_ITEMS = {
    security: [
      { icon: '👁️', title: 'Live AI Tracking', desc: 'Toggle browser live object detection & map tracking', act: () => clickEl('#btn-live-ai') },
      { icon: '🛡️', title: 'Verify AI & Fast-Load', desc: 'False-positive learning, SD→HD boost & battery rotation', act: () => clickEl('#btn-v9-verify') },
      { icon: '🔍', title: 'Sentry Search Mode', desc: 'Lost-target sweep & fixed-camera radar scan', act: () => clickEl('#btn-v9-sentry') },
      { icon: '🎯', title: 'PTZ & Handoff', desc: 'Auto-track, Home reset & neighbor trajectory beam', act: () => clickEl('#btn-v8-ptz') },
      { icon: '🔊', title: 'Deterrents & Flash', desc: 'Audio presets, CC0 uploads & spotlight flash patterns', act: () => clickEl('#btn-v8-deterrents') },
      { icon: '👻', title: 'SLS Gait Mode', desc: 'Experimental 2D stick-figure pose overlay & skin', act: () => clickEl('#btn-sls-mode') },
      { icon: '🚗', title: 'Vehicle Intel', desc: 'Fleet OCR, speed & factory-vs-observed traits', act: () => clickEl('#btn-v6-vehicles') },
      { icon: '🗓️', title: 'Behavior Schedules', desc: 'Quiet hours, night alarm & per-target rules', act: () => clickEl('#tab-schedules') },
      { icon: '👥', title: 'Identities', desc: 'Family, pets, vehicles & trusted info packets', act: () => clickEl('#tab-identities') }
    ],
    audio: [
      { icon: '🎛️', title: 'Soundboard & Audio I/O', desc: 'Camera mic listen, speaker picker & image pads', act: () => clickEl('#btn-v11-soundboard') },
      { icon: '📡', title: 'Talkbox & Comms', desc: 'Push-to-talk (V) & quick voice prompts', act: () => clickEl('#btn-talkbox') },
      { icon: '🛎️', title: 'Butler & Porch Kiosk', desc: 'Doorman AI, property docs & touchscreen signing', act: () => clickEl('#btn-butler') },
      { icon: '🗣️', title: 'Voices & Clips', desc: 'Midwestern Auntie voice & prerecorded clips', act: () => clickEl('#btn-v6-voices') },
      { icon: '💬', title: 'Live Captions (CC)', desc: 'Toggle live rolling captions tagged per camera', act: () => clickEl('#btn-v7-cc-mic') },
      { icon: '📝', title: 'Transcripts', desc: 'Search & export daily per-camera transcripts', act: () => clickEl('#btn-v7-transcripts') }
    ],
    media: [
      { icon: '⏺️', title: 'Recordings', desc: 'External save folder, clips & GB quota', act: () => clickEl('#btn-v7-recordings') },
      { icon: '📦', title: 'Visits & Deliveries', desc: 'Expected packages, guests & arrival logs', act: () => clickEl('#btn-v6-visits') },
      { icon: '🗺️', title: 'Toggle Property Map', desc: 'Show/hide live satellite map beside cameras', act: () => clickEl('#btn-toggle-map') },
      { icon: '📍', title: 'Edit / Calibrate Map', desc: 'Place cameras & 4-point ground calibration', act: () => clickEl('#btn-map-edit-cams') },
      { icon: '🪟', title: 'Floating Boxes', desc: 'Resize, lock, opacity & reset floating panels', act: () => clickEl('#btn-v10-boxes') }
    ],
    system: [
      { icon: '🔐', title: 'Owners & Security', desc: 'Nephew & Niece PIN lock, zones & audit log', act: () => clickEl('#btn-v6-owners') },
      { icon: '🌙', title: 'Burn-In Shield', desc: 'Micro pixel-shift, dim & gentle panel wash', act: () => clickEl('#btn-v7-burnin') },
      { icon: '📷', title: 'NVR / Camera Setup', desc: 'Hub IP, KP2P settings & go2rtc config', act: () => clickEl('#btn-nvr-setup') },
      { icon: '💡', title: 'Lights & Scenes', desc: 'Porch / alert lighting & Stop All Alarms', act: () => clickEl('#btn-lights') },
      { icon: '🐞', title: 'Report a Bug', desc: 'Privacy-scrubbed diagnostics & GitHub draft', act: () => clickEl('#btn-v9-bug') },
      { icon: '🤖', title: 'Engage Auto-Pilot', desc: 'Turn on all smart automatic protections now', act: () => setAutoPilot(true) }
    ]
  };

  function ensureHub() {
    let el = $('#ae-hub-backdrop');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'ae-hub-backdrop';
    el.className = 'ae-hub-backdrop';
    el.hidden = true;
    el.innerHTML = `
      <div class="ae-hub-sheet" role="dialog" aria-modal="true" aria-label="Unified Tools Hub">
        <div class="ae-hub-head">
          <h2>Auntie's Eyes — Tools Hub</h2>
          <button type="button" class="icon-btn" id="ae-hub-close" aria-label="Close">✕</button>
        </div>
        <div class="ae-hub-tabs" id="ae-hub-tabs"></div>
        <div class="ae-hub-grid" id="ae-hub-grid"></div>
        <div class="ae-voice-cheatsheet">
          <span style="color:var(--ae-muted);align-self:center">Try saying:</span>
          <span class="ae-voice-chip">“Hey Auntie, show all cameras”</span>
          <span class="ae-voice-chip">“open soundboard”</span>
          <span class="ae-voice-chip">“wall mode”</span>
          <span class="ae-voice-chip">“emerald theme”</span>
          <span class="ae-voice-chip">“stop all alarms”</span>
        </div>
      </div>
    `;
    document.body.appendChild(el);
    el.addEventListener('click', (e) => {
      if (e.target === el || e.target.closest('#ae-hub-close')) el.hidden = true;
    });
    return el;
  }

  function openHub(tab = null) {
    if (tab) state.hubTab = tab;
    const hub = ensureHub();
    const tabsEl = $('#ae-hub-tabs', hub);
    const gridEl = $('#ae-hub-grid', hub);
    const names = { security: 'Security & AI', audio: 'Audio & Comms', media: 'Media & Map', system: 'System' };
    tabsEl.innerHTML = Object.entries(names).map(([k, lbl]) =>
      `<button type="button" class="ae-hub-tab${state.hubTab === k ? ' active' : ''}" data-htab="${k}">${lbl}</button>`
    ).join('');
    tabsEl.querySelectorAll('[data-htab]').forEach((b) => {
      b.onclick = () => openHub(b.dataset.htab);
    });
    const items = HUB_ITEMS[state.hubTab] || [];
    gridEl.innerHTML = items.map((it, idx) => `
      <button type="button" class="ae-hub-tile" data-hidx="${idx}">
        <strong><span>${it.icon}</span><span>${esc(it.title)}</span></strong>
        <span>${esc(it.desc)}</span>
      </button>
    `).join('');
    gridEl.querySelectorAll('[data-hidx]').forEach((b) => {
      b.onclick = () => {
        const item = items[Number(b.dataset.hidx)];
        hub.hidden = true;
        item?.act?.();
      };
    });
    hub.hidden = false;
  }

  // ---------- Customize Studio ----------
  function ensureCustomize() {
    let el = $('#ae-cust-backdrop');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'ae-cust-backdrop';
    el.className = 'ae-hub-backdrop';
    el.hidden = true;
    el.innerHTML = `
      <div class="ae-hub-sheet" role="dialog" aria-modal="true" aria-label="Customize Studio">
        <div class="ae-hub-head">
          <h2>Customize Studio</h2>
          <button type="button" class="icon-btn" id="ae-cust-close" aria-label="Close">✕</button>
        </div>
        <div id="ae-cust-body"></div>
      </div>
    `;
    document.body.appendChild(el);
    el.addEventListener('click', (e) => {
      if (e.target === el || e.target.closest('#ae-cust-close')) el.hidden = true;
    });
    return el;
  }

  function openCustomize() {
    const modal = ensureCustomize();
    const p = state.prefs;
    const body = $('#ae-cust-body', modal);
    body.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:12px">
        <div class="ae-theme-swatches">
          ${THEMES.map((t) => `
            <button type="button" class="ae-theme-card${p.theme === t.id ? ' active' : ''}" data-theme="${t.id}">
              <span class="ae-swatch-bar" style="background:${t.bar}"></span>
              <span>${esc(t.name)}</span>
            </button>
          `).join('')}
        </div>

        <div class="v6-grid-2">
          <label class="field"><span>Custom Accent Color</span>
            <div style="display:flex;gap:6px;align-items:center">
              <input type="color" id="c-accent" value="${esc(p.accent || '#38bdf8')}" style="width:44px;height:30px;padding:1px" />
              <button type="button" class="btn-ghost" id="c-accent-rst" style="padding:3px 8px;font-size:.72rem">Theme Default</button>
            </div>
          </label>
          <label class="field"><span>UI Scale / Reading Distance</span>
            <select id="c-density">
              <option value="compact"${p.density === 'compact' ? ' selected' : ''}>Compact (Desk)</option>
              <option value="comfortable"${p.density === 'comfortable' ? ' selected' : ''}>Comfortable (Default)</option>
              <option value="walltv"${p.density === 'walltv' ? ' selected' : ''}>Wall TV (10ft+ Big Text)</option>
            </select>
          </label>
          <label class="field"><span>Corner Roundness (${p.radius}px)</span><input type="range" id="c-radius" min="4" max="24" value="${p.radius}" /></label>
          <label class="field"><span>Glass Blur (${p.blur}px)</span><input type="range" id="c-blur" min="0" max="24" value="${p.blur}" /></label>
          <label class="field"><span>Hands-Free Auto-Hide (sec)</span><input type="number" id="c-hide-sec" min="3" max="60" value="${p.autoHideSec}" /></label>
          <div style="display:flex;flex-direction:column;gap:4px;justify-content:center">
            <label class="check-item" style="font-size:.76rem"><input type="checkbox" id="c-unified"${p.unifiedUi ? ' checked' : ''} /> <strong>Unified UI Dock</strong> (turn off for Classic)</label>
            <label class="check-item" style="font-size:.76rem"><input type="checkbox" id="c-touch"${p.touchLarge ? ' checked' : ''} /> <strong>Large Touch Targets</strong> (44px+ buttons)</label>
            <label class="check-item" style="font-size:.76rem"><input type="checkbox" id="c-visual"${p.visualOnly ? ' checked' : ''} /> <strong>Visual-Only Replies</strong> (silent banner, no speech)</label>
            <label class="check-item" style="font-size:.76rem"><input type="checkbox" id="c-speak"${p.voiceReply ? ' checked' : ''} /> Spoken Auntie voice replies</label>
            <label class="check-item" style="font-size:.76rem"><input type="checkbox" id="c-wake"${p.wakeWordEnabled ? ' checked' : ''} /> Require “Hey Auntie” wake word</label>
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:6px;padding-top:6px;border-top:1px solid var(--ae-border)">
          <span style="font-size:.76rem;font-weight:700">Pinned Quick-Tap Buttons on Bottom Dock</span>
          <div class="ae-pin-picker">
            ${PIN_DEFS.map((d) => {
              const checked = (Array.isArray(p.pinnedFavorites) ? p.pinnedFavorites : []).includes(d.id);
              return `<label class="ae-pin-opt"><input type="checkbox" class="c-pin-chk" data-pid="${esc(d.id)}"${checked ? ' checked' : ''} /><span>${d.icon} ${esc(d.label)}</span></label>`;
            }).join('')}
          </div>
        </div>

        <div style="display:flex;flex-wrap:wrap;gap:12px;font-size:.76rem">
          <label class="check-item"><input type="checkbox" id="c-hide-cmd"${p.hideCmdBar ? ' checked' : ''} /> Hide top text bar (voice-first)</label>
          <label class="check-item"><input type="checkbox" id="c-hide-map"${p.hideMap ? ' checked' : ''} /> Hide map panel</label>
          <label class="check-item"><input type="checkbox" id="c-hide-badges"${p.hideBadges ? ' checked' : ''} /> Minimal camera badges</label>
        </div>

        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-top:8px;border-top:1px solid var(--ae-border)">
          <div style="display:flex;gap:6px">
            <button type="button" class="btn-secondary" id="c-export" style="padding:4px 10px;font-size:.74rem">Export Theme</button>
            <label class="btn-secondary" style="cursor:pointer;margin:0;padding:4px 10px;font-size:.74rem">Import Theme<input id="c-import" type="file" accept="application/json" hidden /></label>
          </div>
          <button type="button" class="btn-ghost" id="c-reset" style="padding:4px 10px;font-size:.74rem">Reset Defaults</button>
        </div>
      </div>
    `;

    body.querySelectorAll('[data-theme]').forEach((card) => {
      card.onclick = () => {
        savePrefs({ theme: card.dataset.theme, accent: '' });
        openCustomize();
      };
    });
    $('#c-accent', body).oninput = (e) => savePrefs({ accent: e.target.value });
    $('#c-accent-rst', body).onclick = () => savePrefs({ accent: '' });
    $('#c-density', body).onchange = (e) => savePrefs({ density: e.target.value });
    $('#c-radius', body).oninput = (e) => savePrefs({ radius: Number(e.target.value) });
    $('#c-blur', body).oninput = (e) => savePrefs({ blur: Number(e.target.value) });
    $('#c-hide-sec', body).onchange = (e) => savePrefs({ autoHideSec: Number(e.target.value) || 8 });
    $('#c-unified', body).onchange = (e) => savePrefs({ unifiedUi: e.target.checked });
    $('#c-touch', body).onchange = (e) => savePrefs({ touchLarge: e.target.checked });
    $('#c-visual', body).onchange = (e) => savePrefs({ visualOnly: e.target.checked });
    $('#c-speak', body).onchange = (e) => savePrefs({ voiceReply: e.target.checked });
    $('#c-wake', body).onchange = (e) => savePrefs({ wakeWordEnabled: e.target.checked });
    body.querySelectorAll('.c-pin-chk').forEach((chk) => {
      chk.onchange = () => {
        const nextPins = Array.from(body.querySelectorAll('.c-pin-chk:checked')).map((el) => el.dataset.pid);
        savePrefs({ pinnedFavorites: nextPins });
      };
    });
    $('#c-hide-cmd', body).onchange = (e) => savePrefs({ hideCmdBar: e.target.checked });
    $('#c-hide-map', body).onchange = (e) => savePrefs({ hideMap: e.target.checked });
    $('#c-hide-badges', body).onchange = (e) => savePrefs({ hideBadges: e.target.checked });
    $('#c-export', body).onclick = () => {
      const blob = new Blob([JSON.stringify(state.prefs, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `aunties-eyes-theme-${state.prefs.theme}.json`;
      a.click();
    };
    $('#c-import', body).onchange = (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => {
        try { savePrefs(JSON.parse(r.result)); openCustomize(); } catch { showVoiceBanner('Invalid theme file.', '⚠️'); }
      };
      r.readAsText(f);
    };
    $('#c-reset', body).onclick = () => {
      localStorage.removeItem(PREF_KEY);
      state.prefs = { ...DEFAULT_PREFS };
      applyPrefs();
      openCustomize();
    };
    modal.hidden = false;
  }

  // ---------- Unified Bottom Command Dock ----------
  function ensureDock() {
    let dock = $('#ae-dock');
    if (dock) return dock;
    dock = document.createElement('nav');
    dock.id = 'ae-dock';
    dock.className = 'ae-dock';
    dock.setAttribute('aria-label', 'Unified Command Dock');
    dock.innerHTML = `
      <div class="ae-dock-left">
        <button type="button" class="ae-autopilot-pill on" id="ae-ap-pill" title="Toggle all-automatic Auto-Pilot mode">
          <span class="ae-ap-dot"></span><span class="ae-ap-lbl">Auto-Pilot ON</span>
        </button>
        <span class="ae-dock-caption" id="ae-dock-caption">Say “Hey Auntie…” or open Tools</span>
      </div>

      <button type="button" class="ae-voice-pill" id="ae-voice-pill" title="Toggle continuous hands-free 'Hey Auntie' voice listening">
        <span>🎤</span><span>Hey Auntie</span>
      </button>

      <div class="ae-dock-right">
        <div class="ae-dock-pins" id="ae-dock-pins" aria-label="Pinned Quick Actions"></div>
        <button type="button" class="ae-dock-btn" id="ae-btn-tools" title="All features organized cleanly">🧰 Tools</button>
        <button type="button" class="ae-dock-btn" id="ae-btn-walltv" title="Zero-touch Wall-TV mode (auto-hide chrome, big text)">📺 Wall TV</button>
        <button type="button" class="ae-dock-btn" id="ae-btn-cust" title="Themes, colors, scale & layout customizer">🎨 Customize</button>
      </div>
    `;
    document.body.appendChild(dock);

    $('#ae-ap-pill', dock).onclick = () => setAutoPilot(!state.prefs.autoPilot);
    $('#ae-voice-pill', dock).onclick = () => (state.listening ? stopContinuousVoice() : startContinuousVoice());
    $('#ae-btn-tools', dock).onclick = () => openHub();
    $('#ae-btn-walltv', dock).onclick = () => {
      const next = !state.prefs.handsFree;
      savePrefs({ handsFree: next, density: next ? 'walltv' : 'comfortable' });
      showVoiceBanner(next ? 'Wall TV Hands-Free ON — chrome fades gently when idle.' : 'Wall TV Hands-Free OFF.', '📺');
    };
    $('#ae-btn-cust', dock).onclick = () => openCustomize();
    return dock;
  }

  function init() {
    ensureDock();
    applyPrefs();

    // Wake chrome softly on movement or key press in Hands-Free mode
    ['pointermove', 'keydown', 'touchstart'].forEach((ev) => {
      document.addEventListener(ev, wakeChrome, { passive: true });
    });

    // Keyboard shortcut: Escape closes Hub / Customize sheets
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const h = $('#ae-hub-backdrop'); if (h && !h.hidden) h.hidden = true;
        const c = $('#ae-cust-backdrop'); if (c && !c.hidden) c.hidden = true;
      }
    });

    // Expose tiny helper for testing / extensions
    window.AuntieCommandCenter = {
      openHub,
      openCustomize,
      runVoiceCommand,
      setAutoPilot,
      setTheme: (theme) => savePrefs({ theme, accent: '' }),
      toggleWallTv: (on) => savePrefs({ handsFree: Boolean(on), density: on ? 'walltv' : 'comfortable' })
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(init, 360));
  } else {
    setTimeout(init, 360);
  }
})();
