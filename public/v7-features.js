/* Auntie's Eyes v7 — Live Captions & Separate Transcripts, Recording w/ External Save Folder, Anti-Burn-In & Living Ambient Map */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const SVG_NS = 'http://www.w3.org/2000/svg';

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function toast(msg, type = 'info') {
    if (window.EseeBridge?.toast) return window.EseeBridge.toast(msg, type);
    console.log(`[v7] ${msg}`);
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

  const v7 = {
    ccListening: false,
    ccRec: null,
    recorders: new Map(), // camId -> { mr, chunks, startedAt, cam, auto }
    recConfig: { saveDir: '', autoRecordOnAlert: false, autoClipSeconds: 30, maxStorageGb: 25 },
    burnIn: {
      pixelShift: true,
      autoDim: true,
      panelWash: true,
      idleSec: 90,
      shiftStep: 0
    },
    idleTimer: null,
    shiftTimer: null,
    ambient: { showTrees: true, showBirds: true, showAircraft: true, aircraftRadiusNm: 12, trees: [] },
    placingTree: false,
    aircraft: [],
    aircraftStatus: 'idle',
    aircraftSource: '',
    birds: [],
    env: null,
    animFrame: null,
    sse: null,
    appVersion: '7.0.0'
  };

  try {
    const savedBurn = JSON.parse(localStorage.getItem('auntie_burnin_cfg') || 'null');
    if (savedBurn && typeof savedBurn === 'object') {
      v7.burnIn = { ...v7.burnIn, ...savedBurn };
    }
  } catch { /* ignore */ }

  function saveBurnInCfg() {
    try { localStorage.setItem('auntie_burnin_cfg', JSON.stringify(v7.burnIn)); } catch { /* ignore */ }
  }

  function ensureModal(id, title, sub) {
    let el = document.getElementById(id);
    if (el) return el;
    el = document.createElement('div');
    el.className = 'modal-backdrop';
    el.id = id;
    el.hidden = true;
    el.innerHTML = `
      <div class="modal-dialog modal-lg" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div><h2>${esc(title)}</h2><p>${esc(sub)}</p></div>
          <button class="icon-btn" type="button" data-v7-close="${id}" aria-label="Close">✕</button>
        </div>
        <div class="modal-body" id="${id}-body"></div>
      </div>
    `;
    document.body.appendChild(el);
    el.addEventListener('click', (e) => {
      if (e.target === el || e.target.closest(`[data-v7-close="${id}"]`)) el.hidden = true;
    });
    return el;
  }

  function activeCamera() {
    const st = window.EseeBridge?.getState?.();
    const cams = st?.cameras || [];
    return cams.find((c) => c.id === st?.selectedCameraId) || cams[0] || null;
  }

  // ---------- 1. Live Captioning Strip & Separate Transcript Archive ----------
  function showLiveCaption(entry) {
    const textEl = $('#v7-cc-text');
    if (!textEl || !entry) return;
    const ch = entry.cameraName || 'General';
    const time = (entry.timestamp || '').slice(11, 19);
    textEl.innerHTML = `<span class="v7-cc-cam">[${esc(ch)}]</span> <strong>${esc(entry.speaker || 'Speaker')}:</strong> "${esc(entry.text)}" <span style="color:#64748b;margin-left:6px">${esc(time)}</span>`;
  }

  function toggleLiveCaptionMic() {
    const btn = $('#btn-v7-cc-mic');
    if (v7.ccListening && v7.ccRec) {
      v7.ccListening = false;
      try { v7.ccRec.stop(); } catch { /* ignore */ }
      if (btn) { btn.classList.remove('active'); btn.textContent = 'CC Mic'; }
      return;
    }
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      toast('Live browser captions require Chrome or Edge (Web Speech API).', 'error');
      return;
    }
    const rec = new SpeechRec();
    rec.lang = 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    v7.ccRec = rec;
    v7.ccListening = true;
    if (btn) { btn.classList.add('active'); btn.textContent = '● CC Live'; }

    rec.onresult = async (ev) => {
      const cam = activeCamera();
      for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
        const res = ev.results[i];
        const txt = String(res?.[0]?.transcript || '').trim();
        if (!txt) continue;
        if (res.isFinal) {
          try {
            const out = await api('/api/transcripts', {
              method: 'POST',
              body: {
                cameraId: cam?.id || null,
                cameraName: cam?.name || 'General',
                speaker: 'Live Mic',
                source: 'pc_mic',
                text: txt
              }
            });
            if (out?.entry) showLiveCaption(out.entry);
          } catch { /* ignore */ }
        } else {
          const textEl = $('#v7-cc-text');
          if (textEl) {
            textEl.innerHTML = `<span class="v7-cc-cam">[${esc(cam?.name || 'General')}]</span> <em>${esc(txt)}…</em>`;
          }
        }
      }
    };
    rec.onerror = (ev) => {
      if (ev.error !== 'no-speech') toast(`Caption mic notice: ${ev.error}`, 'error');
    };
    rec.onend = () => {
      if (v7.ccListening) {
        try { rec.start(); } catch { /* ignore */ }
      } else if (btn) {
        btn.classList.remove('active');
        btn.textContent = 'CC Mic';
      }
    };
    try { rec.start(); } catch (err) { toast(err.message, 'error'); }
  }

  async function renderTranscriptsModal() {
    const body = $('#v7-transcripts-modal-body');
    if (!body) return;
    const q = $('#v7-tr-search', body)?.value || '';
    const date = $('#v7-tr-date', body)?.value || '';
    const data = await api(`/api/transcripts?date=${encodeURIComponent(date)}&q=${encodeURIComponent(q)}`).catch(() => ({ dates: [], captions: [], count: 0 }));
    const dates = data.dates || [];
    const caps = data.captions || [];
    body.innerHTML = `
      <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px">
        <input id="v7-tr-search" type="text" value="${esc(q)}" placeholder="Search captions, camera name, or speaker..." style="flex:1;min-width:200px" />
        <select id="v7-tr-date" style="min-width:130px">
          <option value="">All dates</option>
          ${dates.map((d) => `<option value="${esc(d)}"${d === date ? ' selected' : ''}>${esc(d)}</option>`).join('')}
        </select>
        <button type="button" class="btn-secondary" id="v7-tr-find">Filter</button>
        <a class="btn-primary" href="/api/transcripts/export${date ? `?date=${encodeURIComponent(date)}` : ''}" style="text-decoration:none;padding:6px 10px;font-size:.8rem">Export .txt</a>
        <button type="button" class="btn-ghost" id="v7-tr-clear">Clear</button>
      </div>
      <div class="meta" style="margin-bottom:8px">Saved separately from Butler chat in <code>data/transcripts/YYYY-MM-DD/&lt;Camera&gt;.txt</code> (${data.count || 0} entries)</div>
      <div class="v6-list" style="max-height:360px">
        ${caps.length ? caps.map((c) => `
          <div class="v7-cap-row">
            <div class="v7-cap-meta"><strong>${esc(c.cameraName)}</strong> · ${esc(c.speaker)} (${esc(c.source)}) · ${esc((c.timestamp || '').replace('T', ' ').slice(0, 19))} · <code>${esc(c.file)}</code></div>
            <div>"${esc(c.text)}"</div>
          </div>
        `).join('') : '<div class="meta">No saved audio captions yet. Click <strong>CC Mic</strong> in the caption strip to start transcribing!</div>'}
      </div>
    `;
    $('#v7-tr-find', body)?.addEventListener('click', renderTranscriptsModal);
    $('#v7-tr-date', body)?.addEventListener('change', renderTranscriptsModal);
    $('#v7-tr-search', body)?.addEventListener('keydown', (e) => { if (e.key === 'Enter') renderTranscriptsModal(); });
    $('#v7-tr-clear', body)?.addEventListener('click', async () => {
      if (!confirm('Clear the searchable caption index? (Daily .txt files stay on disk until you delete them.)')) return;
      await api('/api/transcripts', { method: 'DELETE' }).catch(() => {});
      renderTranscriptsModal();
    });
  }

  // ---------- 2. Per-Camera REC Button & External Save Folder ----------
  function captureMediaStreamFromTile(tile) {
    const video = tile.querySelector('video.cam-media');
    if (video && typeof video.captureStream === 'function') {
      return video.captureStream();
    }
    const img = tile.querySelector('img.cam-media');
    if (img) {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth || 800;
      c.height = img.naturalHeight || 450;
      const ctx = c.getContext('2d');
      const timer = setInterval(() => {
        try { ctx.drawImage(img, 0, 0, c.width, c.height); } catch { /* ignore */ }
      }, 200);
      const stream = c.captureStream(5);
      stream._stopCanvasTimer = () => clearInterval(timer);
      return stream;
    }
    return null;
  }

  function toggleRecordCamera(camId, options = {}) {
    if (v7.recorders.has(camId)) {
      const rec = v7.recorders.get(camId);
      try { rec.mr.stop(); } catch { /* ignore */ }
      return;
    }
    const tile = document.querySelector(`#camera-grid .cam-tile[data-cam-id="${CSS.escape(camId)}"]`);
    if (!tile) {
      if (!options.silent) toast('Focus or display this camera to record it.', 'error');
      return;
    }
    const stream = captureMediaStreamFromTile(tile);
    if (!stream) {
      if (!options.silent) toast('Camera feed is not ready to record yet.', 'error');
      return;
    }
    const cams = window.EseeBridge?.getState?.()?.cameras || [];
    const cam = cams.find((c) => c.id === camId) || { id: camId, name: 'Camera', channel: 0 };
    const chunks = [];
    const mr = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported('video/webm;codecs=vp8') ? 'video/webm;codecs=vp8' : 'video/webm' });
    const startedAt = Date.now();
    mr.ondataavailable = (ev) => { if (ev.data?.size) chunks.push(ev.data); };
    mr.onstop = () => {
      if (stream._stopCanvasTimer) stream._stopCanvasTimer();
      v7.recorders.delete(camId);
      injectRecordButtons();
      const durationSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
      const blob = new Blob(chunks, { type: mr.mimeType || 'video/webm' });
      const reader = new FileReader();
      reader.onload = async () => {
        const label = options.label || (options.auto ? 'Alert Auto-Clip' : 'Manual Recording');
        const desc = options.description || (options.auto ? 'Triggered automatically by detection/alert' : `Recorded live from ${cam.name} (${durationSec}s)`);
        try {
          const res = await api('/api/recordings', {
            method: 'POST',
            body: {
              dataUrl: reader.result,
              cameraId: cam.id,
              cameraName: cam.name,
              channel: cam.channel || 0,
              category: options.category || (options.auto ? 'alert' : 'manual'),
              label,
              description: desc,
              durationSec
            }
          });
          toast(`Saved recording: ${res.recording?.filename || 'clip'}`);
        } catch (err) {
          toast(`Recording save error: ${err.message}`, 'error');
        }
      };
      reader.readAsDataURL(blob);
    };
    mr.start(1000);
    v7.recorders.set(camId, { mr, chunks, startedAt, cam, auto: Boolean(options.auto) });
    injectRecordButtons();
    if (!options.silent) toast(`Recording ${cam.name}… click REC again to stop & save`);
    if (options.auto && options.autoStopSec) {
      setTimeout(() => {
        if (v7.recorders.get(camId)?.auto) toggleRecordCamera(camId);
      }, options.autoStopSec * 1000);
    }
  }

  function injectRecordButtons() {
    const tiles = $$('#camera-grid .cam-tile');
    for (const tile of tiles) {
      const camId = tile.getAttribute('data-cam-id');
      const topBar = tile.querySelector('.cam-osd-top');
      if (!camId || !topBar) continue;
      let btn = topBar.querySelector('.cam-v7-rec');
      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cam-v7-rec';
        btn.title = 'Record this camera to your chosen external folder';
        const wrap = topBar.querySelector('.cam-v6-actions');
        if (wrap) wrap.prepend(btn);
        else topBar.appendChild(btn);
      }
      const isRec = v7.recorders.has(camId);
      btn.className = 'cam-v7-rec' + (isRec ? ' recording' : '');
      btn.textContent = isRec ? '■ STOP' : '● REC';
      btn.onclick = (e) => { e.stopPropagation(); toggleRecordCamera(camId); };
    }
  }

  async function renderRecordingsModal() {
    const body = $('#v7-recordings-modal-body');
    if (!body) return;
    const q = $('#v7-rec-search', body)?.value || '';
    const data = await api(`/api/recordings?q=${encodeURIComponent(q)}`).catch(() => ({ config: v7.recConfig, usedMb: 0, recordings: [] }));
    v7.recConfig = data.config || v7.recConfig;
    const recs = data.recordings || [];
    body.innerHTML = `
      <div class="v6-card" style="margin-bottom:12px">
        <h4>Save Folder &amp; Recording Options (Separate from Camera / Hub Storage)</h4>
        <div class="meta">Files are saved in orderly subfolders: <code>&lt;Folder&gt;\\YYYY-MM-DD\\CH1_Name\\YYYY-MM-DD_HH-MM-SS__CH1_Name__Category__Label.webm</code> + matching <code>.json</code> description sidecar.</div>
        <div class="v6-grid-2">
          <label class="field"><span>Custom Save Folder (USB, D:\\, or NAS path)</span>
            <input id="v7-rec-dir" type="text" value="${esc(v7.recConfig.saveDir || '')}" placeholder="e.g. D:\\AuntiesEyes-Recordings" />
          </label>
          <label class="field"><span>Storage Quota Cap (GB — oldest auto-pruned)</span>
            <input id="v7-rec-quota" type="number" min="1" max="2000" value="${esc(v7.recConfig.maxStorageGb || 25)}" />
          </label>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center">
          <label class="check-item"><input type="checkbox" id="v7-rec-auto"${v7.recConfig.autoRecordOnAlert ? ' checked' : ''} /> Auto-record clip on Alert / Full Alarm (recommended over 24/7 for solar cameras)</label>
          <label style="font-size:.78rem">Clip sec: <input id="v7-rec-sec" type="number" min="5" max="300" value="${esc(v7.recConfig.autoClipSeconds || 30)}" style="width:62px" /></label>
          <button type="button" class="btn-primary" id="v7-rec-save-cfg">Save Folder Settings</button>
        </div>
        <div class="meta">Currently using <strong>${data.usedMb || 0} MB</strong> of ${v7.recConfig.maxStorageGb || 25} GB cap.</div>
      </div>

      <div class="v6-card">
        <div style="display:flex;gap:8px;align-items:center;margin-bottom:6px">
          <h4 style="margin:0;flex:1">Saved Recordings (${recs.length})</h4>
          <input id="v7-rec-search" type="text" value="${esc(q)}" placeholder="Search label, camera, or description..." style="min-width:210px" />
          <button type="button" class="btn-secondary" id="v7-rec-filter">Search</button>
        </div>
        <div class="v6-list" style="max-height:300px">
          ${recs.length ? recs.map((r) => `
            <div class="v6-row-item" style="flex-direction:column;align-items:stretch">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
                <div><strong>${esc(r.label)}</strong> <span class="v6-badge">${esc(r.category)}</span> <span class="meta">${esc(r.cameraName)} · ${r.durationSec || 0}s · ${Math.max(1, Math.round((r.sizeBytes || 0) / 1024))} KB</span></div>
                <div style="display:flex;gap:5px">
                  <button type="button" class="btn-secondary" data-rplay="${esc(r.id)}" style="padding:2px 8px;font-size:.72rem">Play</button>
                  <button type="button" class="icon-btn" data-rdel="${esc(r.id)}" title="Delete recording">✕</button>
                </div>
              </div>
              <div class="meta">${esc(r.description || '')} · <code>${esc(r.relPath)}</code></div>
              <div id="v7-rplayer-${esc(r.id)}"></div>
            </div>
          `).join('') : '<div class="meta">No recordings saved yet. Click <strong>● REC</strong> on any camera tile to record!</div>'}
        </div>
      </div>
    `;

    $('#v7-rec-save-cfg', body)?.addEventListener('click', async () => {
      try {
        const res = await api('/api/recordings/config', {
          method: 'PUT',
          body: {
            saveDir: $('#v7-rec-dir', body).value.trim(),
            maxStorageGb: Number($('#v7-rec-quota', body).value) || 25,
            autoRecordOnAlert: $('#v7-rec-auto', body).checked,
            autoClipSeconds: Number($('#v7-rec-sec', body).value) || 30
          }
        });
        v7.recConfig = res.config;
        toast(`Recordings folder saved: ${res.config.saveDir}`);
        renderRecordingsModal();
      } catch (err) { toast(err.message, 'error'); }
    });
    $('#v7-rec-filter', body)?.addEventListener('click', renderRecordingsModal);
    $$('[data-rplay]', body).forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = recs.find((x) => x.id === btn.dataset.rplay);
        const slot = $(`#v7-rplayer-${CSS.escape(btn.dataset.rplay)}`, body);
        if (r && slot) {
          slot.innerHTML = `<video class="v7-rec-video" controls autoplay src="${esc(r.url)}"></video>`;
        }
      });
    });
    $$('[data-rdel]', body).forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Delete this recording and its .json description file from disk?')) return;
        await api(`/api/recordings/${encodeURIComponent(btn.dataset.rdel)}`, { method: 'DELETE' }).catch(() => {});
        renderRecordingsModal();
      });
    });
  }

  // ---------- 3. Anti-Burn-In Protection (Micro Pixel-Shift + Auto-Dim + Subtle Wash) ----------
  function ensurePanelWash() {
    if ($('#v7-panel-wash')) return;
    const div = document.createElement('div');
    div.id = 'v7-panel-wash';
    div.className = 'v7-panel-wash';
    document.body.appendChild(div);
  }

  function applyPixelShiftStep() {
    const targets = ['.topbar', '#auntie-command-bar', '.v7-caption-strip', '.hint-bar', '#map-canvas-wrap'];
    if (!v7.burnIn.pixelShift) {
      targets.forEach((sel) => { const el = $(sel); if (el) el.style.transform = ''; });
      return;
    }
    const pattern = [[0, 0], [2, 1], [3, -1], [1, -2], [-2, -1], [-3, 1], [-1, 2], [0, 1]];
    const [dx, dy] = pattern[v7.burnIn.shiftStep++ % pattern.length];
    targets.forEach((sel) => {
      const el = $(sel);
      if (el) el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    });
  }

  function wakeFromIdleDim() {
    document.body.classList.remove('v7-idle-dim');
    clearTimeout(v7.idleTimer);
    if (!v7.burnIn.autoDim) return;
    v7.idleTimer = setTimeout(() => {
      document.body.classList.add('v7-idle-dim');
    }, Math.max(20, Number(v7.burnIn.idleSec) || 90) * 1000);
  }

  function applyBurnInMode() {
    ensurePanelWash();
    document.body.classList.toggle('v7-wash-on', Boolean(v7.burnIn.panelWash));
    clearInterval(v7.shiftTimer);
    if (v7.burnIn.pixelShift) {
      v7.shiftTimer = setInterval(applyPixelShiftStep, 90 * 1000);
    } else {
      applyPixelShiftStep();
    }
    wakeFromIdleDim();
  }

  function renderBurnInModal() {
    const body = $('#v7-burnin-modal-body');
    if (!body) return;
    body.innerHTML = `
      <div class="v6-card">
        <h4>Screen Burn-In Protection (Classy — No Bouncing DVD Logo!)</h4>
        <label class="check-item"><input type="checkbox" id="bi-shift"${v7.burnIn.pixelShift ? ' checked' : ''} /> Micro Pixel-Shift (drifts static bars &amp; map 1–3 px every 90 sec)</label>
        <label class="check-item"><input type="checkbox" id="bi-dim"${v7.burnIn.autoDim ? ' checked' : ''} /> Gently dim static menus &amp; buttons when idle (wakes instantly on move/alert)</label>
        <label class="check-item"><input type="checkbox" id="bi-wash"${v7.burnIn.panelWash ? ' checked' : ''} /> Subtle slow ambient gradient wash while dimmed</label>
        <label class="field" style="max-width:180px"><span>Idle delay (seconds)</span><input id="bi-idle" type="number" min="20" max="600" value="${esc(v7.burnIn.idleSec || 90)}" /></label>
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button type="button" class="btn-secondary" id="bi-preview">Preview Dim Now</button>
          <button type="button" class="btn-primary" id="bi-save">Save Screen Shield</button>
        </div>
      </div>
    `;
    $('#bi-preview', body)?.addEventListener('click', () => {
      document.body.classList.add('v7-idle-dim');
      toast('Idle dim preview active — move mouse to wake!');
    });
    $('#bi-save', body)?.addEventListener('click', () => {
      v7.burnIn.pixelShift = $('#bi-shift', body).checked;
      v7.burnIn.autoDim = $('#bi-dim', body).checked;
      v7.burnIn.panelWash = $('#bi-wash', body).checked;
      v7.burnIn.idleSec = Math.max(20, Math.min(600, Number($('#bi-idle', body).value) || 90));
      saveBurnInCfg();
      applyBurnInMode();
      toast('Screen burn-in protection updated');
    });
  }

  // ---------- 4. Living Ambient Overhead Map (Trees + Birds + Real ADS-B Aircraft) ----------
  function ensureAmbientLayer() {
    const wrap = $('#map-canvas-wrap');
    if (!wrap) return null;
    let svg = $('#map-ambient-svg');
    if (!svg) {
      svg = document.createElementNS(SVG_NS, 'svg');
      svg.id = 'map-ambient-svg';
      svg.setAttribute('viewBox', '0 0 1000 750');
      svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      svg.setAttribute('class', 'map-ambient-layer');
      wrap.appendChild(svg);
    }
    return svg;
  }

  function injectAmbientBar() {
    const panel = $('#map-panel');
    if (!panel || $('#map-ambient-bar')) return;
    const bar = document.createElement('div');
    bar.id = 'map-ambient-bar';
    bar.className = 'map-ambient-bar';
    bar.innerHTML = `
      <label class="check-item" style="font-size:.7rem"><input type="checkbox" id="amb-trees-chk" checked /> Trees</label>
      <button type="button" class="v7-cc-btn" id="btn-amb-add-tree" title="Click on map to drop a swaying tree canopy">+ Tree</button>
      <button type="button" class="v7-cc-btn" id="btn-amb-clear-trees" title="Remove placed tree canopies">Clear</button>
      <label class="check-item" style="font-size:.7rem"><input type="checkbox" id="amb-birds-chk" checked /> Birds</label>
      <label class="check-item" style="font-size:.7rem"><input type="checkbox" id="amb-air-chk" checked /> Live ADS-B</label>
      <span class="amb-pill" id="amb-air-status">✈ Waiting…</span>
      <span class="amb-pill" id="amb-version-pill" style="margin-left:auto">v${esc(v7.appVersion)}</span>
    `;
    panel.appendChild(bar);

    $('#amb-trees-chk', bar).addEventListener('change', (e) => { v7.ambient.showTrees = e.target.checked; saveAmbient(); });
    $('#amb-birds-chk', bar).addEventListener('change', (e) => { v7.ambient.showBirds = e.target.checked; saveAmbient(); });
    $('#amb-air-chk', bar).addEventListener('change', (e) => { v7.ambient.showAircraft = e.target.checked; saveAmbient(); refreshAircraft(); });
    $('#btn-amb-add-tree', bar).addEventListener('click', (e) => {
      v7.placingTree = !v7.placingTree;
      e.target.classList.toggle('active', v7.placingTree);
      toast(v7.placingTree ? 'Click anywhere on the Property Map to place a swaying tree!' : 'Tree placement stopped');
    });
    $('#btn-amb-clear-trees', bar).addEventListener('click', () => {
      v7.ambient.trees = [];
      saveAmbient();
      toast('Cleared map tree markers');
    });

    $('#map-svg')?.addEventListener('click', (e) => {
      if (!v7.placingTree) return;
      const svg = $('#map-svg');
      const rect = svg.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = Math.max(0.03, Math.min(0.97, (e.clientX - rect.left) / rect.width));
      const y = Math.max(0.03, Math.min(0.97, (e.clientY - rect.top) / rect.height));
      v7.ambient.trees = v7.ambient.trees || [];
      v7.ambient.trees.push({ x: Number(x.toFixed(3)), y: Number(y.toFixed(3)), r: 22 });
      saveAmbient();
    });
  }

  async function saveAmbient() {
    await api('/api/map/ambient', { method: 'PUT', body: v7.ambient }).catch(() => {});
  }

  async function refreshAircraft() {
    const pill = $('#amb-air-status');
    if (!v7.ambient.showAircraft) {
      v7.aircraft = [];
      if (pill) { pill.textContent = '✈ Off'; pill.className = 'amb-pill'; }
      return;
    }
    try {
      const data = await api('/api/map/aircraft');
      v7.aircraftStatus = data.status || 'ok';
      v7.aircraftSource = data.source || '';
      v7.aircraft = Array.isArray(data.aircraft) ? data.aircraft : [];
      if (pill) {
        if (data.status === 'no_location') { pill.textContent = '✈ Set Lat/Lon'; pill.className = 'amb-pill'; }
        else if (data.status === 'offline') { pill.textContent = '✈ ADS-B offline'; pill.className = 'amb-pill warn'; }
        else { pill.textContent = `✈ ${v7.aircraft.length} live (${data.source})`; pill.className = 'amb-pill ok'; }
      }
    } catch {
      if (pill) { pill.textContent = '✈ ADS-B offline'; pill.className = 'amb-pill warn'; }
    }
  }

  function maybeSpawnBirds(tSec) {
    if (!v7.ambient.showBirds) { v7.birds = []; return; }
    const s = v7.env?.solar;
    const w = v7.env?.weather;
    // Only during day/golden/dusk & not in heavy rain/snow/storm
    if (s?.phase === 'night') return;
    if (w?.kind && ['rain', 'snow', 'storm'].includes(w.kind)) return;
    const month = new Date().getMonth(); // 0=Jan..11=Dec
    const isMigration = (month >= 2 && month <= 4) || (month >= 8 && month <= 10);
    const maxFlocks = isMigration ? 2 : 1;
    if (v7.birds.length < maxFlocks && Math.random() < (isMigration ? 0.008 : 0.003)) {
      const fromLeft = Math.random() > 0.5;
      v7.birds.push({
        x: fromLeft ? -40 : 1040,
        y: 80 + Math.random() * 520,
        vx: (fromLeft ? 1 : -1) * (18 + Math.random() * 14),
        vy: -3 + Math.random() * 6,
        count: 3 + Math.floor(Math.random() * 4),
        phase: tSec
      });
    }
  }

  function renderAmbientFrame(nowMs) {
    const svg = ensureAmbientLayer();
    if (svg) {
      const t = nowMs / 1000;
      const windMph = Number(v7.env?.weather?.windMph || 3);
      const windRad = (((Number(v7.env?.weather?.windDirDeg || 240) + 180) % 360) - 90) * (Math.PI / 180);
      const swayAmp = Math.min(8, Math.max(0.8, windMph * 0.28));

      let html = '';

      // 1. Swaying user-placed treetops driven by real wind speed/direction
      if (v7.ambient.showTrees && Array.isArray(v7.ambient.trees)) {
        v7.ambient.trees.forEach((tr, i) => {
          const cx = tr.x * 1000;
          const cy = tr.y * 750;
          const r = tr.r || 22;
          const gust = Math.sin(t * (0.7 + Math.min(2, windMph * 0.07)) + i * 1.9);
          const dx = Math.cos(windRad) * swayAmp * gust;
          const dy = Math.sin(windRad) * swayAmp * gust;
          html += `
            <g transform="translate(${(cx + dx).toFixed(1)}, ${(cy + dy).toFixed(1)})" opacity="0.52">
              <circle cx="0" cy="0" r="${r}" fill="rgba(22,101,52,0.55)" stroke="rgba(74,222,128,0.45)" stroke-width="1.2"/>
              <circle cx="${(-r * 0.28).toFixed(1)}" cy="${(-r * 0.2).toFixed(1)}" r="${(r * 0.55).toFixed(1)}" fill="rgba(34,197,94,0.38)"/>
              <circle cx="${(r * 0.25).toFixed(1)}" cy="${(r * 0.18).toFixed(1)}" r="${(r * 0.48).toFixed(1)}" fill="rgba(21,128,61,0.45)"/>
            </g>`;
        });
      }

      // 2. Seasonal & time-aware drifting bird flocks
      maybeSpawnBirds(t);
      v7.birds = v7.birds.filter((f) => f.x > -80 && f.x < 1080 && f.y > -60 && f.y < 810);
      for (const f of v7.birds) {
        f.x += f.vx * 0.06;
        f.y += f.vy * 0.06;
        const dir = f.vx >= 0 ? 1 : -1;
        for (let b = 0; b < f.count; b += 1) {
          const row = Math.ceil(b / 2);
          const side = b % 2 === 0 ? 1 : -1;
          const bx = f.x - dir * row * 12;
          const by = f.y + (b === 0 ? 0 : side * row * 7);
          const flap = Math.sin(t * 7 + b) * 2.2;
          html += `<path d="M ${(bx - 5).toFixed(1)} ${(by + flap).toFixed(1)} Q ${bx.toFixed(1)} ${(by - 3).toFixed(1)} ${(bx + 5).toFixed(1)} ${(by + flap).toFixed(1)}" fill="none" stroke="rgba(226,232,240,0.65)" stroke-width="1.3" stroke-linecap="round"/>`;
        }
      }

      // 3. Real-time ADS-B nearby aircraft (never fake!)
      if (v7.ambient.showAircraft && v7.aircraft.length) {
        for (const ac of v7.aircraft) {
          const ax = ac.x * 1000;
          const ay = ac.y * 750;
          const label = `${ac.callsign}${ac.altFt ? ` ${Math.round(ac.altFt / 100) * 100}ft` : ''}`;
          html += `
            <g transform="translate(${ax.toFixed(1)}, ${ay.toFixed(1)})">
              <g transform="rotate(${Number(ac.headingDeg || 0)})">
                <path d="M0,-9 L2.5,-2 L9,2 L9,4 L2.5,2.5 L2,7 L4.5,9 L4.5,10 L0,8.8 L-4.5,10 L-4.5,9 L-2,7 L-2.5,2.5 L-9,4 L-9,2 L-2.5,-2 Z" fill="#7dd3fc" stroke="#0f172a" stroke-width="0.9"/>
              </g>
              <rect x="${-(label.length * 3 + 5)}" y="11" width="${label.length * 6 + 10}" height="13" rx="4" fill="rgba(10,16,24,0.86)" stroke="rgba(56,189,248,0.45)" stroke-width="0.8"/>
              <text x="0" y="20.5" text-anchor="middle" fill="#e0f2fe" font-size="8.6" font-weight="700" font-family="JetBrains Mono, monospace">${esc(label)}</text>
            </g>`;
        }
      }

      svg.innerHTML = html;
    }
    v7.animFrame = requestAnimationFrame(renderAmbientFrame);
  }

  // ---------- 5. SSE Hook (Live Captions + Butler Speak + Auto-Record on Alert) ----------
  function connectSse() {
    if (v7.sse) return;
    try {
      const es = new EventSource('/api/stream/events');
      es.addEventListener('caption', (ev) => {
        try {
          const { entry } = JSON.parse(ev.data);
          showLiveCaption(entry);
        } catch { /* ignore */ }
      });
      es.addEventListener('butler_speak', async (ev) => {
        try {
          const d = JSON.parse(ev.data);
          if (!d?.text) return;
          const cam = (window.EseeBridge?.getState?.()?.cameras || []).find((c) => c.id === d.cameraId);
          const out = await api('/api/transcripts', {
            method: 'POST',
            body: {
              cameraId: d.cameraId || null,
              cameraName: cam?.name || 'Butler Cam',
              speaker: "Auntie (Butler)",
              source: 'butler',
              text: d.text
            }
          }).catch(() => null);
          if (out?.entry) showLiveCaption(out.entry);
        } catch { /* ignore */ }
      });
      es.addEventListener('detection', (ev) => {
        try {
          if (!v7.recConfig.autoRecordOnAlert) return;
          const { event, evaluation } = JSON.parse(ev.data);
          if (evaluation?.action === 'full_alarm' || evaluation?.action === 'notify') {
            if (event?.cameraId && !v7.recorders.has(event.cameraId)) {
              toggleRecordCamera(event.cameraId, {
                auto: true,
                silent: true,
                category: evaluation.action,
                label: event.label || 'Detection Alert',
                description: event.message || '',
                autoStopSec: v7.recConfig.autoClipSeconds || 30
              });
            }
          }
        } catch { /* ignore */ }
      });
      v7.sse = es;
    } catch { /* ignore */ }
  }

  // ---------- Init ----------
  async function init() {
    ensureModal('v7-transcripts-modal', 'Camera Audio Transcripts', 'Separate daily per-camera logs saved locally in data/transcripts/.');
    ensureModal('v7-recordings-modal', 'Recordings & Save Folder', 'Save clips separately from camera/Hub storage with orderly names and JSON descriptions.');
    ensureModal('v7-burnin-modal', 'Screen Burn-In Shield', 'Protect OLED/LCD displays without cheesy bouncing logos.');

    $('#btn-v7-cc-mic')?.addEventListener('click', toggleLiveCaptionMic);
    $('#btn-v7-transcripts')?.addEventListener('click', () => { $('#v7-transcripts-modal').hidden = false; renderTranscriptsModal(); });
    $('#btn-v7-recordings')?.addEventListener('click', () => { $('#v7-recordings-modal').hidden = false; renderRecordingsModal(); });
    $('#btn-v7-burnin')?.addEventListener('click', () => { $('#v7-burnin-modal').hidden = false; renderBurnInModal(); });

    injectAmbientBar();
    connectSse();
    applyBurnInMode();

    ['mousemove', 'mousedown', 'keydown', 'touchstart'].forEach((evt) => {
      window.addEventListener(evt, wakeFromIdleDim, { passive: true });
    });

    document.addEventListener('esee:camera-rendered', () => setTimeout(injectRecordButtons, 50));
    setTimeout(injectRecordButtons, 260);

    try {
      const [ver, recCfg, amb, env] = await Promise.all([
        api('/api/version').catch(() => ({ version: '7.0.0' })),
        api('/api/recordings/config').catch(() => ({ config: v7.recConfig })),
        api('/api/map/ambient').catch(() => ({ ambient: v7.ambient })),
        api('/api/map/environment').catch(() => null)
      ]);
      v7.appVersion = ver.version || '7.0.0';
      if ($('#amb-version-pill')) $('#amb-version-pill').textContent = `v${v7.appVersion}`;
      if (recCfg?.config) v7.recConfig = recCfg.config;
      if (amb?.ambient) {
        v7.ambient = amb.ambient;
        if ($('#amb-trees-chk')) $('#amb-trees-chk').checked = v7.ambient.showTrees !== false;
        if ($('#amb-birds-chk')) $('#amb-birds-chk').checked = v7.ambient.showBirds !== false;
        if ($('#amb-air-chk')) $('#amb-air-chk').checked = v7.ambient.showAircraft !== false;
      }
      v7.env = env;
    } catch { /* ignore */ }

    refreshAircraft();
    setInterval(refreshAircraft, 30 * 1000);
    setInterval(() => api('/api/map/environment').then((e) => { v7.env = e; }).catch(() => {}), 5 * 60 * 1000);
    if (!v7.animFrame) v7.animFrame = requestAnimationFrame(renderAmbientFrame);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(init, 200));
  } else {
    setTimeout(init, 200);
  }
})();
