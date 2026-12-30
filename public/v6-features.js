/* EseeView v6 — Auntie Voice/Text Bar, Activity Search, Visits, Voices/Clips, Owners Lock, Kiosk Admin, Spotlight/Siren & Vehicle Intel */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function toast(msg, type = 'info') {
    if (window.EseeBridge?.toast) return window.EseeBridge.toast(msg, type);
    console.log(`[v6] ${msg}`);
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

  const v6 = {
    voicesCfg: {},
    browserVoices: [],
    speakReplies: false,
    ownersState: null,
    activeSpotlights: new Set(),
    activeSirens: new Set(),
    recorder: null,
    recChunks: [],
    recognition: null,
    listening: false,
    audioInEnabled: false
  };

  // ---------- Speech Synthesis Helper (Original warm/firm older Midwestern Auntie preset) ----------
  function loadBrowserVoices() {
    if (!('speechSynthesis' in window)) return;
    v6.browserVoices = window.speechSynthesis.getVoices() || [];
  }

  function pickPreferredAuntieVoice(savedName) {
    if (!v6.browserVoices.length) loadBrowserVoices();
    if (savedName) {
      const exact = v6.browserVoices.find((v) => v.name === savedName);
      if (exact) return exact;
    }
    const prefs = ['Aria', 'Michelle', 'Ava', 'Jenny', 'Zira', 'Samantha', 'Victoria', 'Google US English'];
    for (const p of prefs) {
      const found = v6.browserVoices.find((v) => v.name.includes(p) && /^en/i.test(v.lang));
      if (found) return found;
    }
    return v6.browserVoices.find((v) => /^en/i.test(v.lang)) || v6.browserVoices[0] || null;
  }

  function speakText(text, mode = 'auntie') {
    if (!('speechSynthesis' in window) || !text) return;
    const cfg = v6.voicesCfg?.[mode] || { voiceName: '', pitch: 0.92, rate: 0.92 };
    const utter = new SpeechSynthesisUtterance(String(text));
    const voice = pickPreferredAuntieVoice(cfg.voiceName);
    if (voice) utter.voice = voice;
    utter.pitch = Number(cfg.pitch) || 0.92;
    utter.rate = Number(cfg.rate) || 0.92;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utter);
  }

  window.EseeV6 = {
    speakText,
    openModal,
    refreshOwnersBadge,
    inspectVehicleForIdentity,
    triggerCameraControl
  };

  // ---------- Generic Modal Injection Helper ----------
  function ensureModal(id, title, sub, bodyHtml) {
    let el = document.getElementById(id);
    if (el) return el;
    el = document.createElement('div');
    el.className = 'modal-backdrop';
    el.id = id;
    el.hidden = true;
    el.innerHTML = `
      <div class="modal-dialog modal-lg" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div>
            <h2>${esc(title)}</h2>
            <p>${esc(sub)}</p>
          </div>
          <button class="icon-btn" type="button" data-v6-close="${id}" aria-label="Close">✕</button>
        </div>
        <div class="modal-body" id="${id}-body">${bodyHtml}</div>
      </div>
    `;
    document.body.appendChild(el);
    el.addEventListener('click', (e) => {
      if (e.target === el || e.target.closest(`[data-v6-close="${id}"]`)) {
        el.hidden = true;
      }
    });
    return el;
  }

  function openModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.hidden = false;
    if (id === 'v6-visits-modal') renderVisitsModal();
    if (id === 'v6-voices-modal') renderVoicesModal();
    if (id === 'v6-owners-modal') renderOwnersModal();
    if (id === 'v6-vehicles-modal') renderVehiclesModal();
  }

  // ---------- Camera Spotlight & Siren Controls ----------
  async function triggerCameraControl(camId, action, on) {
    try {
      const res = await api(`/api/cameras/${encodeURIComponent(camId)}/${action}`, {
        method: 'POST',
        body: { on, durationSec: action === 'siren' ? 30 : 90 }
      });
      const key = action === 'siren' ? v6.activeSirens : v6.activeSpotlights;
      if (on) key.add(camId); else key.delete(camId);
      injectCameraQuickButtons();
      toast(res.note || `${action === 'siren' ? 'Camera siren' : 'Spotlight'} turned ${on ? 'ON' : 'OFF'}`);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function injectCameraQuickButtons() {
    const tiles = $$('#camera-grid .cam-tile');
    const cams = window.EseeBridge?.getState?.()?.cameras || [];
    for (const tile of tiles) {
      const camId = tile.getAttribute('data-cam-id');
      if (!camId) continue;
      const topBar = tile.querySelector('.cam-osd-top');
      if (!topBar) continue;
      let wrap = topBar.querySelector('.cam-v6-actions');
      if (!wrap) {
        wrap = document.createElement('span');
        wrap.className = 'cam-v6-actions';
        topBar.appendChild(wrap);
      }
      const lightOn = v6.activeSpotlights.has(camId);
      const sirenOn = v6.activeSirens.has(camId);
      const cam = cams.find((c) => c.id === camId);
      const label = cam ? cam.name : 'Camera';
      wrap.innerHTML = `
        <button type="button" class="cam-v6-btn${lightOn ? ' on' : ''}" data-act="spotlight" title="Toggle ${esc(label)} Spotlight">💡</button>
        <button type="button" class="cam-v6-btn${sirenOn ? ' siren-on' : ''}" data-act="siren" title="Toggle ${esc(label)} Siren">🚨</button>
      `;
      wrap.querySelector('[data-act="spotlight"]').onclick = (e) => {
        e.stopPropagation();
        triggerCameraControl(camId, 'spotlight', !v6.activeSpotlights.has(camId));
      };
      wrap.querySelector('[data-act="siren"]').onclick = (e) => {
        e.stopPropagation();
        triggerCameraControl(camId, 'siren', !v6.activeSirens.has(camId));
      };
    }
  }

  // ---------- Auntie Unified Voice + Text Command Bar ----------
  function showAuntieReply(text, warn = false) {
    const el = $('#auntie-cmd-reply');
    if (!el) return;
    el.textContent = text;
    el.className = 'auntie-reply' + (warn ? ' warn' : '');
    el.hidden = !text;
  }

  async function runAuntieCommand(rawText, source = 'ui') {
    const text = String(rawText || '').trim();
    if (!text) return;
    try {
      const data = await api('/api/command', { method: 'POST', body: { text, source } });
      showAuntieReply(data.reply || 'Done.', false);
      if (v6.speakReplies && data.reply) speakText(data.reply, 'auntie');
      const p = data.parsed || {};
      if (p.kind === 'search') {
        $('#tab-activity')?.click();
        const sInput = $('#activity-search-input');
        if (sInput) {
          sInput.value = p.query || '';
          runActivitySearch(p.query || '');
        }
      } else if (p.kind === 'add_visit') {
        if (!$('#v6-visits-modal')?.hidden) renderVisitsModal();
      } else if (p.kind === 'emergency') {
        $('#btn-emergency')?.click();
      } else if (p.kind === 'eco') {
        const sel = $('#solar-mode-select');
        if (sel) { sel.value = 'eco'; sel.dispatchEvent(new Event('change')); }
      } else if (p.kind === 'live_ai' || p.kind === 'toggle_live_ai') {
        const btn = $('#btn-live-ai');
        if (btn && btn.classList.contains('active') !== Boolean(p.on)) btn.click();
      } else if (p.kind === 'sls_mode' || p.kind === 'toggle_sls') {
        const btn = $('#btn-sls-mode');
        if (btn && btn.classList.contains('active') !== Boolean(p.on)) btn.click();
      } else if (p.kind === 'refresh_map') {
        window.EseeMapV4?.refresh?.();
      } else if (p.kind === 'weather_filter' && p.filter) {
        window.EseeMapV4?.setWeatherFilter?.(p.filter);
      } else if (p.kind === 'focus_camera' && p.cameraId) {
        window.EseeBridge?.focusCamera?.(p.cameraId, false);
      } else if (p.kind === 'house_lights' && p.on === false) {
        await api('/api/alarms/stop-all', { method: 'POST' }).catch(() => {});
      }
    } catch (err) {
      showAuntieReply(err.message, true);
      toast(err.message, 'error');
    }
  }

  function bindAuntieBar() {
    const input = $('#auntie-cmd-input');
    const runBtn = $('#auntie-cmd-run');
    const micBtn = $('#auntie-cmd-mic');
    const speakChk = $('#auntie-speak-toggle');
    if (!input || !runBtn) return;

    const submit = () => {
      const val = input.value.trim();
      if (!val) return;
      input.value = '';
      runAuntieCommand(val, 'ui');
    };
    runBtn.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
    });
    if (speakChk) {
      speakChk.addEventListener('change', () => { v6.speakReplies = speakChk.checked; });
    }

    if (micBtn) {
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRec) {
        micBtn.title = 'Voice input requires Chrome or Edge (Web Speech API)';
        micBtn.disabled = true;
      } else {
        micBtn.addEventListener('click', () => {
          if (v6.listening && v6.recognition) {
            v6.recognition.stop();
            return;
          }
          const rec = new SpeechRec();
          rec.lang = 'en-US';
          rec.interimResults = false;
          rec.maxAlternatives = 1;
          v6.recognition = rec;
          v6.listening = true;
          micBtn.classList.add('listening');
          micBtn.textContent = '● Listening';
          rec.onresult = (ev) => {
            const transcript = ev.results?.[0]?.[0]?.transcript || '';
            if (transcript) {
              input.value = transcript;
              runAuntieCommand(transcript, 'voice_ui');
            }
          };
          rec.onerror = (ev) => showAuntieReply(`Mic notice: ${ev.error || 'could not hear speech'}`, true);
          rec.onend = () => {
            v6.listening = false;
            micBtn.classList.remove('listening');
            micBtn.textContent = '🎤 Mic';
          };
          rec.start();
        });
      }
    }
  }

  // ---------- Activity Search Bar ----------
  async function runActivitySearch(query) {
    const q = String(query || '').trim();
    const listEl = $('#events-list');
    if (!listEl) return;
    if (!q) {
      // Reload unfiltered recent activity events through standard click refresh
      $('#activity-filters .filter-pill.active')?.click();
      return;
    }
    try {
      const data = await api(`/api/events/search?q=${encodeURIComponent(q)}`);
      const events = data.events || [];
      if (!events.length) {
        listEl.innerHTML = `<div class="empty-state"><p>No events match "<strong>${esc(q)}</strong>"</p><span>Try a name, camera, plate, OCR keyword (FedEx/POLICE), color, make/model, or trait.</span></div>`;
        return;
      }
      listEl.innerHTML = events.map((ev) => {
        const ts = ev.timestamp ? new Date(ev.timestamp).toLocaleString() : '';
        const traits = Array.isArray(ev.nonStockTraits) ? ev.nonStockTraits : [];
        const badges = [
          ev.plate ? `<span class="v6-badge">Plate ${esc(ev.plate)}</span>` : '',
          ev.ocrText ? `<span class="v6-badge delivery">${esc(ev.ocrText.slice(0, 28))}</span>` : '',
          ev.vehicleColor ? `<span class="v6-badge">${esc(ev.vehicleColor)}</span>` : '',
          (ev.vehicleMake || ev.vehicleModel) ? `<span class="v6-badge">${esc([ev.yearRange, ev.vehicleMake, ev.vehicleModel].filter(Boolean).join(' '))}</span>` : '',
          ...traits.map((t) => `<span class="v6-badge trait">${esc(t)}</span>`)
        ].filter(Boolean).join(' ');
        return `
          <div class="event-row">
            <div class="event-main">
              <strong>${esc(ev.label || ev.type || 'Event')}</strong>
              <span>${esc(ev.cameraName || '')}</span>
              ${badges ? `<div style="margin-top:4px;display:flex;flex-wrap:wrap;gap:4px">${badges}</div>` : ''}
              <div style="font-size:0.8rem;color:#94a3b8;margin-top:2px">${esc(ev.message || '')}</div>
            </div>
            <div class="event-time mono">${esc(ts)}</div>
          </div>
        `;
      }).join('');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function bindActivitySearch() {
    const input = $('#activity-search-input');
    const clearBtn = $('#activity-search-clear');
    if (!input) return;
    let t = null;
    input.addEventListener('input', () => {
      clearTimeout(t);
      t = setTimeout(() => runActivitySearch(input.value), 180);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); runActivitySearch(input.value); }
    });
    clearBtn?.addEventListener('click', () => {
      input.value = '';
      runActivitySearch('');
    });
  }

  // ---------- Deliveries & Guests Scheduler Modal ----------
  async function renderVisitsModal() {
    const body = $('#v6-visits-modal-body');
    if (!body) return;
    let visits = [];
    try {
      const data = await api('/api/visits');
      visits = data.visits || [];
    } catch (err) {
      body.innerHTML = `<p style="color:#fca5a5">${esc(err.message)}</p>`;
      return;
    }
    body.innerHTML = `
      <div class="v6-grid-2">
        <form class="v6-card" id="v6-visit-form">
          <h4>Schedule Delivery or Guest</h4>
          <label class="field"><span>Name / Company</span><input id="vst-name" required placeholder="e.g. FedEx package, Aunt Sarah" /></label>
          <div class="v6-grid-2">
            <label class="field"><span>Type</span>
              <select id="vst-type">
                <option value="delivery">Delivery</option>
                <option value="guest">Guest</option>
                <option value="service">Contractor / Service</option>
              </select>
            </label>
            <label class="field"><span>Date</span><input id="vst-date" type="date" value="${new Date().toISOString().slice(0, 10)}" /></label>
          </div>
          <div class="v6-grid-2">
            <label class="field"><span>Arrival Time</span><input id="vst-arrive" type="time" value="09:00" /></label>
            <label class="field"><span>Departure Time</span><input id="vst-depart" type="time" value="17:00" /></label>
          </div>
          <label class="field"><span>Notes</span><input id="vst-notes" placeholder="e.g. Leave at porch, white van, gate code reminder..." /></label>
          <button type="submit" class="btn-primary">Add to Schedule</button>
        </form>
        <div class="v6-card">
          <h4>Upcoming &amp; Recent (${visits.length})</h4>
          <div class="v6-list">
            ${visits.length ? visits.map((v) => `
              <div class="v6-row-item">
                <div>
                  <div><span class="v6-badge ${esc(v.type)}">${esc(v.type)}</span> <strong>${esc(v.name)}</strong> <span class="meta">(${esc(v.status)})</span></div>
                  <div class="meta">${esc(v.date || '')} ${esc(v.arrivalTime || '')}–${esc(v.departureTime || '')} ${v.notes ? `· ${esc(v.notes)}` : ''}</div>
                </div>
                <div style="display:flex;gap:4px;flex-shrink:0">
                  ${v.status === 'expected' ? `<button type="button" class="btn-secondary" data-vst-st="${esc(v.id)}" data-st="arrived" style="padding:3px 7px;font-size:.72rem">Arrived</button>` : ''}
                  ${v.status !== 'departed' ? `<button type="button" class="btn-secondary" data-vst-st="${esc(v.id)}" data-st="departed" style="padding:3px 7px;font-size:.72rem">Done</button>` : ''}
                  <button type="button" class="icon-btn" data-vst-del="${esc(v.id)}" title="Delete">✕</button>
                </div>
              </div>
            `).join('') : '<div class="meta">No visits scheduled yet. Try typing "Expect FedEx at 3pm" in the Auntie bar!</div>'}
          </div>
        </div>
      </div>
    `;
    $('#v6-visit-form', body)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/visits', {
          method: 'POST',
          body: {
            name: $('#vst-name', body).value.trim(),
            type: $('#vst-type', body).value,
            date: $('#vst-date', body).value || new Date().toISOString().slice(0, 10),
            arrivalTime: $('#vst-arrive', body).value || '09:00',
            departureTime: $('#vst-depart', body).value || '17:00',
            notes: $('#vst-notes', body).value.trim()
          }
        });
        toast('Visit scheduled');
        renderVisitsModal();
      } catch (err) { toast(err.message, 'error'); }
    });
    $$('[data-vst-st]', body).forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api(`/api/visits/${encodeURIComponent(btn.dataset.vstSt)}`, { method: 'PUT', body: { status: btn.dataset.st } });
          renderVisitsModal();
        } catch (err) { toast(err.message, 'error'); }
      });
    });
    $$('[data-vst-del]', body).forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api(`/api/visits/${encodeURIComponent(btn.dataset.vstDel)}`, { method: 'DELETE' });
          renderVisitsModal();
        } catch (err) { toast(err.message, 'error'); }
      });
    });
  }

  // ---------- Per-Mode Voice Selector & Prerecorded Audio Clips Modal ----------
  async function renderVoicesModal() {
    const body = $('#v6-voices-modal-body');
    if (!body) return;
    loadBrowserVoices();
    const [voicesRes, clipsRes] = await Promise.all([
      api('/api/voices').catch(() => ({ voices: {} })),
      api('/api/audio-clips').catch(() => ({ clips: [] }))
    ]);
    v6.voicesCfg = voicesRes.voices || {};
    const clips = clipsRes.clips || [];
    const modes = [
      ['auntie', 'Auntie (warm, firm older Midwestern)'],
      ['polite', 'Butler · Polite'],
      ['firm', 'Butler · Firm'],
      ['delivery', 'Delivery Greeting'],
      ['emergency', 'Emergency Alert'],
      ['talkbox', 'Talkbox / SLS']
    ];
    const voiceOptions = (selected) => `
      <option value="">Auto (best natural voice)</option>
      ${v6.browserVoices.map((v) => `<option value="${esc(v.name)}"${v.name === selected ? ' selected' : ''}>${esc(v.name)} (${esc(v.lang)})</option>`).join('')}
    `;
    body.innerHTML = `
      <div class="v6-card" style="margin-bottom:12px">
        <h4>Per-Mode Voice Presets</h4>
        <div class="meta">Uses built-in local browser voices (original Auntie persona — no celebrity voice cloning).</div>
        <div class="v6-list" style="max-height:300px">
          ${modes.map(([k, lbl]) => {
            const c = v6.voicesCfg[k] || { voiceName: '', pitch: 0.92, rate: 0.92 };
            return `
              <div class="v6-row-item" style="flex-wrap:wrap" data-vmode="${k}">
                <strong style="min-width:175px">${esc(lbl)}</strong>
                <select class="vm-name" style="flex:1;min-width:160px">${voiceOptions(c.voiceName)}</select>
                <label style="font-size:.72rem;display:flex;align-items:center;gap:4px">Pitch <input class="vm-pitch" type="number" step="0.02" min="0.5" max="1.6" value="${esc(c.pitch)}" style="width:60px" /></label>
                <label style="font-size:.72rem;display:flex;align-items:center;gap:4px">Rate <input class="vm-rate" type="number" step="0.02" min="0.5" max="1.6" value="${esc(c.rate)}" style="width:60px" /></label>
                <button type="button" class="btn-secondary vm-test" style="padding:3px 8px;font-size:.75rem">Test</button>
              </div>
            `;
          }).join('')}
        </div>
        <div style="display:flex;justify-content:flex-end"><button type="button" class="btn-primary" id="btn-save-voices">Save Voice Settings</button></div>
      </div>

      <div class="v6-card">
        <h4>Prerecorded Voice Messages (Record or Upload)</h4>
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
          <input id="clip-name-input" type="text" placeholder="Message name (e.g. Please leave packages at door)" style="flex:1;min-width:200px" />
          <button type="button" class="btn-secondary" id="btn-clip-record">● Record Mic</button>
          <label class="btn-secondary" style="cursor:pointer;margin:0">Upload Audio<input id="clip-file-input" type="file" accept="audio/*" hidden /></label>
        </div>
        <div class="v6-list" style="margin-top:8px">
          ${clips.length ? clips.map((c) => `
            <div class="v6-row-item">
              <div style="flex:1;min-width:140px"><strong>${esc(c.name)}</strong><div class="meta">${Math.max(1, Math.round((c.sizeBytes || 0) / 1024))} KB</div></div>
              <audio controls preload="none" src="${esc(c.url)}" style="height:32px;max-width:220px"></audio>
              <button type="button" class="icon-btn" data-clip-del="${esc(c.id)}" title="Delete">✕</button>
            </div>
          `).join('') : '<div class="meta">No recorded messages yet.</div>'}
        </div>
      </div>
    `;

    $$('[data-vmode] .vm-test', body).forEach((btn) => {
      btn.addEventListener('click', () => {
        const row = btn.closest('[data-vmode]');
        const mode = row.dataset.vmode;
        v6.voicesCfg[mode] = {
          voiceName: row.querySelector('.vm-name').value,
          pitch: Number(row.querySelector('.vm-pitch').value) || 0.92,
          rate: Number(row.querySelector('.vm-rate').value) || 0.92
        };
        speakText(mode === 'auntie'
          ? 'Well hey there Nephew and Niece, Auntie is keeping an eye on the place for ya.'
          : 'Hello, this is a test of your property voice alert.', mode);
      });
    });

    $('#btn-save-voices', body)?.addEventListener('click', async () => {
      const payload = {};
      $$('[data-vmode]', body).forEach((row) => {
        payload[row.dataset.vmode] = {
          voiceName: row.querySelector('.vm-name').value,
          pitch: Number(row.querySelector('.vm-pitch').value) || 0.92,
          rate: Number(row.querySelector('.vm-rate').value) || 0.92
        };
      });
      try {
        const res = await api('/api/voices', { method: 'PUT', body: payload });
        v6.voicesCfg = res.voices || payload;
        toast('Saved voice presets');
      } catch (err) { toast(err.message, 'error'); }
    });

    $('#clip-file-input', body)?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const name = $('#clip-name-input', body)?.value.trim() || file.name.replace(/\.[^.]+$/, '');
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          await api('/api/audio-clips', { method: 'POST', body: { name, dataUrl: reader.result } });
          toast('Uploaded voice clip');
          renderVoicesModal();
        } catch (err) { toast(err.message, 'error'); }
      };
      reader.readAsDataURL(file);
    });

    const recBtn = $('#btn-clip-record', body);
    recBtn?.addEventListener('click', async () => {
      if (v6.recorder && v6.recorder.state === 'recording') {
        v6.recorder.stop();
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        v6.recChunks = [];
        const mr = new MediaRecorder(stream);
        v6.recorder = mr;
        mr.ondataavailable = (ev) => { if (ev.data?.size) v6.recChunks.push(ev.data); };
        mr.onstop = () => {
          stream.getTracks().forEach((t) => t.stop());
          const blob = new Blob(v6.recChunks, { type: mr.mimeType || 'audio/webm' });
          const reader = new FileReader();
          reader.onload = async () => {
            const name = $('#clip-name-input', body)?.value.trim() || `Recording ${new Date().toLocaleTimeString()}`;
            try {
              await api('/api/audio-clips', { method: 'POST', body: { name, dataUrl: reader.result } });
              toast('Saved voice recording');
              renderVoicesModal();
            } catch (err) { toast(err.message, 'error'); }
          };
          reader.readAsDataURL(blob);
        };
        mr.start();
        recBtn.textContent = '■ Stop & Save';
        recBtn.classList.add('listening');
      } catch (err) {
        toast(`Mic unavailable: ${err.message}`, 'error');
      }
    });

    $$('[data-clip-del]', body).forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api(`/api/audio-clips/${encodeURIComponent(btn.dataset.clipDel)}`, { method: 'DELETE' });
          renderVoicesModal();
        } catch (err) { toast(err.message, 'error'); }
      });
    });
  }

  // ---------- Two-Owner Lock (Nephew & Niece), Biometrics, Zones & Audit Log ----------
  async function refreshOwnersBadge() {
    try {
      const data = await api('/api/owners');
      v6.ownersState = data;
      const btn = $('#btn-v6-owners');
      if (btn) {
        const label = data.currentOwner
          ? `👤 ${data.currentOwner.name}`
          : (data.lockActive ? '🔒 Sign In' : 'Owners');
        btn.textContent = label;
        btn.classList.toggle('locked', Boolean(data.lockActive && !data.currentOwner));
      }
    } catch { /* ignore */ }
  }

  async function renderOwnersModal() {
    const body = $('#v6-owners-modal-body');
    if (!body) return;
    const [ownersData, zonesData, camMicData] = await Promise.all([
      api('/api/owners').catch(() => ({ owners: [], audit: [], lockEnabled: false, lockActive: false })),
      api('/api/zones').catch(() => ({ zones: [] })),
      api('/api/audio-in/0/status').catch(() => ({ enabled: false, supported: true }))
    ]);
    v6.ownersState = ownersData;
    v6.audioInEnabled = Boolean(camMicData.enabled);
    const owners = ownersData.owners || [];
    const zones = zonesData.zones || [];
    const audit = ownersData.audit || [];
    body.innerHTML = `
      <div class="v6-grid-2">
        <div class="v6-card">
          <h4>Authorized Owners (Nephew &amp; Niece)</h4>
          <div class="meta">Unlocked by default until a PIN is set. Face/voice uploads are optional second-factor stubs for later.</div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <label class="check-item"><input type="checkbox" id="own-lock-toggle"${ownersData.lockEnabled ? ' checked' : ''} /> Require sign-in for settings &amp; alarm changes</label>
            ${ownersData.currentOwner ? `<button type="button" class="btn-secondary" id="own-logout-btn" style="padding:3px 9px;font-size:.75rem">Sign Out (${esc(ownersData.currentOwner.name)})</button>` : ''}
          </div>
          <div class="v6-list">
            ${owners.map((o) => `
              <div class="v6-row-item" style="flex-direction:column;align-items:stretch">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
                  <strong>${esc(o.name)}</strong>
                  <span class="meta">${o.hasPin ? 'PIN set' : 'No PIN yet'} · ${o.faceCount || 0} face · ${o.voiceCount || 0} voice</span>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap">
                  <input type="password" placeholder="PIN / passphrase" class="own-pin-in" data-oid="${esc(o.id)}" style="flex:1;min-width:120px" />
                  <button type="button" class="btn-secondary own-login-btn" data-oid="${esc(o.id)}" style="padding:3px 8px;font-size:.74rem">Sign In</button>
                  <button type="button" class="btn-primary own-setpin-btn" data-oid="${esc(o.id)}" style="padding:3px 8px;font-size:.74rem">Set PIN</button>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap">
                  <label class="btn-secondary" style="font-size:.72rem;padding:2px 7px;cursor:pointer;margin:0">+ Face Photo<input type="file" accept="image/*" class="own-bio-face" data-oid="${esc(o.id)}" hidden /></label>
                  <label class="btn-secondary" style="font-size:.72rem;padding:2px 7px;cursor:pointer;margin:0">+ Voice Sample<input type="file" accept="audio/*" class="own-bio-voice" data-oid="${esc(o.id)}" hidden /></label>
                </div>
              </div>
            `).join('')}
          </div>
        </div>

        <div class="v6-card">
          <h4>Camera Mic Listening &amp; Zones (Later)</h4>
          <label class="check-item"><input type="checkbox" id="v6-audio-in-toggle"${v6.audioInEnabled ? ' checked' : ''} /> Enable experimental camera mic stream (<code>--audio-out</code>) for "Auntie, ..." commands</label>
          <div class="meta">High-risk actions (disarm/stop alarms/lights off) stay blocked from outdoor camera mics for safety.</div>
          <hr style="border:none;border-top:1px solid rgba(148,163,184,.18);margin:4px 0" />
          <strong>Protocol Activation Zones / Sectors (${zones.length})</strong>
          <div style="display:flex;gap:6px">
            <input id="zone-name-in" type="text" placeholder="e.g. Front Perimeter" style="flex:1" />
            <button type="button" class="btn-secondary" id="zone-add-btn">Add Zone</button>
          </div>
          <div class="v6-list" style="max-height:110px">
            ${zones.length ? zones.map((z) => `
              <div class="v6-row-item">
                <span>${esc(z.name)} <span class="meta">(${(z.cameraIds || []).length} cams)</span></span>
                <button type="button" class="icon-btn" data-zone-del="${esc(z.id)}">✕</button>
              </div>
            `).join('') : '<div class="meta">Placeholder ready for when you set up zones/sectors later.</div>'}
          </div>
          <hr style="border:none;border-top:1px solid rgba(148,163,184,.18);margin:4px 0" />
          <strong>Recent Audit Log</strong>
          <div class="v6-audit-list">
            ${audit.length ? audit.map((a) => `<div class="v6-audit-row"><span>${esc((a.timestamp || '').slice(11, 19))}</span> [${esc(a.source || 'ui')}] <strong>${esc(a.actor || '')}</strong>: ${esc(a.action)} ${esc(a.detail || '')}</div>`).join('') : '<div class="meta">No audit entries yet.</div>'}
          </div>
        </div>
      </div>
    `;

    $('#own-lock-toggle', body)?.addEventListener('change', async (e) => {
      try {
        await api('/api/owners/lock', { method: 'PUT', body: { lockEnabled: e.target.checked } });
        toast(e.target.checked ? 'Owner lock enabled' : 'Owner lock disabled');
        refreshOwnersBadge();
      } catch (err) {
        e.target.checked = !e.target.checked;
        toast(err.message, 'error');
      }
    });
    $('#own-logout-btn', body)?.addEventListener('click', async () => {
      await api('/api/owners/logout', { method: 'POST' }).catch(() => {});
      refreshOwnersBadge();
      renderOwnersModal();
    });
    $$('.own-login-btn', body).forEach((btn) => {
      btn.addEventListener('click', async () => {
        const oid = btn.dataset.oid;
        const pin = body.querySelector(`.own-pin-in[data-oid="${oid}"]`)?.value || '';
        try {
          const res = await api('/api/owners/login', { method: 'POST', body: { ownerId: oid, pin } });
          toast(`Signed in as ${res.owner?.name}`);
          refreshOwnersBadge();
          renderOwnersModal();
        } catch (err) { toast(err.message, 'error'); }
      });
    });
    $$('.own-setpin-btn', body).forEach((btn) => {
      btn.addEventListener('click', async () => {
        const oid = btn.dataset.oid;
        const pin = body.querySelector(`.own-pin-in[data-oid="${oid}"]`)?.value || '';
        try {
          await api(`/api/owners/${encodeURIComponent(oid)}`, { method: 'PUT', body: { pin } });
          toast('PIN updated');
          refreshOwnersBadge();
          renderOwnersModal();
        } catch (err) { toast(err.message, 'error'); }
      });
    });
    const uploadBio = (input, kind) => {
      const file = input.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          await api(`/api/owners/${encodeURIComponent(input.dataset.oid)}/${kind}`, {
            method: 'POST',
            body: { dataUrl: reader.result }
          });
          toast(`Saved ${kind} biometric sample`);
          renderOwnersModal();
        } catch (err) { toast(err.message, 'error'); }
      };
      reader.readAsDataURL(file);
    };
    $$('.own-bio-face', body).forEach((inp) => inp.addEventListener('change', () => uploadBio(inp, 'face')));
    $$('.own-bio-voice', body).forEach((inp) => inp.addEventListener('change', () => uploadBio(inp, 'voice')));

    $('#v6-audio-in-toggle', body)?.addEventListener('change', async (e) => {
      try {
        const res = await api('/api/audio-in/0/toggle', { method: 'POST', body: { listening: e.target.checked } });
        toast(res.note || `Camera mic listen ${e.target.checked ? 'enabled' : 'disabled'}`);
      } catch (err) { toast(err.message, 'error'); }
    });
    $('#zone-add-btn', body)?.addEventListener('click', async () => {
      const name = $('#zone-name-in', body)?.value.trim();
      if (!name) return;
      try {
        const nextZones = [...zones, { id: `zn_${Date.now()}`, name, cameraIds: [] }];
        await api('/api/zones', { method: 'PUT', body: { zones: nextZones } });
        renderOwnersModal();
      } catch (err) { toast(err.message, 'error'); }
    });
    $$('[data-zone-del]', body).forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const nextZones = zones.filter((z) => z.id !== btn.dataset.zoneDel);
          await api('/api/zones', { method: 'PUT', body: { zones: nextZones } });
          renderOwnersModal();
        } catch (err) { toast(err.message, 'error'); }
      });
    });
  }

  // ---------- Vehicle Intel (A Local LLM + B Cloud API + C Both/Manual) ----------
  async function inspectVehicleForIdentity(dataUrl) {
    return api('/api/vehicles/inspect', { method: 'POST', body: { dataUrl } });
  }

  async function renderVehiclesModal() {
    const body = $('#v6-vehicles-modal-body');
    if (!body) return;
    const cfg = await api('/api/vehicles/config').catch(() => ({}));
    body.innerHTML = `
      <div class="v6-grid-2">
        <div class="v6-card">
          <h4>Vehicle Recognition Engine (A + B + C)</h4>
          <label class="field"><span>Mode</span>
            <select id="vi-provider">
              <option value="both"${cfg.provider === 'both' ? ' selected' : ''}>C · Both (Local first, Cloud fallback)</option>
              <option value="local"${cfg.provider === 'local' ? ' selected' : ''}>A · Local Vision LLM (Ollama / LM Studio)</option>
              <option value="cloud"${cfg.provider === 'cloud' ? ' selected' : ''}>B · Opt-in Cloud Vision API</option>
              <option value="manual"${cfg.provider === 'manual' ? ' selected' : ''}>Manual tags &amp; OCR keywords only</option>
            </select>
          </label>
          <label class="field"><span>Local Endpoint (Option A)</span><input id="vi-local-url" value="${esc(cfg.localEndpoint || 'http://127.0.0.1:11434')}" /></label>
          <label class="field"><span>Local Model</span><input id="vi-local-model" value="${esc(cfg.localModel || 'qwen2.5-vl')}" /></label>
          <label class="field"><span>Cloud API Key (Option B — saved only in <code>data/vision.key</code>)</span>
            <input id="vi-cloud-key" type="password" placeholder="${cfg.hasCloudKey ? 'Key saved (leave blank to keep)' : 'Optional OpenAI-compatible key'}" />
          </label>
          <label class="check-item"><input type="checkbox" id="vi-cloud-enabled"${cfg.cloudEnabled ? ' checked' : ''} /> Enable Cloud Vision fallback</label>
          <div class="v6-grid-2">
            <label class="field"><span>Speed Advisory (MPH)</span><input id="vi-speed-limit" type="number" min="3" max="80" value="${esc(cfg.speedLimitMph || 15)}" /></label>
            <label class="field"><span>Custom OCR Keywords</span><input id="vi-keywords" value="${esc((cfg.customKeywords || []).join(', '))}" placeholder="COUNTY, PLOW, GAS" /></label>
          </div>
          <button type="button" class="btn-primary" id="vi-save-btn">Save Vehicle Intel Settings</button>
        </div>

        <div class="v6-card">
          <h4>Test OCR Classifier &amp; Factory-vs-Observed Inspector</h4>
          <div style="display:flex;gap:6px">
            <input id="vi-ocr-test-in" type="text" placeholder="Test text, e.g. FEDEX, POLICE, COUNTY SHERIFF" style="flex:1" />
            <button type="button" class="btn-secondary" id="vi-ocr-test-btn">Classify</button>
          </div>
          <div id="vi-ocr-out" class="meta">OCR matches are advisory only (logos can be faked).</div>
          <hr style="border:none;border-top:1px solid rgba(148,163,184,.18);margin:4px 0" />
          <strong>Inspect Vehicle Photo for Make / Model / Year / Non-Stock Traits</strong>
          <div class="meta">Upload a clear vehicle frame to compare observed details against factory baseline (taillight out, donut spare, roof rack, cracked bumper, etc.).</div>
          <input type="file" id="vi-inspect-file" accept="image/*" class="file-input" />
          <div id="vi-inspect-out" class="v6-list" style="max-height:170px"></div>
        </div>
      </div>
    `;

    $('#vi-save-btn', body)?.addEventListener('click', async () => {
      const payload = {
        provider: $('#vi-provider', body).value,
        localEndpoint: $('#vi-local-url', body).value.trim(),
        localModel: $('#vi-local-model', body).value.trim(),
        cloudEnabled: $('#vi-cloud-enabled', body).checked,
        speedLimitMph: Number($('#vi-speed-limit', body).value) || 15,
        customKeywords: $('#vi-keywords', body).value.split(',').map((s) => s.trim()).filter(Boolean)
      };
      const key = $('#vi-cloud-key', body).value.trim();
      if (key) payload.cloudApiKey = key;
      try {
        await api('/api/vehicles/config', { method: 'PUT', body: payload });
        toast('Saved Vehicle Intel settings');
        renderVehiclesModal();
      } catch (err) { toast(err.message, 'error'); }
    });

    $('#vi-ocr-test-btn', body)?.addEventListener('click', async () => {
      const text = $('#vi-ocr-test-in', body).value.trim();
      if (!text) return;
      try {
        const { result } = await api('/api/vehicles/classify-text', { method: 'POST', body: { text } });
        const out = $('#vi-ocr-out', body);
        if (!result?.matchedKeyword) {
          out.innerHTML = 'No special fleet/agency keyword matched.';
        } else {
          out.innerHTML = `<div class="mip-fleet-box"><strong>${esc(result.badge)}</strong> (${esc(result.matchedKeyword)}) · ${esc(result.recommendation)}<div class="meta">${esc(result.warning || '')}</div></div>`;
        }
      } catch (err) { toast(err.message, 'error'); }
    });

    $('#vi-inspect-file', body)?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const out = $('#vi-inspect-out', body);
      out.innerHTML = '<div class="meta">Inspecting image...</div>';
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const res = await inspectVehicleForIdentity(reader.result);
          const v = res.result || {};
          if (!res.ok) {
            out.innerHTML = `<div class="meta" style="color:#fde68a">${esc(res.error || 'No vision engine configured yet — you can still enter manual BOLO traits on any Vehicle Identity.')}</div>`;
            return;
          }
          out.innerHTML = `
            <div class="v6-row-item" style="flex-direction:column;align-items:stretch">
              <strong>${esc([v.yearRange, v.color, v.make, v.model].filter(Boolean).join(' ') || 'Vehicle inspected')}</strong>
              <div class="meta">Engine: ${esc(res.provider || '')} · Factory: ${esc(v.expectedFactory || '—')}</div>
              <div class="mip-traits">${(v.nonStockTraits || []).map((t) => `<span class="v6-badge trait">${esc(t)}</span>`).join('') || '<span class="meta">No non-stock differences noted.</span>'}</div>
              ${v.summary ? `<div class="meta">${esc(v.summary)}</div>` : ''}
            </div>
          `;
        } catch (err) {
          out.innerHTML = `<div class="meta" style="color:#fca5a5">${esc(err.message)}</div>`;
        }
      };
      reader.readAsDataURL(file);
    });
  }

  // ---------- Porch Kiosk Admin Panel inside Butler Modal ----------
  async function enhanceButlerWithKiosk() {
    const docsPane = $('[data-butler-pane="docs"]');
    if (!docsPane || $('#v6-kiosk-admin-card')) return;
    const card = document.createElement('div');
    card.className = 'v6-card';
    card.id = 'v6-kiosk-admin-card';
    card.style.marginTop = '14px';
    card.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
        <h4>Porch Touchscreen Kiosk (Isolated Public View)</h4>
        <a href="/kiosk" target="_blank" rel="noopener" class="btn-secondary" style="text-decoration:none;padding:4px 9px;font-size:.76rem">Open /kiosk ↗</a>
      </div>
      <div class="meta">Off by default. Only documents marked <strong>Show on Kiosk</strong> appear at <code>/kiosk</code> — never cameras, settings, or home/away status.</div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <label class="check-item"><input type="checkbox" id="kiosk-enable-chk" /> Enable Porch Kiosk</label>
        <input id="kiosk-headline-in" type="text" placeholder="Headline" style="flex:1;min-width:180px" />
        <button type="button" class="btn-primary" id="kiosk-save-btn" style="padding:4px 10px;font-size:.78rem">Save Kiosk</button>
      </div>
      <div id="kiosk-doc-toggles" class="v6-list" style="max-height:130px"></div>
      <div id="kiosk-sigs-list" class="v6-list" style="max-height:150px"></div>
    `;
    docsPane.appendChild(card);

    const loadKioskAdmin = async () => {
      try {
        const [kCfg, bData, sigData] = await Promise.all([
          api('/api/kiosk/config'),
          api('/api/butler'),
          api('/api/kiosk/signatures')
        ]);
        $('#kiosk-enable-chk', card).checked = Boolean(kCfg.enabled ?? kCfg.config?.enabled);
        $('#kiosk-headline-in', card).value = kCfg.headline || kCfg.config?.headline || 'Welcome — Property Notice Board';
        const docs = bData.docs || [];
        $('#kiosk-doc-toggles', card).innerHTML = docs.length
          ? docs.map((d) => `
              <label class="v6-row-item" style="cursor:pointer">
                <span><input type="checkbox" data-kdoc-id="${esc(d.id)}"${d.showOnKiosk ? ' checked' : ''} /> Show on Kiosk: <strong>${esc(d.title)}</strong></span>
                <span class="meta">${esc(d.category)}</span>
              </label>
            `).join('')
          : '<div class="meta">Upload a document above to choose whether it shows on /kiosk.</div>';
        $$('[data-kdoc-id]', card).forEach((chk) => {
          chk.addEventListener('change', async () => {
            try {
              await api(`/api/butler/docs/${encodeURIComponent(chk.dataset.kdocId)}`, {
                method: 'PUT',
                body: { showOnKiosk: chk.checked }
              });
              toast(chk.checked ? 'Document shown on /kiosk' : 'Document hidden from /kiosk');
            } catch (err) { toast(err.message, 'error'); }
          });
        });
        const sigs = sigData.signatures || [];
        $('#kiosk-sigs-list', card).innerHTML = sigs.length
          ? sigs.slice(0, 12).map((s) => `
              <div class="v6-row-item">
                <div>
                  <strong>${esc(s.name)}</strong> <span class="v6-badge">${esc(s.kind || 'sign_in')}</span>
                  <div class="meta">${esc(s.at ? new Date(s.at).toLocaleString() : '')} ${s.reason ? `· ${esc(s.reason)}` : ''}</div>
                </div>
                ${s.url ? `<img class="v6-sig-thumb" src="${esc(s.url)}" alt="Signature" />` : ''}
              </div>
            `).join('')
          : '<div class="meta">No kiosk signatures recorded yet.</div>';
      } catch { /* ignore */ }
    };

    $('#kiosk-save-btn', card).addEventListener('click', async () => {
      try {
        await api('/api/kiosk/config', {
          method: 'PUT',
          body: {
            enabled: $('#kiosk-enable-chk', card).checked,
            headline: $('#kiosk-headline-in', card).value.trim()
          }
        });
        toast('Saved Porch Kiosk settings');
        loadKioskAdmin();
      } catch (err) { toast(err.message, 'error'); }
    });

    $('#btn-butler')?.addEventListener('click', () => setTimeout(loadKioskAdmin, 150));
    loadKioskAdmin();
  }

  // ---------- Init ----------
  function init() {
    ensureModal('v6-visits-modal', 'Deliveries & Guests', 'Track expected arrivals, departures, and vehicle notes — also works by voice in the Auntie bar.', '');
    ensureModal('v6-voices-modal', 'Voices & Prerecorded Clips', 'Pick local voices per mode (original warm Midwestern Auntie preset) or record/upload custom audio messages.', '');
    ensureModal('v6-owners-modal', 'Owners (Nephew & Niece), Zones & Audit', 'Two-owner PIN lock, future biometric uploads, camera mic listening, zones placeholder, and audit log.', '');
    ensureModal('v6-vehicles-modal', 'Vehicle Intelligence (A + B + C)', 'OCR fleet/agency advisory classifier, calibrated ground speed, and Factory-vs-Observed trait inspector.', '');

    $('#btn-v6-visits')?.addEventListener('click', () => openModal('v6-visits-modal'));
    $('#btn-v6-voices')?.addEventListener('click', () => openModal('v6-voices-modal'));
    $('#btn-v6-owners')?.addEventListener('click', () => openModal('v6-owners-modal'));
    $('#btn-v6-vehicles')?.addEventListener('click', () => openModal('v6-vehicles-modal'));

    bindAuntieBar();
    bindActivitySearch();
    enhanceButlerWithKiosk();
    refreshOwnersBadge();
    loadBrowserVoices();
    if ('speechSynthesis' in window) {
      window.speechSynthesis.onvoiceschanged = loadBrowserVoices;
    }

    api('/api/voices').then((r) => { v6.voicesCfg = r.voices || {}; }).catch(() => {});

    document.addEventListener('esee:camera-rendered', () => {
      setTimeout(injectCameraQuickButtons, 30);
    });
    setTimeout(injectCameraQuickButtons, 200);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(init, 140));
  } else {
    setTimeout(init, 140);
  }
})();
