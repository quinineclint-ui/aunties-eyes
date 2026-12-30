/* Auntie's Eyes v7.4 — Audio I/O (Camera Mic Listen + Speaker Output Picker) & Customizable Visual Soundboard */
(() => {
  'use strict';

  const SINK_KEY = 'ae_audio_output_sink_v1';
  const MIC_KEY = 'ae_audio_input_mic_v1';
  const $ = (sel, root = document) => root.querySelector(sel);

  const sb = {
    pads: [],
    defaultTarget: 'pc',
    listening: false,
    listenCamId: '',
    listenVol: 0.9,
    sinkId: localStorage.getItem(SINK_KEY) || '',
    micId: localStorage.getItem(MIC_KEY) || '',
    audioCtx: null,
    activeAudioEls: new Set(),
    micAudioEl: null,
    micStatusTimer: null,
    recorder: null,
    recChunks: []
  };

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function toast(msg, type = 'info') {
    if (window.EseeBridge?.toast) return window.EseeBridge.toast(msg, type);
    console.log(`[soundboard] ${msg}`);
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

  function getAudioCtx() {
    if (!sb.audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) sb.audioCtx = new AC();
    }
    if (sb.audioCtx && sb.audioCtx.state === 'suspended') sb.audioCtx.resume().catch(() => {});
    return sb.audioCtx;
  }

  async function applySink(el) {
    if (el && sb.sinkId && typeof el.setSinkId === 'function') {
      try { await el.setSinkId(sb.sinkId); } catch { /* ignore unsupported/unplugged device */ }
    }
  }

  function playSynthPad(key, volPct = 85) {
    const ctx = getAudioCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const vol = Math.max(0.05, Math.min(1, Number(volPct || 85) / 100)) * 0.42;
    const master = ctx.createGain();
    master.gain.setValueAtTime(vol, now);
    master.connect(ctx.destination);

    const tone = (freq, start, dur, type = 'sine', endFreq = null) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, now + start);
      if (endFreq) o.frequency.exponentialRampToValueAtTime(endFreq, now + start + dur);
      g.gain.setValueAtTime(0.001, now + start);
      g.gain.linearRampToValueAtTime(0.85, now + start + 0.03);
      g.gain.exponentialRampToValueAtTime(0.001, now + start + dur);
      o.connect(g); g.connect(master);
      o.start(now + start); o.stop(now + start + dur + 0.04);
    };

    if (key === 'chime_hello') {
      tone(523.25, 0, 0.28, 'triangle'); tone(659.25, 0.16, 0.34, 'triangle'); tone(783.99, 0.32, 0.45, 'triangle');
    } else if (key === 'chime_soft') {
      tone(440, 0, 0.26, 'sine'); tone(554.37, 0.18, 0.35, 'sine');
    } else if (key === 'chime_clear') {
      tone(659.25, 0, 0.2, 'sine'); tone(880, 0.15, 0.42, 'sine');
    } else if (key === 'guard_dog') {
      [0, 0.35, 0.72].forEach((t) => tone(190, t, 0.22, 'sawtooth', 98));
    } else if (key === 'lion_roar') {
      tone(118, 0, 1.8, 'sawtooth', 50);
    } else if (key === 'ghost_wail') {
      tone(420, 0, 1.6, 'sine', 740); tone(740, 1.5, 1.4, 'sine', 330);
    } else if (key === 'air_horn') {
      [350, 440, 523].forEach((f) => tone(f, 0, 1.15, 'sawtooth'));
    } else {
      for (let i = 0; i < 3; i += 1) {
        tone(620, i * 0.46, 0.22, 'sawtooth', 1150);
        tone(1150, i * 0.46 + 0.22, 0.22, 'sawtooth', 620);
      }
    }
  }

  function stopAllSounds() {
    for (const a of sb.activeAudioEls) {
      try { a.pause(); a.currentTime = 0; } catch {}
    }
    sb.activeAudioEls.clear();
  }

  async function triggerPad(pad, btnEl) {
    if (btnEl) {
      btnEl.classList.add('playing');
      setTimeout(() => btnEl.classList.remove('playing'), 420);
    }
    const route = pad.target || sb.defaultTarget || 'pc';
    const wantPc = route === 'pc' || route === 'both';
    const wantCam = route === 'camera' || route === 'both';

    if (wantPc) {
      if (pad.hasAudio && pad.audioUrl) {
        const a = new Audio(pad.audioUrl);
        a.volume = Math.max(0.05, Math.min(1, Number(pad.volume || 85) / 100));
        await applySink(a);
        sb.activeAudioEls.add(a);
        a.onended = () => sb.activeAudioEls.delete(a);
        a.play().catch(() => playSynthPad(pad.synthKey, pad.volume));
      } else {
        playSynthPad(pad.synthKey, pad.volume);
      }
    }

    if (wantCam) {
      const st = window.EseeBridge?.getState?.();
      const camId = sb.listenCamId || st?.selectedCameraId || st?.cameras?.[0]?.id;
      if (!pad.hasAudio) {
        if (!wantPc) toast('Upload or record a real clip on this button to beam it to the camera speaker.');
        return;
      }
      try {
        const r = await api(`/api/soundboard/${encodeURIComponent(pad.id)}/play-camera`, {
          method: 'POST',
          body: { cameraId: camId }
        });
        toast(r.simulated ? `Camera speaker simulated (${pad.label})` : `Beamed "${pad.label}" to camera speaker!`);
      } catch (err) {
        toast(err.message, 'error');
      }
    }
  }

  // ---------- Live Camera Mic Listening + Speaker Selection ----------
  function stopMicListen() {
    sb.listening = false;
    clearInterval(sb.micStatusTimer);
    sb.micStatusTimer = null;
    if (sb.micAudioEl) {
      try { sb.micAudioEl.pause(); sb.micAudioEl.removeAttribute('src'); sb.micAudioEl.load(); } catch {}
    }
    updateMicUi(false);
  }

  async function toggleMicListen() {
    if (sb.listening) return stopMicListen();
    const st = window.EseeBridge?.getState?.();
    const cam = (st?.cameras || []).find((c) => c.id === sb.listenCamId) || (st?.cameras || []).find((c) => c.id === st?.selectedCameraId) || st?.cameras?.[0];
    if (!cam) return toast('No camera selected', 'error');
    const ch = Number(cam.channel) || 0;
    if (!sb.micAudioEl) {
      sb.micAudioEl = new Audio();
      sb.micAudioEl.autoplay = true;
    }
    sb.micAudioEl.volume = sb.listenVol;
    await applySink(sb.micAudioEl);
    sb.micAudioEl.src = `/api/audio-in/${ch}/stream?t=${Date.now()}`;
    sb.listening = true;
    sb.micAudioEl.play().catch((err) => {
      toast(`Could not start mic playback: ${err.message}`, 'error');
    });
    updateMicUi(false);
    sb.micStatusTimer = setInterval(async () => {
      if (!sb.listening) return;
      const status = await api(`/api/audio-in/${ch}/status`).catch(() => null);
      updateMicUi(Boolean(status?.receivingAudio), status);
    }, 2000);
  }

  function updateMicUi(receiving, status = null) {
    const btn = $('#sb-listen-btn');
    const dot = $('#sb-mic-dot');
    const lbl = $('#sb-mic-status');
    if (btn) {
      btn.classList.toggle('active', sb.listening);
      btn.textContent = sb.listening ? '🔇 Stop Listening' : '🔊 Listen to Camera Mic';
    }
    if (dot) dot.classList.toggle('live', sb.listening && receiving);
    if (lbl) {
      if (!sb.listening) lbl.textContent = 'Mic off';
      else if (receiving) lbl.textContent = 'Live audio receiving';
      else if (status && !status.sessionActive) lbl.textContent = 'Open camera live first';
      else lbl.textContent = 'Waiting for AAC audio from JA-D300…';
    }
  }

  async function populateDeviceSelects() {
    const outSel = $('#sb-out-sel');
    const inSel = $('#sb-in-sel');
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const outs = devices.filter((d) => d.kind === 'audiooutput');
      const ins = devices.filter((d) => d.kind === 'audioinput');
      if (outSel) {
        outSel.innerHTML = `<option value="">System Default Speaker</option>` +
          outs.map((d, i) => `<option value="${esc(d.deviceId)}"${d.deviceId === sb.sinkId ? ' selected' : ''}>${esc(d.label || `Speaker ${i + 1}`)}</option>`).join('');
      }
      if (inSel) {
        inSel.innerHTML = `<option value="">System Default Mic</option>` +
          ins.map((d, i) => `<option value="${esc(d.deviceId)}"${d.deviceId === sb.micId ? ' selected' : ''}>${esc(d.label || `Mic ${i + 1}`)}</option>`).join('');
      }
    } catch { /* ignore */ }
  }

  // ---------- Pad Editor Modal (Image + Sound + Mic Record!) ----------
  function ensureEditorModal() {
    let el = document.getElementById('sb-editor-modal');
    if (el) return el;
    el = document.createElement('div');
    el.className = 'modal-backdrop';
    el.id = 'sb-editor-modal';
    el.hidden = true;
    el.innerHTML = `
      <div class="modal-dialog" role="dialog" aria-modal="true" style="max-width:520px">
        <div class="modal-head">
          <div><h2 id="sb-ed-title">Customize Soundboard Button</h2><p>Attach a related image + upload or record any custom sound.</p></div>
          <button class="icon-btn" type="button" id="sb-ed-close" aria-label="Close">✕</button>
        </div>
        <div class="modal-body" id="sb-ed-body"></div>
      </div>
    `;
    document.body.appendChild(el);
    el.addEventListener('click', (e) => {
      if (e.target === el || e.target.closest('#sb-ed-close')) el.hidden = true;
    });
    return el;
  }

  function openPadEditor(pad = null) {
    const isNew = !pad;
    const modal = ensureEditorModal();
    const body = $('#sb-ed-body');
    $('#sb-ed-title').textContent = isNew ? 'Add Soundboard Button' : `Edit "${pad.label}"`;

    let pendingImg = null;
    let pendingAudio = null;
    let clearImage = false;
    let clearAudio = false;

    body.innerHTML = `
      <div style="display:flex;gap:10px;align-items:center;margin-bottom:10px">
        <img id="sb-ed-imgprev" class="sb-editor-preview" src="${pad?.imageUrl || ''}" style="${pad?.imageUrl ? '' : 'display:none'}" alt="" />
        <div style="flex:1;display:flex;flex-direction:column;gap:6px">
          <div style="display:flex;gap:6px">
            <input id="sb-ed-label" type="text" placeholder="Button label" value="${esc(pad?.label || '')}" style="flex:1" />
            <input id="sb-ed-icon" type="text" value="${esc(pad?.icon || '🔊')}" style="width:46px;text-align:center" title="Emoji icon fallback" />
            <input id="sb-ed-color" type="color" value="${esc(pad?.color || '#38bdf8')}" style="width:38px;height:32px;padding:1px" title="Border color" />
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <label class="btn-secondary" style="cursor:pointer;margin:0;padding:3px 9px;font-size:.73rem">🖼 Upload Image<input id="sb-ed-img-in" type="file" accept="image/*" hidden /></label>
            ${pad?.hasImage ? `<button type="button" class="btn-ghost" id="sb-ed-clr-img" style="padding:3px 7px;font-size:.72rem">Clear Image</button>` : ''}
          </div>
        </div>
      </div>

      <div class="v6-grid-2" style="margin-bottom:10px">
        <label class="field"><span>Output Target</span>
          <select id="sb-ed-target">
            <option value="pc"${(pad?.target || sb.defaultTarget) === 'pc' ? ' selected' : ''}>PC Speaker Only</option>
            <option value="camera"${(pad?.target || sb.defaultTarget) === 'camera' ? ' selected' : ''}>Camera Speaker Only</option>
            <option value="both"${(pad?.target || sb.defaultTarget) === 'both' ? ' selected' : ''}>Both (PC + Camera)</option>
          </select>
        </label>
        <label class="field"><span>Volume (%)</span><input id="sb-ed-vol" type="number" min="0" max="100" value="${esc(pad?.volume ?? 85)}" /></label>
      </div>

      <div class="sb-io-card" style="margin-bottom:10px">
        <strong>Sound Clip ${pad?.hasAudio ? '<span style="color:#86efac">(Custom uploaded)</span>' : '<span class="meta">(Using built-in synth)</span>'}</strong>
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
          <label class="btn-secondary" style="cursor:pointer;margin:0;padding:4px 9px;font-size:.74rem">🎵 Upload Sound<input id="sb-ed-aud-in" type="file" accept="audio/*" hidden /></label>
          <button type="button" class="btn-secondary" id="sb-ed-rec-btn" style="padding:4px 9px;font-size:.74rem">● Record Mic</button>
          ${pad?.hasAudio ? `<button type="button" class="btn-ghost" id="sb-ed-clr-aud" style="padding:4px 7px;font-size:.72rem">Reset to Synth</button>` : ''}
          <span id="sb-ed-aud-lbl" class="meta"></span>
        </div>
      </div>

      <div style="display:flex;justify-content:space-between;gap:8px">
        ${isNew ? '<span></span>' : '<button type="button" class="btn-ghost" id="sb-ed-del" style="color:#fca5a5">Delete Button</button>'}
        <div style="display:flex;gap:8px">
          <button type="button" class="btn-ghost" id="sb-ed-cancel">Cancel</button>
          <button type="button" class="btn-primary" id="sb-ed-save">${isNew ? 'Create Button' : 'Save Changes'}</button>
        </div>
      </div>
    `;
    modal.hidden = false;

    $('#sb-ed-img-in', body).onchange = (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => {
        pendingImg = r.result;
        clearImage = false;
        const prev = $('#sb-ed-imgprev', body);
        prev.src = r.result;
        prev.style.display = 'block';
      };
      r.readAsDataURL(f);
    };
    $('#sb-ed-aud-in', body).onchange = (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => {
        pendingAudio = r.result;
        clearAudio = false;
        $('#sb-ed-aud-lbl', body).textContent = `Ready: ${f.name}`;
      };
      r.readAsDataURL(f);
    };
    $('#sb-ed-clr-img', body)?.addEventListener('click', () => {
      clearImage = true; pendingImg = null;
      $('#sb-ed-imgprev', body).style.display = 'none';
    });
    $('#sb-ed-clr-aud', body)?.addEventListener('click', () => {
      clearAudio = true; pendingAudio = null;
      $('#sb-ed-aud-lbl', body).textContent = 'Will revert to built-in synth';
    });
    $('#sb-ed-cancel', body).onclick = () => { modal.hidden = true; };

    // Record custom clip directly from chosen PC Mic
    const recBtn = $('#sb-ed-rec-btn', body);
    recBtn.onclick = async () => {
      if (sb.recorder && sb.recorder.state === 'recording') {
        sb.recorder.stop();
        recBtn.textContent = '● Record Mic';
        return;
      }
      try {
        const audioConstraint = sb.micId ? { deviceId: { exact: sb.micId } } : true;
        const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint });
        sb.recChunks = [];
        const mr = new MediaRecorder(stream);
        mr.ondataavailable = (ev) => { if (ev.data.size > 0) sb.recChunks.push(ev.data); };
        mr.onstop = () => {
          stream.getTracks().forEach((t) => t.stop());
          const blob = new Blob(sb.recChunks, { type: mr.mimeType || 'audio/webm' });
          const r = new FileReader();
          r.onload = () => {
            pendingAudio = r.result;
            clearAudio = false;
            $('#sb-ed-aud-lbl', body).textContent = 'Recorded mic clip ready!';
          };
          r.readAsDataURL(blob);
        };
        sb.recorder = mr;
        mr.start();
        recBtn.textContent = '■ Stop Recording';
      } catch (err) {
        toast(`Mic access failed: ${err.message}`, 'error');
      }
    };

    $('#sb-ed-del', body)?.addEventListener('click', async () => {
      if (!confirm(`Delete "${pad.label}"?`)) return;
      await api(`/api/soundboard/pads/${encodeURIComponent(pad.id)}`, { method: 'DELETE' }).catch(() => {});
      modal.hidden = true;
      await refreshSoundboard();
    });

    $('#sb-ed-save', body).onclick = async () => {
      const payload = {
        label: $('#sb-ed-label', body).value.trim() || 'Sound',
        icon: $('#sb-ed-icon', body).value.trim() || '🔊',
        color: $('#sb-ed-color', body).value,
        target: $('#sb-ed-target', body).value,
        volume: Number($('#sb-ed-vol', body).value) || 85,
        clearImage,
        clearAudio
      };
      if (pendingImg) payload.imageDataUrl = pendingImg;
      if (pendingAudio) payload.audioDataUrl = pendingAudio;
      try {
        if (isNew) await api('/api/soundboard/pads', { method: 'POST', body: payload });
        else await api(`/api/soundboard/pads/${encodeURIComponent(pad.id)}`, { method: 'PUT', body: payload });
        toast(isNew ? 'Added soundboard button!' : 'Updated soundboard button!');
        modal.hidden = true;
        await refreshSoundboard();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }

  // ---------- Main Movable Soundboard & Audio I/O Panel ----------
  function ensurePanel() {
    let el = document.getElementById('soundboard-panel');
    if (el) return el;
    el = document.createElement('aside');
    el.className = 'sb-panel';
    el.id = 'soundboard-panel';
    el.hidden = true;
    el.setAttribute('aria-label', 'Audio I/O and Visual Soundboard');
    el.innerHTML = `
      <div class="tb-head">
        <div>
          <h3 class="tb-title">Soundboard &amp; Audio I/O</h3>
          <div class="tb-status"><span class="sb-mic-dot" id="sb-mic-dot"></span> <span id="sb-mic-status">Mic off</span></div>
        </div>
        <button type="button" class="mip-close" id="sb-close-btn" aria-label="Close Soundboard">✕</button>
      </div>

      <div class="sb-io-card">
        <div class="sb-io-row">
          <span style="font-weight:700;min-width:52px">Camera:</span>
          <select id="sb-cam-sel"></select>
          <button type="button" class="sb-listen-btn" id="sb-listen-btn">🔊 Listen to Camera Mic</button>
        </div>
        <div class="sb-io-row">
          <span style="font-weight:700;min-width:52px">Output:</span>
          <select id="sb-out-sel" title="Select PC speakers or headphones"><option value="">System Default Speaker</option></select>
          <input type="range" id="sb-listen-vol" min="0" max="100" value="90" style="width:68px" title="Camera mic monitor volume" />
        </div>
        <div class="sb-io-row">
          <span style="font-weight:700;min-width:52px">PC Mic:</span>
          <select id="sb-in-sel" title="Select microphone for recording custom clips"><option value="">System Default Mic</option></select>
          <button type="button" class="btn-ghost" id="sb-refresh-dev" style="padding:2px 6px;font-size:.68rem" title="Refresh audio devices (requests mic permission for names)">↻</button>
        </div>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
        <strong style="font-size:.76rem;color:#cbd5e1">Soundboard Pads</strong>
        <div style="display:flex;gap:5px">
          <button type="button" class="btn-ghost" id="sb-stop-all" style="padding:2px 8px;font-size:.7rem">■ Stop</button>
          <button type="button" class="btn-primary" id="sb-add-pad" style="padding:2px 9px;font-size:.72rem">+ Add Button</button>
        </div>
      </div>

      <div class="sb-pad-grid" id="sb-pad-grid"></div>
    `;
    document.body.appendChild(el);

    $('#sb-close-btn', el).onclick = () => { el.hidden = true; };
    $('#sb-listen-btn', el).onclick = () => toggleMicListen();
    $('#sb-stop-all', el).onclick = () => stopAllSounds();
    $('#sb-add-pad', el).onclick = () => openPadEditor(null);
    $('#sb-cam-sel', el).onchange = (e) => {
      sb.listenCamId = e.target.value;
      if (sb.listening) { stopMicListen(); toggleMicListen(); }
    };
    $('#sb-out-sel', el).onchange = async (e) => {
      sb.sinkId = e.target.value;
      localStorage.setItem(SINK_KEY, sb.sinkId);
      if (sb.micAudioEl) await applySink(sb.micAudioEl);
      toast('Audio output device updated!');
    };
    $('#sb-in-sel', el).onchange = (e) => {
      sb.micId = e.target.value;
      localStorage.setItem(MIC_KEY, sb.micId);
    };
    $('#sb-listen-vol', el).oninput = (e) => {
      sb.listenVol = Math.max(0, Math.min(1, Number(e.target.value) / 100));
      if (sb.micAudioEl) sb.micAudioEl.volume = sb.listenVol;
    };
    $('#sb-refresh-dev', el).onclick = async () => {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        s.getTracks().forEach((t) => t.stop());
      } catch { /* user declined labels — still list anonymous devices */ }
      populateDeviceSelects();
    };
    return el;
  }

  function syncCameraSelect() {
    const sel = $('#sb-cam-sel');
    if (!sel) return;
    const st = window.EseeBridge?.getState?.();
    const cams = st?.cameras || [];
    if (!sb.listenCamId) sb.listenCamId = st?.selectedCameraId || cams[0]?.id || '';
    sel.innerHTML = cams.map((c) => `<option value="${esc(c.id)}"${c.id === sb.listenCamId ? ' selected' : ''}>CH${Number(c.channel) + 1} ${esc(c.name)}</option>`).join('');
  }

  function renderPads() {
    const grid = $('#sb-pad-grid');
    if (!grid) return;
    grid.innerHTML = sb.pads.map((p) => `
      <div class="sb-pad" data-pad-id="${esc(p.id)}" style="--pad-color:${esc(p.color || '#38bdf8')}" title="${esc(p.label)} (${esc(p.target)})">
        ${p.hasImage && p.imageUrl ? `<img class="sb-pad-img" src="${esc(p.imageUrl)}" alt="" />` : `<span class="sb-pad-emoji">${esc(p.icon || '🔊')}</span>`}
        <span class="sb-pad-badge${p.hasAudio ? ' custom' : ''}">${p.hasAudio ? 'WAV' : 'SYN'}</span>
        <button type="button" class="sb-pad-edit" data-edit-id="${esc(p.id)}" title="Edit button image &amp; sound">✎</button>
        <span class="sb-pad-label">${esc(p.label)}</span>
      </div>
    `).join('');

    grid.querySelectorAll('.sb-pad').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('.sb-pad-edit')) return;
        const pad = sb.pads.find((x) => x.id === el.dataset.padId);
        if (pad) triggerPad(pad, el);
      });
    });
    grid.querySelectorAll('.sb-pad-edit').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const pad = sb.pads.find((x) => x.id === btn.dataset.editId);
        if (pad) openPadEditor(pad);
      });
    });
  }

  async function refreshSoundboard() {
    try {
      const data = await api('/api/soundboard');
      sb.pads = data.pads || [];
      sb.defaultTarget = data.defaultTarget || 'pc';
      renderPads();
    } catch { /* ignore */ }
  }

  function init() {
    ensurePanel();
    syncCameraSelect();
    populateDeviceSelects();
    refreshSoundboard();

    const strip = $('#v7-caption-strip');
    if (strip && !$('#btn-v11-soundboard')) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'v7-cc-btn';
      btn.id = 'btn-v11-soundboard';
      btn.textContent = 'Soundboard';
      btn.title = 'Audio Input/Output (listen to camera mic, pick speaker) & customizable image soundboard';
      btn.onclick = () => {
        const panel = ensurePanel();
        panel.hidden = !panel.hidden;
        if (!panel.hidden) {
          syncCameraSelect();
          populateDeviceSelects();
          refreshSoundboard();
        }
      };
      strip.appendChild(btn);
    }

    // Add quick jump button inside Talkbox & Comms too
    const tb = $('#talkbox-panel');
    if (tb && !$('#tb-open-sb')) {
      const jb = document.createElement('button');
      jb.type = 'button';
      jb.className = 'tb-chip';
      jb.id = 'tb-open-sb';
      jb.style.cssText = 'width:100%;font-weight:700;padding:6px';
      jb.textContent = '🎛 Open Soundboard & Audio I/O';
      jb.onclick = () => {
        const p = ensurePanel();
        p.hidden = false;
        syncCameraSelect();
        populateDeviceSelects();
        refreshSoundboard();
      };
      tb.appendChild(jb);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(init, 300));
  } else {
    setTimeout(init, 300);
  }
})();
