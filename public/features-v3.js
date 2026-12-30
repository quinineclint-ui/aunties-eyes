'use strict';

(() => {
  const SCHEDULE_PRESETS = {
    dogs_day: { name: 'Dogs allowed outside', startTime: '07:00', endTime: '21:30', days: [0, 1, 2, 3, 4, 5, 6], target: 'category:pet', action: 'suppress', priority: 40, sound: false, snapshot: false, webhook: false, lightSceneId: '', audioProfileId: '', butlerEnabled: false, notes: 'Suppresses alarms while dogs are out in the yard during the day.' },
    kids_home: { name: 'Kids coming home', startTime: '14:30', endTime: '18:30', days: [1, 2, 3, 4, 5], target: 'role:kid', action: 'quiet_log', priority: 50, sound: false, snapshot: true, webhook: false, lightSceneId: 'lsc_welcome_porch', audioProfileId: 'aud_welcome_voice', butlerEnabled: false, notes: 'Quietly logs kids returning from school + warm porch welcome.' },
    my_vehicles: { name: 'My vehicles arriving', startTime: '05:30', endTime: '23:30', days: [0, 1, 2, 3, 4, 5, 6], target: 'role:mine', action: 'quiet_log', priority: 45, sound: false, snapshot: false, webhook: false, lightSceneId: 'lsc_welcome_porch', audioProfileId: 'aud_arrival_chime', butlerEnabled: false, notes: 'Known family vehicles trigger a gentle arrival chime.' },
    night_full: { name: 'Night full alarm', startTime: '22:00', endTime: '06:00', days: [0, 1, 2, 3, 4, 5, 6], target: 'any', action: 'full_alarm', priority: 80, sound: true, snapshot: true, webhook: true, lightSceneId: 'lsc_alarm_flash', audioProfileId: 'aud_klaxon', butlerEnabled: true, notes: 'Overnight full alarm with flashing lights and klaxon.' },
    unknown_night: { name: 'Unknown person at night', startTime: '21:30', endTime: '06:30', days: [0, 1, 2, 3, 4, 5, 6], target: 'unknown_person', action: 'full_alarm', priority: 90, sound: true, snapshot: true, webhook: true, lightSceneId: 'lsc_alarm_flash', audioProfileId: 'aud_unknown_voice', butlerEnabled: true, notes: 'Alerts only on unrecognized people overnight; ignores family & pets.' },
    delivery_watch: { name: 'Delivery / package watch', startTime: '08:00', endTime: '20:00', days: [0, 1, 2, 3, 4, 5, 6], target: 'unknown_person', action: 'notify', priority: 35, sound: false, snapshot: true, webhook: false, lightSceneId: '', audioProfileId: 'aud_arrival_chime', butlerEnabled: true, notes: 'Soft chime & Butler delivery greeting at the porch.' },
    away_mode: { name: 'Away / Vacation mode', startTime: '00:00', endTime: '00:00', days: [0, 1, 2, 3, 4, 5, 6], target: 'unknown', action: 'full_alarm', priority: 95, sound: true, snapshot: true, webhook: true, lightSceneId: 'lsc_alarm_flash', audioProfileId: 'aud_klaxon', butlerEnabled: true, notes: '24/7 full alarm for any unknown person, pet, or vehicle while away.' },
    quiet_sleep: { name: 'Quiet sleep hours', startTime: '23:00', endTime: '06:00', days: [0, 1, 2, 3, 4, 5, 6], target: 'category:pet', action: 'quiet_log', priority: 60, sound: false, snapshot: false, webhook: false, lightSceneId: '', audioProfileId: '', butlerEnabled: false, notes: 'Keeps pet triggers quiet while sleeping.' }
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function escapeHtml(str) {
    return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  async function api(url, options = {}) {
    const init = { method: options.method || 'GET', headers: { ...(options.headers || {}) } };
    if (options.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    const res = await fetch(url, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function toast(msg, type = 'info') {
    const stack = $('#toast-stack');
    if (!stack) return;
    const el = document.createElement('div');
    el.className = `toast${type === 'error' ? ' error' : ''}`;
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  function formatAgo(iso) {
    if (!iso) return 'saved';
    const sec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
    if (sec < 60) return `${sec}s ago`;
    if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
    return `${Math.floor(sec / 3600)}h ago`;
  }

  // ---------- Browser Speaker Synthesizer (Klaxon / Beep / Warning / Chime / TTS) ----------
  let activeOscTimers = [];

  function stopBrowserAudio() {
    for (const id of activeOscTimers) clearTimeout(id);
    activeOscTimers = [];
    try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
  }

  function playTonePattern(sound = 'klaxon', volumePct = 80, repeat = 2) {
    stopBrowserAudio();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const vol = Math.max(0.05, Math.min(1, volumePct / 100)) * 0.25;
    const ctx = new AudioCtx();
    const reps = Math.max(1, Math.min(6, Number(repeat) || 1));

    const playOne = (idx) => {
      if (idx >= reps) return;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      const t = ctx.currentTime;

      if (sound === 'klaxon') {
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(620, t);
        osc.frequency.linearRampToValueAtTime(980, t + 0.35);
        osc.frequency.linearRampToValueAtTime(520, t + 0.7);
        gain.gain.setValueAtTime(vol, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.74);
        osc.start(t);
        osc.stop(t + 0.75);
        activeOscTimers.push(setTimeout(() => playOne(idx + 1), 850));
      } else if (sound === 'beep') {
        osc.type = 'square';
        osc.frequency.setValueAtTime(1180, t);
        gain.gain.setValueAtTime(vol * 0.7, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
        osc.start(t);
        osc.stop(t + 0.17);
        activeOscTimers.push(setTimeout(() => playOne(idx + 1), 240));
      } else if (sound === 'warning') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(500, t);
        osc.frequency.setValueAtTime(380, t + 0.2);
        gain.gain.setValueAtTime(vol, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
        osc.start(t);
        osc.stop(t + 0.46);
        activeOscTimers.push(setTimeout(() => playOne(idx + 1), 600));
      } else {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(660, t);
        osc.frequency.setValueAtTime(880, t + 0.14);
        gain.gain.setValueAtTime(vol * 0.65, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.48);
        osc.start(t);
        osc.stop(t + 0.5);
        activeOscTimers.push(setTimeout(() => playOne(idx + 1), 600));
      }
    };
    playOne(0);
  }

  function speakText(text, volumePct = 85, attitude = '') {
    if (!text || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.volume = Math.max(0.1, Math.min(1, volumePct / 100));
      utter.rate = attitude === 'auntie' ? 0.94 : 0.98;
      utter.pitch = attitude === 'auntie' ? 1.04 : 1.0;
      if (attitude === 'auntie') {
        const voices = window.speechSynthesis.getVoices?.() || [];
        const pick = voices.find((v) => /en[-_]US/i.test(v.lang) && /(samantha|ava|allison|zira|aria|jenny|karen|female|google us english)/i.test(v.name))
          || voices.find((v) => /en[-_]US/i.test(v.lang));
        if (pick) utter.voice = pick;
      }
      window.speechSynthesis.speak(utter);
    } catch { /* ignore */ }
  }

  // ---------- V3 State ----------
  const v3 = {
    solar: { batteryMode: 'eco', balancedRefreshSec: 300, idleSleepSec: 300 },
    cameras: [],
    audioProfiles: [],
    butler: { config: {}, docs: [], transcripts: [] },
    lighting: { lights: [], scenes: [] },
    lastIdleAt: Date.now(),
    chatHistory: []
  };

  async function refreshV3State() {
    const st = await api('/api/state');
    v3.solar = st.solar || v3.solar;
    v3.cameras = st.cameras || [];
    v3.audioProfiles = st.audioProfiles || [];
    v3.butler = st.butler || v3.butler;
    v3.lighting = st.lighting || v3.lighting;
    syncSolarUi();
    decorateThumbnails();
    populateScheduleAudioDropdown();
  }

  // ---------- Solar Battery Mode & Resting Thumbnails ----------
  function syncSolarUi() {
    const sel = $('#solar-mode-select');
    if (!sel) return;
    sel.value = v3.solar.batteryMode || 'eco';
    sel.className = `solar-select mode-${sel.value}`;
  }

  function decorateThumbnails() {
    const mode = v3.solar.batteryMode || 'eco';
    const strip = $('#focus-strip');
    if (!strip) return;
    $$('.strip-thumb', strip).forEach((btn) => {
      const camId = btn.dataset.thumbId;
      const isActive = btn.classList.contains('active');
      const existingBadge = $('.rest-badge', btn);
      const existingPeek = $('.strip-peek-btn', btn);
      if (isActive || mode === 'all_live') {
        existingBadge?.remove();
        existingPeek?.remove();
        return;
      }
      const cam = v3.cameras.find((c) => c.id === camId);
      const label = mode === 'balanced'
        ? `5m · ${formatAgo(cam?.lastFrame?.updatedAt)}`
        : `Resting · ${formatAgo(cam?.lastFrame?.updatedAt)}`;
      if (!existingBadge) {
        const badge = document.createElement('span');
        badge.className = 'rest-badge';
        badge.textContent = label;
        btn.appendChild(badge);
      } else {
        existingBadge.textContent = label;
      }
      if (!existingPeek) {
        const peek = document.createElement('button');
        peek.type = 'button';
        peek.className = 'strip-peek-btn';
        peek.title = 'Refresh single snapshot without waking stream continuously';
        peek.textContent = '↻';
        peek.addEventListener('click', async (e) => {
          e.stopPropagation();
          const img = $('img', btn);
          if (!img) return;
          const now = Date.now();
          const prevSrc = img.src;
          img.onload = () => {
            img.onload = null;
            img.onerror = null;
            const meta = {
              url: `/api/cameras/${encodeURIComponent(camId)}/last-frame?t=${now}`,
              updatedAt: new Date(now).toISOString()
            };
            if (cam) cam.lastFrame = meta;
            window.EseeBridge?.updateLastFrame?.(camId, meta);
            decorateThumbnails();
          };
          img.onerror = () => {
            img.onload = null;
            img.onerror = null;
            img.src = prevSrc;
            toast(`No snapshot available from ${cam?.name || 'camera'} yet`, 'error');
          };
          img.src = `/api/cameras/${encodeURIComponent(camId)}/frame?q=sub&t=${now}`;
          toast(`Peeking at ${cam?.name || 'camera'} (solar rest preserved)`);
          setTimeout(() => decorateThumbnails(), 300);
        });
        btn.appendChild(peek);
      }
    });
  }

  function cacheActiveCameraFrame() {
    if (window.EseeBridge?.getState()?.mode === 'demo') return;
    const tile = $('.camera-grid .cam-tile');
    if (!tile) return;
    const camId = tile.dataset.camId;
    const media = $('.cam-media', tile);
    if (!camId || !media) return;
    if (media.tagName === 'IMG') {
      const src = media.currentSrc || media.src || '';
      if (!src || src.includes('/demo/') || src.includes('/last-frame')) return;
    } else if (media.tagName === 'VIDEO' && media.readyState < 2) {
      return;
    }
    const w = media.videoWidth || media.naturalWidth || 0;
    const h = media.videoHeight || media.naturalHeight || 0;
    if (!w || !h) return;
    try {
      const c = document.createElement('canvas');
      c.width = 320;
      c.height = Math.round((h / w) * 320);
      c.getContext('2d').drawImage(media, 0, 0, c.width, c.height);
      const dataUrl = c.toDataURL('image/jpeg', 0.78);
      api(`/api/cameras/${encodeURIComponent(camId)}/cache-frame`, { method: 'POST', body: { dataUrl } })
        .then((res) => {
          if (!res?.lastFrame) return;
          const cam = v3.cameras.find((item) => item.id === camId);
          if (cam) cam.lastFrame = res.lastFrame;
          window.EseeBridge?.updateLastFrame?.(camId, res.lastFrame);
          $$('#focus-strip .strip-thumb').forEach((thumb) => {
            if (thumb.dataset.thumbId === camId) {
              const img = $('img', thumb);
              if (img) img.src = res.lastFrame.url;
            }
          });
          decorateThumbnails();
        })
        .catch(() => {});
    } catch { /* ignore tainted canvas */ }
  }

  function bindSolarEvents() {
    const sel = $('#solar-mode-select');
    if (sel) {
      sel.addEventListener('change', async () => {
        try {
          await api('/api/settings', { method: 'PUT', body: { solar: { batteryMode: sel.value } } });
          v3.solar.batteryMode = sel.value;
          syncSolarUi();
          decorateThumbnails();
          const notes = {
            eco: 'Solar Eco: only active Focus window streams live; thumbnails rest on last frame',
            balanced: 'Balanced: active live + gentle 5-min snapshot peeks on thumbnails',
            all_live: 'All Live: every visible camera streams continuously'
          };
          toast(notes[sel.value] || 'Battery mode updated');
        } catch (err) { toast(err.message, 'error'); }
      });
    }

    // Auto-cache active frame when switching thumbnails
    const strip = $('#focus-strip');
    if (strip) {
      const observer = new MutationObserver(() => decorateThumbnails());
      observer.observe(strip, { childList: true, attributes: true, subtree: false });
      strip.addEventListener('click', () => cacheActiveCameraFrame(), true);
    }

    function isSystemUsingCameras() {
      return (
        document.body.classList.contains('emergency-active') ||
        Boolean(window.EseeBridge?.isDetectionHoldActive?.()) ||
        Boolean(window.EseeBridge?.isRotating?.()) ||
        Boolean(window.EseeV5?.isLiveAiOn?.()) ||
        Boolean(window.EseeV5?.isSlsOn?.()) ||
        Boolean(window.EseeV5?.isTalking?.())
      );
    }

    // Never force Solar Eco sleep just because you switched to another tab or window.
    // Only cache the latest frame cleanly when leaving view if desired.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && $('.view-section.active')?.id === 'view-live') {
        cacheActiveCameraFrame();
      }
    });

    // Wake immediately when a detection triggers All-4 Live
    document.addEventListener('esee:detection-all-live', (ev) => {
      if (ev.detail?.active) {
        v3.lastIdleAt = Date.now();
        const ov = $('#sleep-overlay');
        if (ov) ov.hidden = true;
      }
    });

    $('#btn-resume-live')?.addEventListener('click', () => {
      v3.lastIdleAt = Date.now();
      const ov = $('#sleep-overlay');
      if (ov) ov.hidden = true;
      toast('Live viewing resumed');
    });

    ['pointerdown', 'keydown'].forEach((ev) => {
      document.addEventListener(ev, () => { v3.lastIdleAt = Date.now(); }, { passive: true });
    });

    // Immediately cache resting thumbnail as soon as a live stream/snapshot frame renders
    let liveCacheTimer = null;
    document.addEventListener('esee:live-frame', () => {
      if (liveCacheTimer) return;
      liveCacheTimer = setTimeout(() => {
        liveCacheTimer = null;
        if ($('.view-section.active')?.id === 'view-live') {
          cacheActiveCameraFrame();
        }
      }, 600);
    });

    setInterval(() => {
      const liveOpen = $('.view-section.active')?.id === 'view-live';
      if (liveOpen) cacheActiveCameraFrame();
      const inUse = isSystemUsingCameras();
      if (inUse) {
        const ov = $('#sleep-overlay');
        if (ov && !ov.hidden) ov.hidden = true;
        v3.lastIdleAt = Date.now();
      } else if (v3.solar.batteryMode === 'eco' && Date.now() - v3.lastIdleAt > (v3.solar.idleSleepSec || 300) * 1000) {
        const ov = $('#sleep-overlay');
        if (ov && ov.hidden && liveOpen) {
          cacheActiveCameraFrame();
          ov.hidden = false;
        }
      }
      decorateThumbnails();
    }, 10000);
  }

  // ---------- Schedule Preset Dropdown & Audio Picker ----------
  function populateScheduleAudioDropdown(selectedId = '') {
    const sel = $('#sch-audio-profile');
    if (!sel) return;
    sel.innerHTML = `<option value="">None</option>` +
      v3.audioProfiles.map((p) => `<option value="${escapeHtml(p.id)}"${p.id === selectedId ? ' selected' : ''}>${escapeHtml(p.name)} (${escapeHtml(p.mode)})</option>`).join('');
  }

  function applySchedulePreset(key) {
    if (!key) return;
    $('#btn-add-schedule')?.click();
    if (key === 'custom') return;
    const p = SCHEDULE_PRESETS[key];
    if (!p) return;
    setTimeout(() => {
      $('#sch-name').value = p.name;
      $('#sch-start').value = p.startTime;
      $('#sch-end').value = p.endTime;
      $('#sch-action').value = p.action;
      $('#sch-priority').value = p.priority;
      $('#sch-enabled').checked = true;
      $('#sch-sound').checked = p.sound;
      $('#sch-snapshot').checked = p.snapshot;
      $('#sch-webhook').checked = p.webhook;
      $('#sch-notes').value = p.notes;
      if ($('#sch-target')) $('#sch-target').value = p.target;
      if ($('#sch-light-scene')) $('#sch-light-scene').value = p.lightSceneId || '';
      populateScheduleAudioDropdown(p.audioProfileId || '');
      if ($('#sch-butler')) $('#sch-butler').checked = Boolean(p.butlerEnabled);
      $$('#sch-days .day-pill').forEach((d) => d.classList.toggle('active', p.days.includes(Number(d.dataset.day))));
    }, 30);
  }

  function bindScheduleV3() {
    const quick = $('#sch-preset-quick');
    quick?.addEventListener('change', () => {
      if (!quick.value) return;
      applySchedulePreset(quick.value);
      quick.value = '';
    });

    // Inject audioProfileId & butlerEnabled on save via fetch wrapper only for schedule POST/PUT
    const origFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      if (typeof input === 'string' && /^\/api\/schedules(\/[^/]+)?$/.test(input) && init && (init.method === 'POST' || init.method === 'PUT') && init.body) {
        try {
          const parsed = JSON.parse(init.body);
          if (parsed && parsed.name !== undefined && $('#sch-audio-profile')) {
            parsed.audioProfileId = $('#sch-audio-profile').value || null;
            parsed.butlerEnabled = Boolean($('#sch-butler')?.checked);
            init = { ...init, body: JSON.stringify(parsed) };
          }
        } catch { /* ignore */ }
      }
      return origFetch(input, init);
    };

    $('#btn-add-schedule')?.addEventListener('click', () => populateScheduleAudioDropdown(''));
  }

  // ---------- RF Light Form Field Visibility + Speaker Alerts Tab ----------
  function syncExtendedLightFields() {
    const t = $('#lt-type')?.value || 'demo';
    const isRfHttp = ['http', 'sonoff_rf', 'broadlink_rm'].includes(t);
    const isBond = t === 'bond_bridge';
    const isDemo = t === 'demo';
    $$('.lt-field-host').forEach((el) => { el.hidden = isDemo || t === 'http'; });
    $$('.lt-field-entity').forEach((el) => { el.hidden = isDemo || t === 'http' || t === 'wled'; });
    $$('.lt-field-token').forEach((el) => { el.hidden = isDemo || t === 'http' || t === 'wled' || t === 'sonoff_rf'; });
    $$('.lt-field-http').forEach((el) => { el.hidden = !isRfHttp; });
    if (isBond) {
      const h = $('#lt-host');
      if (h && !h.value) h.placeholder = 'http://192.168.1.40 (Bond IP)';
    }
  }

  function renderAudioProfiles() {
    const el = $('#audio-profiles-list');
    if (!el) return;
    el.innerHTML = v3.audioProfiles.map((p) => `
      <article class="light-card">
        <div class="light-card-head">
          <span class="bulb-dot" style="background:${p.mode === 'voice' ? '#38bdf8' : '#f59e0b'}"></span>
          <span>${escapeHtml(p.name)}</span>
        </div>
        <div class="light-card-meta">${escapeHtml(p.mode === 'voice' ? 'TTS Voice' : p.sound)} · ${p.volume}% · ${escapeHtml(p.speakerTarget)}</div>
        ${p.voiceText ? `<div class="light-card-meta">"${escapeHtml(p.voiceText.slice(0, 60))}"</div>` : ''}
        <div class="light-card-actions">
          <button class="btn-secondary" data-play-aud="${escapeHtml(p.id)}" type="button">Test</button>
          <button class="btn-ghost" data-edit-aud="${escapeHtml(p.id)}" type="button">Edit</button>
        </div>
      </article>
    `).join('');

    $$('[data-play-aud]', el).forEach((b) => b.addEventListener('click', async () => {
      try {
        const res = await api(`/api/audio/${encodeURIComponent(b.dataset.playAud)}/trigger`, { method: 'POST', body: { name: 'Alex', camera: 'Front Porch' } });
        toast(`Playing: ${res.profile.name}`);
      } catch (err) { toast(err.message, 'error'); }
    }));

    $$('[data-edit-aud]', el).forEach((b) => b.addEventListener('click', () => {
      const p = v3.audioProfiles.find((x) => x.id === b.dataset.editAud);
      if (p) resetAudioForm(p);
    }));
  }

  function resetAudioForm(p = null) {
    $('#aud-id').value = p ? p.id : '';
    $('#aud-name').value = p ? p.name : '';
    $('#aud-mode').value = p ? p.mode : 'tone';
    $('#aud-sound').value = p ? p.sound : 'klaxon';
    $('#aud-target').value = p ? p.speakerTarget : 'browser';
    $('#aud-voice-text').value = p ? (p.voiceText || '') : '';
    $('#aud-volume').value = p ? p.volume : 85;
    $('#aud-repeat').value = p ? p.repeat : 2;
    $('#aud-host').value = p ? (p.host || '') : '';
    $('#aud-entity').value = p ? (p.entityId || '') : '';
    $('#btn-delete-audio').hidden = !p;
    const isNet = $('#aud-target').value !== 'browser';
    $$('.aud-net-field').forEach((f) => { f.hidden = !isNet; });
  }

  function bindAudioAndRfEvents() {
    $('#lt-type')?.addEventListener('change', syncExtendedLightFields);
    $('#btn-lights')?.addEventListener('click', () => {
      setTimeout(() => { syncExtendedLightFields(); renderAudioProfiles(); resetAudioForm(null); }, 20);
    });
    $('#aud-target')?.addEventListener('change', () => {
      const isNet = $('#aud-target').value !== 'browser';
      $$('.aud-net-field').forEach((f) => { f.hidden = !isNet; });
    });
    $('#btn-reset-audio-form')?.addEventListener('click', () => resetAudioForm(null));
    $('#btn-stop-audio')?.addEventListener('click', async () => {
      stopBrowserAudio();
      await api('/api/audio/stop', { method: 'POST' }).catch(() => {});
      toast('Audio silenced');
    });
    $('#btn-alarm-stop-all')?.addEventListener('click', async () => {
      stopBrowserAudio();
      await api('/api/alarms/stop-all', { method: 'POST' }).catch(() => {});
      $('#alarm-banner').hidden = true;
      toast('Alarms silenced & lights restored');
    });
    $('#audio-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = $('#aud-id').value;
      const payload = {
        name: $('#aud-name').value.trim(),
        mode: $('#aud-mode').value,
        sound: $('#aud-sound').value,
        speakerTarget: $('#aud-target').value,
        voiceText: $('#aud-voice-text').value.trim(),
        volume: Number($('#aud-volume').value) || 85,
        repeat: Number($('#aud-repeat').value) || 2,
        host: $('#aud-host').value.trim(),
        entityId: $('#aud-entity').value.trim()
      };
      try {
        if (id) {
          const r = await api(`/api/audio/${encodeURIComponent(id)}`, { method: 'PUT', body: payload });
          const idx = v3.audioProfiles.findIndex((p) => p.id === id);
          if (idx !== -1) v3.audioProfiles[idx] = r.profile;
        } else {
          const r = await api('/api/audio', { method: 'POST', body: payload });
          v3.audioProfiles.push(r.profile);
        }
        resetAudioForm(null);
        renderAudioProfiles();
        populateScheduleAudioDropdown();
        toast('Speaker alert saved');
      } catch (err) { toast(err.message, 'error'); }
    });
    $('#btn-delete-audio')?.addEventListener('click', async () => {
      const id = $('#aud-id').value;
      if (!id) return;
      try {
        await api(`/api/audio/${encodeURIComponent(id)}`, { method: 'DELETE' });
        v3.audioProfiles = v3.audioProfiles.filter((p) => p.id !== id);
        resetAudioForm(null);
        renderAudioProfiles();
        populateScheduleAudioDropdown();
        toast('Speaker alert deleted');
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  // ---------- Butler / Doorman AI & Property Documents Vault ----------
  function renderButlerModal() {
    const cfg = v3.butler.config || {};
    $('#btl-enabled').checked = Boolean(cfg.enabled);
    $('#btl-speak').checked = cfg.speakReply !== false;
    $('#btl-escalate').checked = cfg.autoEscalate !== false;
    $('#btl-attitude').value = cfg.attitude || 'polite';
    $('#btl-greeting').value = cfg.customGreeting || '';
    $('#btl-llm-enabled').checked = Boolean(cfg.llmEnabled);
    $('#btl-llm-endpoint').value = cfg.llmEndpoint || 'http://127.0.0.1:11434/api/chat';
    $('#btl-llm-model').value = cfg.llmModel || 'llama3.2';
    $('#btl-key-facts').value = cfg.keyFacts || '';

    $('#btl-camera').innerHTML = v3.cameras.map((c) => `<option value="${escapeHtml(c.id)}"${c.id === cfg.cameraId ? ' selected' : ''}>${escapeHtml(c.name)}</option>`).join('');
    $('#btl-esc-light').innerHTML = `<option value="">No light</option>` + (v3.lighting.scenes || []).map((s) => `<option value="${escapeHtml(s.id)}"${s.id === cfg.escalateLightSceneId ? ' selected' : ''}>${escapeHtml(s.name)}</option>`).join('');
    $('#btl-esc-audio').innerHTML = `<option value="">No klaxon</option>` + v3.audioProfiles.map((a) => `<option value="${escapeHtml(a.id)}"${a.id === cfg.escalateAudioProfileId ? ' selected' : ''}>${escapeHtml(a.name)}</option>`).join('');

    renderButlerChat();
    renderPropertyDocs();
    renderButlerTranscripts();
  }

  function renderButlerChat() {
    const log = $('#butler-chat-log');
    if (!log) return;
    if (v3.chatHistory.length === 0) {
      log.innerHTML = `<div class="chat-meta" style="text-align:center;padding:10px">Click a chip below or type what a visitor says to test your Butler attitude &amp; boundary citations.</div>`;
      return;
    }
    log.innerHTML = v3.chatHistory.map((m) => `
      <div class="chat-bubble ${m.who}${m.escalated ? ' escalated' : ''}">
        <div>${escapeHtml(m.text)}</div>
        ${m.meta ? `<div class="chat-meta">${escapeHtml(m.meta)}</div>` : ''}
      </div>
    `).join('');
    log.scrollTop = log.scrollHeight;
  }

  function renderPropertyDocs() {
    const list = $('#butler-docs-list');
    if (!list) return;
    const docs = v3.butler.docs || [];
    if (docs.length === 0) {
      list.innerHTML = `<div class="doc-item-sub" style="font-style:italic">No uploaded files yet — add a deed, survey, or court order below.</div>`;
      return;
    }
    list.innerHTML = docs.map((d) => `
      <div class="doc-item">
        <div class="doc-item-body">
          <div class="doc-item-title">
            <span>${escapeHtml(d.title)}</span>
            <span class="pill-tag">${escapeHtml(d.category.replace('_', ' '))}</span>
            <span class="pill-tag ${d.quotable ? 'quotable' : 'private'}">${d.quotable ? 'Quotable' : 'Private'}</span>
          </div>
          ${d.summary ? `<div class="doc-item-sub">${escapeHtml(d.summary.slice(0, 140))}</div>` : ''}
          <div class="doc-item-sub">${d.filename ? `${escapeHtml(d.filename)} · ` : ''}${d.hasExtractedText ? 'Text indexed locally' : 'Summary excerpt only'}</div>
        </div>
        <div class="doc-actions">
          <button class="btn-ghost" data-toggle-doc="${escapeHtml(d.id)}" type="button">${d.quotable ? 'Make private' : 'Allow quoting'}</button>
          <button class="btn-danger" data-del-doc="${escapeHtml(d.id)}" type="button" style="height:28px;padding:0 8px">Delete</button>
        </div>
      </div>
    `).join('');

    $$('[data-toggle-doc]', list).forEach((b) => b.addEventListener('click', async () => {
      const doc = v3.butler.docs.find((x) => x.id === b.dataset.toggleDoc);
      if (!doc) return;
      try {
        const res = await api(`/api/butler/docs/${encodeURIComponent(doc.id)}`, { method: 'PUT', body: { quotable: !doc.quotable } });
        const idx = v3.butler.docs.findIndex((x) => x.id === doc.id);
        if (idx !== -1) v3.butler.docs[idx] = res.doc;
        renderPropertyDocs();
      } catch (err) { toast(err.message, 'error'); }
    }));

    $$('[data-del-doc]', list).forEach((b) => b.addEventListener('click', async () => {
      try {
        await api(`/api/butler/docs/${encodeURIComponent(b.dataset.delDoc)}`, { method: 'DELETE' });
        v3.butler.docs = v3.butler.docs.filter((x) => x.id !== b.dataset.delDoc);
        renderPropertyDocs();
        toast('Document removed');
      } catch (err) { toast(err.message, 'error'); }
    }));
  }

  function renderButlerTranscripts() {
    const list = $('#butler-transcripts-list');
    if (!list) return;
    const rows = v3.butler.transcripts || [];
    if (rows.length === 0) {
      list.innerHTML = `<div class="doc-item-sub" style="font-style:italic">No Butler conversations logged yet.</div>`;
      return;
    }
    list.innerHTML = rows.map((t) => `
      <div class="doc-item">
        <div class="doc-item-body">
          <div class="doc-item-title">
            <span>${escapeHtml(t.cameraName)}</span>
            <span class="pill-tag">${escapeHtml(t.attitude)}</span>
            ${t.escalated ? '<span class="pill-tag alert">Escalated</span>' : ''}
          </div>
          <div class="doc-item-sub"><strong>Visitor:</strong> ${escapeHtml(t.visitorMessage)}</div>
          <div class="doc-item-sub"><strong>Butler:</strong> ${escapeHtml(t.reply)}</div>
          <div class="doc-item-sub">${escapeHtml(new Date(t.timestamp).toLocaleString())}</div>
        </div>
      </div>
    `).join('');
  }

  async function sendButlerTest(message) {
    if (message) v3.chatHistory.push({ who: 'visitor', text: message });
    renderButlerChat();
    try {
      const res = await api('/api/butler/respond', {
        method: 'POST',
        body: {
          visitorMessage: message,
          attitude: $('#btl-attitude').value,
          cameraId: $('#btl-camera').value
        }
      });
      const citeMeta = res.citations?.length ? ` · cited: ${res.citations.map((c) => c.sourceTitle).join(', ')}` : '';
      v3.chatHistory.push({
        who: 'butler',
        text: res.reply,
        escalated: res.escalate,
        meta: `${res.attitude} · ${res.source}${citeMeta}${res.escalate ? ' · ESCALATED TO ALARM' : ''}`
      });
      v3.butler.transcripts.unshift(res.entry);
      renderButlerChat();
      renderButlerTranscripts();
    } catch (err) { toast(err.message, 'error'); }
  }

  function bindButlerEvents() {
    $('#btn-butler')?.addEventListener('click', async () => {
      await refreshV3State().catch(() => {});
      renderButlerModal();
      $('#butler-modal').hidden = false;
    });
    $$('#butler-modal [data-butler-tab]').forEach((tab) => tab.addEventListener('click', () => {
      $$('#butler-modal [data-butler-tab]').forEach((t) => t.classList.toggle('active', t === tab));
      $$('#butler-modal [data-butler-pane]').forEach((p) => p.classList.toggle('active', p.dataset.butlerPane === tab.dataset.butlerTab));
    }));
    $('#btn-save-butler')?.addEventListener('click', async () => {
      try {
        v3.butler = await api('/api/butler', {
          method: 'PUT',
          body: {
            enabled: $('#btl-enabled').checked,
            cameraId: $('#btl-camera').value,
            attitude: $('#btl-attitude').value,
            speakReply: $('#btl-speak').checked,
            autoEscalate: $('#btl-escalate').checked,
            escalateLightSceneId: $('#btl-esc-light').value || null,
            escalateAudioProfileId: $('#btl-esc-audio').value || null,
            customGreeting: $('#btl-greeting').value.trim(),
            llmEnabled: $('#btl-llm-enabled').checked,
            llmEndpoint: $('#btl-llm-endpoint').value.trim(),
            llmModel: $('#btl-llm-model').value.trim()
          }
        });
        toast('Butler AI settings saved');
      } catch (err) { toast(err.message, 'error'); }
    });
    $('#btn-save-key-facts')?.addEventListener('click', async () => {
      try {
        v3.butler = await api('/api/butler', { method: 'PUT', body: { keyFacts: $('#btl-key-facts').value } });
        toast('Key property facts saved');
      } catch (err) { toast(err.message, 'error'); }
    });
    $$('[data-btl-sample]').forEach((btn) => btn.addEventListener('click', () => sendButlerTest(btn.dataset.btlSample)));
    $('#btn-btl-send')?.addEventListener('click', () => {
      const inp = $('#btl-visitor-input');
      const val = inp.value.trim();
      inp.value = '';
      sendButlerTest(val);
    });
    $('#btl-visitor-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); $('#btn-btl-send').click(); }
    });

    $('#doc-upload-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const file = $('#doc-file').files?.[0] || null;
      let fileDataUrl = null;
      let originalName = '';
      if (file) {
        originalName = file.name;
        fileDataUrl = await new Promise((resolve) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result));
          r.readAsDataURL(file);
        });
      }
      try {
        const res = await api('/api/butler/docs', {
          method: 'POST',
          body: {
            title: $('#doc-title').value.trim(),
            category: $('#doc-category').value,
            quotable: $('#doc-quotable').checked,
            summary: $('#doc-summary').value.trim(),
            originalName,
            fileDataUrl
          }
        });
        v3.butler.docs.unshift(res.doc);
        $('#doc-title').value = '';
        $('#doc-summary').value = '';
        $('#doc-file').value = '';
        $('#doc-quotable').checked = false;
        renderPropertyDocs();
        toast('Property document added locally');
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  // ---------- Live SSE Listener for Audio & Butler Speech ----------
  function connectV3Sse() {
    const es = new EventSource('/api/stream/events');
    es.addEventListener('audio', (e) => {
      try {
        const msg = JSON.parse(e.data);
        const p = msg.profile;
        if (!p) return;
        if (p.speakerTarget === 'browser') {
          if (p.mode === 'voice' && msg.renderedText) speakText(msg.renderedText, p.volume);
          else playTonePattern(p.sound, p.volume, p.repeat);
        }
      } catch { /* ignore */ }
    });
    es.addEventListener('audio_stop', () => stopBrowserAudio());
    es.addEventListener('butler_speak', (e) => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.text) speakText(msg.text, 90, msg.attitude || '');
      } catch { /* ignore */ }
    });
  }

  // ---------- Inline Rename & NVR Auto-Detect Ports + Bulk Names ----------
  function renderWizardCameraNames() {
    const box = $('#wizard-camera-names');
    const chSel = $('#nvr-channels');
    if (!box || !chSel) return;
    const count = Math.max(1, Math.min(16, Number(chSel.value) || 4));
    const existing = $$('input', box).map((i) => i.value);
    const items = [];
    for (let i = 0; i < count; i += 1) {
      const val = existing[i] !== undefined ? existing[i] : (v3.cameras[i]?.name || `Camera ${i + 1}`);
      items.push(`<input type="text" data-ch-name="${i}" value="${escapeHtml(val)}" placeholder="CH${i + 1} name" style="height:32px;padding:0 9px;border-radius:6px;background:var(--bg-input);border:1px solid var(--border);color:var(--text)" />`);
    }
    box.innerHTML = items.join('');
  }

  function bindRenameAndDetect() {
    // Inline pencil rename inside Focus Inspector
    $('#btn-inline-rename')?.addEventListener('click', async () => {
      const titleEl = $('#insp-title');
      const tile = $('.camera-grid .cam-tile');
      const camId = tile?.dataset?.camId;
      if (!camId || !titleEl) return;
      const current = titleEl.textContent.trim();
      const next = window.prompt('Rename camera:', current);
      if (!next || !next.trim() || next.trim() === current) return;
      try {
        await api(`/api/cameras/${encodeURIComponent(camId)}`, { method: 'PUT', body: { name: next.trim() } });
        titleEl.textContent = next.trim();
        const osdName = $('.cam-name', tile);
        if (osdName) osdName.textContent = next.trim();
        const thumb = $(`.strip-thumb[data-thumb-id="${camId}"] .strip-thumb-label`);
        if (thumb) {
          const timeSpan = thumb.querySelector('span');
          thumb.textContent = `${next.trim()} `;
          if (timeSpan) thumb.appendChild(timeSpan);
        }
        const cam = v3.cameras.find((c) => c.id === camId);
        if (cam) cam.name = next.trim();
        toast(`Renamed to ${next.trim()}`);
      } catch (err) { toast(err.message, 'error'); }
    });

    // Populate CH1-CH4 name boxes whenever Setup modal opens or channel count changes
    $('#btn-nvr-setup')?.addEventListener('click', () => {
      setTimeout(() => {
        if ($('#nvr-host') && !$('#nvr-host').value) $('#nvr-host').value = '192.168.1.100';
        renderWizardCameraNames();
      }, 25);
    });
    $('#nvr-channels')?.addEventListener('change', renderWizardCameraNames);

    // Inject bulk camera names into POST /api/nvr/apply
    const prevFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      if (typeof input === 'string' && input === '/api/nvr/apply' && init && init.method === 'POST' && init.body) {
        try {
          const body = JSON.parse(init.body);
          const names = $$('#wizard-camera-names input[data-ch-name]').map((i) => i.value.trim());
          if (names.length) body.names = names;
          init = { ...init, body: JSON.stringify(body) };
        } catch { /* ignore */ }
      }
      return prevFetch(input, init);
    };

    // Auto-Detect EseeCloud NVR Ports button
    $('#btn-detect-nvr')?.addEventListener('click', async () => {
      const box = $('#nvr-test-result');
      const host = $('#nvr-host')?.value.trim() || '192.168.1.100';
      const username = $('#nvr-username')?.value.trim() || 'admin';
      const password = $('#nvr-password')?.value || '';
      if (!box) return;
      box.hidden = false;
      box.className = 'test-result';
      box.textContent = `Scanning EseeCloud ports on ${host} (10000 KP2P, 554, 34567, 80, 8080, 8000, 5543, 8554)…`;

      try {
        const res = await api('/api/nvr/detect', { method: 'POST', body: { host, username, password } });
        if (res.recommended) {
          const r = res.recommended;
          const radio = $(`input[name="nvr-protocol"][value="${r.protocol}"]`);
          if (radio) {
            radio.checked = true;
            radio.dispatchEvent(new Event('change'));
          }
          $('#nvr-port').value = r.port;
          $('#nvr-http-port').value = r.httpPort;
          $('#nvr-port').dispatchEvent(new Event('input'));
          box.className = 'test-result ok';
          const foundList = res.openPorts.map((p) => `${p.port} (${p.label}, ${p.latencyMs}ms)`).join(', ');
          box.innerHTML = `<div><strong>Found open ports:</strong> ${escapeHtml(foundList)}</div>` +
            `<div><strong>Auto-selected:</strong> ${escapeHtml(r.protocol.toUpperCase())} port ${r.port}</div>` +
            (res.kp2pHello ? `<div><strong>KP2P Handshake:</strong> ${escapeHtml(res.kp2pHello.detail)}</div>` : '') +
            (res.snapshot ? `<div><strong>Snapshot check:</strong> ${escapeHtml(res.snapshot.detail)}</div>` : '');
          toast(`Selected ${r.protocol.toUpperCase()} port ${r.port}`);
        } else {
          box.className = 'test-result warn';
          box.innerHTML = `<div><strong>No standard EseeCloud ports responded on ${escapeHtml(host)}.</strong></div>` +
            `<div>Confirm the PC and hub box are on the same home Wi-Fi/router, and verify the IP in the hub's Network Settings.</div>`;
        }
      } catch (err) {
        box.className = 'test-result warn';
        box.textContent = err.message;
      }
    });
  }

  // ---------- Init ----------
  setTimeout(async () => {
    try { await refreshV3State(); } catch { /* ignore */ }
    bindSolarEvents();
    bindScheduleV3();
    bindAudioAndRfEvents();
    bindButlerEvents();
    bindRenameAndDetect();
    connectV3Sse();
  }, 150);
})();
