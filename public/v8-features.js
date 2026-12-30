/* Auntie's Eyes v7.1 — Selectable Audio Deterrents & PTZ Auto-Track / Neighbor Predictive Handoff */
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
    console.log(`[v8] ${msg}`);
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

  const v8 = {
    detState: null,
    audioCtx: null,
    activeHandoff: null,
    handoffTimer: null,
    sse: null
  };

  function getAudioCtx() {
    if (!v8.audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) v8.audioCtx = new AC();
    }
    if (v8.audioCtx && v8.audioCtx.state === 'suspended') {
      v8.audioCtx.resume().catch(() => {});
    }
    return v8.audioCtx;
  }

  function noiseBuffer(ctx, durSec) {
    const len = Math.floor(ctx.sampleRate * durSec);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i += 1) data[i] = Math.random() * 2 - 1;
    return buf;
  }

  // Rich layered offline synth fallbacks (automatically bypassed when a real .mp3/.wav is uploaded!)
  function playSynthDeterrent(key, volPct = 85) {
    const ctx = getAudioCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const vol = Math.max(0.05, Math.min(1, Number(volPct || 85) / 100)) * 0.45;
    const master = ctx.createGain();
    master.gain.setValueAtTime(vol, now);
    master.connect(ctx.destination);

    if (key === 'lion_roar') {
      // Layered guttural sawtooth + bandpass roar noise envelope
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(118, now);
      osc.frequency.exponentialRampToValueAtTime(64, now + 1.4);
      osc.frequency.exponentialRampToValueAtTime(48, now + 2.8);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(480, now);
      lp.frequency.exponentialRampToValueAtTime(180, now + 2.8);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.01, now);
      g.gain.linearRampToValueAtTime(0.9, now + 0.25);
      g.gain.exponentialRampToValueAtTime(0.01, now + 3.1);
      osc.connect(lp); lp.connect(g); g.connect(master);
      osc.start(now); osc.stop(now + 3.2);

      const n = ctx.createBufferSource();
      n.buffer = noiseBuffer(ctx, 3.1);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.setValueAtTime(260, now); bp.Q.value = 1.6;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.01, now);
      ng.gain.linearRampToValueAtTime(0.75, now + 0.3);
      ng.gain.exponentialRampToValueAtTime(0.01, now + 3.0);
      n.connect(bp); bp.connect(ng); ng.connect(master);
      n.start(now); n.stop(now + 3.1);
    } else if (key === 'ghost_wail') {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(420, now);
      osc.frequency.exponentialRampToValueAtTime(760, now + 1.1);
      osc.frequency.exponentialRampToValueAtTime(340, now + 3.5);
      const lfo = ctx.createOscillator();
      const lfoG = ctx.createGain();
      lfo.frequency.value = 5.2; lfoG.gain.value = 26;
      lfo.connect(lfoG); lfoG.connect(osc.frequency);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.65, now + 0.8);
      g.gain.exponentialRampToValueAtTime(0.001, now + 3.8);
      osc.connect(g); g.connect(master);
      osc.start(now); lfo.start(now);
      osc.stop(now + 3.9); lfo.stop(now + 3.9);

      const n = ctx.createBufferSource();
      n.buffer = noiseBuffer(ctx, 3.8);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.setValueAtTime(900, now); bp.Q.value = 4.5;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.001, now);
      ng.gain.linearRampToValueAtTime(0.28, now + 0.9);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 3.7);
      n.connect(bp); bp.connect(ng); ng.connect(master);
      n.start(now); n.stop(now + 3.8);
    } else if (key === 'guard_dog') {
      [0, 0.36, 0.72, 1.35, 1.72].forEach((offset) => {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(195, now + offset);
        osc.frequency.exponentialRampToValueAtTime(105, now + offset + 0.18);
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass'; bp.frequency.value = 520; bp.Q.value = 1.4;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.01, now + offset);
        g.gain.linearRampToValueAtTime(0.95, now + offset + 0.03);
        g.gain.exponentialRampToValueAtTime(0.01, now + offset + 0.22);
        osc.connect(bp); bp.connect(g); g.connect(master);
        osc.start(now + offset); osc.stop(now + offset + 0.24);
      });
    } else if (key === 'wolf_howl') {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(300, now);
      osc.frequency.exponentialRampToValueAtTime(590, now + 0.9);
      osc.frequency.setValueAtTime(570, now + 2.1);
      osc.frequency.exponentialRampToValueAtTime(270, now + 3.6);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.75, now + 0.6);
      g.gain.exponentialRampToValueAtTime(0.001, now + 3.7);
      osc.connect(g); g.connect(master);
      osc.start(now); osc.stop(now + 3.8);
    } else if (key === 'rattlesnake') {
      for (let i = 0; i < 24; i += 1) {
        const t = now + i * 0.085;
        const n = ctx.createBufferSource();
        n.buffer = noiseBuffer(ctx, 0.05);
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass'; hp.frequency.value = 4200;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.55, t);
        g.gain.exponentialRampToValueAtTime(0.01, t + 0.045);
        n.connect(hp); hp.connect(g); g.connect(master);
        n.start(t); n.stop(t + 0.05);
      }
    } else if (key === 'hawk_screech') {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(2600, now);
      osc.frequency.exponentialRampToValueAtTime(1450, now + 1.3);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.value = 2100; bp.Q.value = 3.5;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.01, now);
      g.gain.linearRampToValueAtTime(0.65, now + 0.08);
      g.gain.exponentialRampToValueAtTime(0.01, now + 1.4);
      osc.connect(bp); bp.connect(g); g.connect(master);
      osc.start(now); osc.stop(now + 1.5);
    } else if (key === 'air_horn') {
      [350, 440, 523].forEach((freq) => {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.value = freq;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.01, now);
        g.gain.linearRampToValueAtTime(0.42, now + 0.03);
        g.gain.setValueAtTime(0.4, now + 1.1);
        g.gain.exponentialRampToValueAtTime(0.01, now + 1.45);
        osc.connect(g); g.connect(master);
        osc.start(now); osc.stop(now + 1.5);
      });
    } else if (key === 'thunder') {
      const n = ctx.createBufferSource();
      n.buffer = noiseBuffer(ctx, 4.0);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(1800, now);
      lp.frequency.exponentialRampToValueAtTime(95, now + 3.5);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.95, now);
      g.gain.exponentialRampToValueAtTime(0.01, now + 3.9);
      n.connect(lp); lp.connect(g); g.connect(master);
      n.start(now); n.stop(now + 4.0);
    } else if (key === 'spooky_chains') {
      for (let i = 0; i < 10; i += 1) {
        const t = now + i * 0.28 + Math.random() * 0.08;
        const osc = ctx.createOscillator();
        osc.type = 'square';
        osc.frequency.value = 1800 + Math.random() * 1400;
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass'; hp.frequency.value = 1500;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.32, t);
        g.gain.exponentialRampToValueAtTime(0.005, t + 0.14);
        osc.connect(hp); hp.connect(g); g.connect(master);
        osc.start(t); osc.stop(t + 0.16);
      }
      const w = ctx.createBufferSource();
      w.buffer = noiseBuffer(ctx, 3.6);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.setValueAtTime(420, now); bp.Q.value = 5;
      const wg = ctx.createGain();
      wg.gain.setValueAtTime(0.01, now);
      wg.gain.linearRampToValueAtTime(0.35, now + 0.9);
      wg.gain.exponentialRampToValueAtTime(0.01, now + 3.5);
      w.connect(bp); bp.connect(wg); wg.connect(master);
      w.start(now); w.stop(now + 3.6);
    } else {
      // Tactical klaxon sweep
      for (let i = 0; i < 4; i += 1) {
        const t = now + i * 0.5;
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(620, t);
        osc.frequency.linearRampToValueAtTime(1180, t + 0.25);
        osc.frequency.linearRampToValueAtTime(620, t + 0.48);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.42, t);
        g.gain.exponentialRampToValueAtTime(0.01, t + 0.49);
        osc.connect(g); g.connect(master);
        osc.start(t); osc.stop(t + 0.5);
      }
    }
  }

  function playDeterrentPreset(preset) {
    if (!preset) return;
    if (preset.hasRealAudio && preset.audioUrl) {
      const a = new Audio(preset.audioUrl);
      a.volume = Math.max(0.1, Math.min(1, Number(preset.defaultVolume || 85) / 100));
      a.play().catch((err) => {
        console.warn('Real audio blocked, using synth fallback:', err.message);
        playSynthDeterrent(preset.synthKey || 'klaxon', preset.defaultVolume);
      });
      return;
    }
    playSynthDeterrent(preset.synthKey || 'klaxon', preset.defaultVolume);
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
          <button class="icon-btn" type="button" data-v8-close="${id}" aria-label="Close">✕</button>
        </div>
        <div class="modal-body" id="${id}-body"></div>
      </div>
    `;
    document.body.appendChild(el);
    el.addEventListener('click', (e) => {
      if (e.target === el || e.target.closest(`[data-v8-close="${id}"]`)) el.hidden = true;
    });
    return el;
  }

  // ---------- Audio Deterrents Studio Modal ----------
  async function renderDeterrentsModal() {
    const body = $('#v8-deterrents-modal-body');
    if (!body) return;
    const [det, idData] = await Promise.all([
      api('/api/deterrents'),
      api('/api/identities').catch(() => ({ identities: [] }))
    ]);
    v8.detState = det;
    const presets = det.presets || [];
    const ids = idData.identities || [];
    const optHtml = (sel) => `<option value="">None (silent)</option>` +
      presets.map((p) => `<option value="${esc(p.id)}"${p.id === sel ? ' selected' : ''}>${esc(p.name)}${p.hasRealAudio ? ' (Real)' : ''}</option>`).join('');

    body.innerHTML = `
      <div class="v6-card" style="margin-bottom:10px">
        <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center">
          <label class="check-item"><input type="checkbox" id="det-enabled"${det.enabled ? ' checked' : ''} /> <strong>Enable Audio Deterrents</strong></label>
          <label style="font-size:.78rem">Cooldown (sec): <input id="det-cooldown" type="number" min="3" max="300" value="${esc(det.cooldownSec || 25)}" style="width:60px" /></label>
          <label class="check-item" style="font-size:.78rem"><input type="checkbox" id="det-quiet-chk"${det.respectQuietHours ? ' checked' : ''} /> Quiet hours</label>
          <input id="det-q-start" type="time" value="${esc(det.quietStart || '23:00')}" style="font-size:.76rem" />
          <span>–</span>
          <input id="det-q-end" type="time" value="${esc(det.quietEnd || '06:30')}" style="font-size:.76rem" />
          <button type="button" class="btn-primary" id="det-save-cfg" style="margin-left:auto;padding:4px 12px;font-size:.78rem">Save Rules</button>
        </div>
        <div class="meta">Trusted/family identities never trigger deterrents automatically unless you explicitly assign one below. Mind local neighbor noise ordinances.</div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px;padding:7px 9px;border-radius:8px;background:rgba(250,204,21,0.08);border:1px solid rgba(250,204,21,0.28)">
          <label class="check-item" style="font-size:.78rem"><input type="checkbox" id="det-flash-chk"${det.flashCameraLight !== false ? ' checked' : ''} /> <strong>Flash camera spotlight (ON/OFF)</strong></label>
          <select id="det-flash-pattern" style="font-size:.76rem">
            <option value="solid"${det.spotlightPattern === 'solid' ? ' selected' : ''}>Solid ON</option>
            <option value="slow_pulse"${det.spotlightPattern === 'slow_pulse' ? ' selected' : ''}>Slow Pulse (3s / 2s)</option>
            <option value="alert_flash"${(det.spotlightPattern || 'alert_flash') === 'alert_flash' ? ' selected' : ''}>Alert Flash (1.5s / 1.5s)</option>
            <option value="deterrent_flash"${det.spotlightPattern === 'deterrent_flash' ? ' selected' : ''}>Deterrent Flash (1s / 1s)</option>
          </select>
          <label style="font-size:.76rem">Cap (sec): <input id="det-flash-dur" type="number" min="5" max="30" value="${esc(det.spotlightDurationSec || 20)}" style="width:52px" /></label>
          <button type="button" class="btn-secondary" id="det-flash-test" style="padding:2px 8px;font-size:.72rem">Test Flash</button>
          <button type="button" class="btn-ghost" id="det-flash-stop" style="padding:2px 8px;font-size:.72rem">Stop</button>
        </div>
        <div class="v6-grid-2" style="margin-top:6px">
          <label class="field"><span>Wildlife / Unidentified Animals</span><select id="det-map-wildlife">${optHtml(det.assignments?.wildlife)}</select></label>
          <label class="field"><span>Unknown Person (Alert)</span><select id="det-map-unknown_person">${optHtml(det.assignments?.unknown_person)}</select></label>
          <label class="field"><span>Trespasser (Full Alarm)</span><select id="det-map-trespasser">${optHtml(det.assignments?.trespasser)}</select></label>
          <label class="field"><span>Restricted Identity</span><select id="det-map-restricted">${optHtml(det.assignments?.restricted)}</select></label>
          <label class="field"><span>Danger Identity</span><select id="det-map-danger">${optHtml(det.assignments?.danger)}</select></label>
          <label class="field"><span>Unknown Vehicle</span><select id="det-map-unknown_vehicle">${optHtml(det.assignments?.unknown_vehicle)}</select></label>
        </div>
      </div>

      <div class="v6-card" style="margin-bottom:10px">
        <h4>Assign to Specific ID'd Objects (${ids.length})</h4>
        <div class="v6-list" style="max-height:130px">
          ${ids.length ? ids.map((item) => `
            <div class="v6-row-item">
              <span><strong>${esc(item.name)}</strong> <span class="meta">(${esc(item.role || item.category)} · ${esc(item.statusTag || 'ok')})</span></span>
              <select class="det-id-sel" data-iid="${esc(item.id)}" style="max-width:210px">${optHtml(item.deterrentId || '')}</select>
            </div>
          `).join('') : '<div class="meta">Add people, wildlife, or vehicles in Identities to assign custom deterrents.</div>'}
        </div>
      </div>

      <div class="v6-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
          <h4 style="margin:0">Deterrent Library (Built-In Synth + Real Sound Upload)</h4>
          <span class="meta">Upload genuine CC0 .mp3/.wav recordings — they automatically replace the synth preview!</span>
        </div>
        <div class="v8-det-grid">
          ${presets.map((p) => `
            <div class="v8-det-card">
              <div class="v8-det-head">
                <strong>${esc(p.name)}</strong>
                <span class="v8-det-src${p.hasRealAudio ? ' real' : ''}">${p.hasRealAudio ? 'Real Audio' : 'Synth'}</span>
              </div>
              <div class="meta">${esc(p.description)}</div>
              <div class="v8-det-actions">
                <button type="button" class="btn-secondary det-play-btn" data-pid="${esc(p.id)}" style="padding:2px 8px;font-size:.72rem">▶ Test</button>
                <label class="btn-secondary" style="padding:2px 8px;font-size:.72rem;cursor:pointer;margin:0">Upload Real<input type="file" accept="audio/*" class="det-upload-in" data-pid="${esc(p.id)}" hidden /></label>
                ${p.hasRealAudio ? `<button type="button" class="btn-ghost det-clear-btn" data-pid="${esc(p.id)}" style="padding:2px 6px;font-size:.7rem">Reset</button>` : ''}
                ${p.custom ? `<button type="button" class="icon-btn det-del-btn" data-pid="${esc(p.id)}" title="Delete custom preset">✕</button>` : `<a href="${esc(p.realSourceHint)}" target="_blank" rel="noopener">Find CC0 ↗</a>`}
              </div>
            </div>
          `).join('')}
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;padding-top:8px;border-top:1px solid rgba(148,163,184,.16)">
          <input id="det-new-name" type="text" placeholder="Add custom sound name (e.g. Bear Roar Real)" style="flex:1;min-width:180px" />
          <select id="det-new-cat"><option value="wildlife">Wildlife</option><option value="trespasser">Trespasser</option><option value="spooky">Spooky</option><option value="custom">Custom</option></select>
          <label class="btn-secondary" style="cursor:pointer;margin:0;padding:5px 10px;font-size:.78rem">+ Create w/ Audio<input id="det-new-file" type="file" accept="audio/*" hidden /></label>
        </div>
      </div>
    `;

    $('#det-save-cfg', body).onclick = async () => {
      try {
        await api('/api/deterrents/config', {
          method: 'PUT',
          body: {
            enabled: $('#det-enabled', body).checked,
            cooldownSec: Number($('#det-cooldown', body).value) || 25,
            respectQuietHours: $('#det-quiet-chk', body).checked,
            quietStart: $('#det-q-start', body).value || '23:00',
            quietEnd: $('#det-q-end', body).value || '06:30',
            flashCameraLight: $('#det-flash-chk', body).checked,
            spotlightPattern: $('#det-flash-pattern', body).value,
            spotlightDurationSec: Number($('#det-flash-dur', body).value) || 20,
            assignments: {
              wildlife: $('#det-map-wildlife', body).value,
              unknown_person: $('#det-map-unknown_person', body).value,
              trespasser: $('#det-map-trespasser', body).value,
              restricted: $('#det-map-restricted', body).value,
              danger: $('#det-map-danger', body).value,
              unknown_vehicle: $('#det-map-unknown_vehicle', body).value
            }
          }
        });
        toast('Saved audio & spotlight deterrent rules');
      } catch (err) { toast(err.message, 'error'); }
    };

    $('#det-flash-test', body).onclick = async () => {
      const st = window.EseeBridge?.getState?.();
      const camId = st?.selectedCameraId || st?.cameras?.[0]?.id;
      if (!camId) return toast('No active camera selected', 'error');
      try {
        const res = await api(`/api/cameras/${encodeURIComponent(camId)}/spotlight-pattern`, {
          method: 'POST',
          body: {
            pattern: $('#det-flash-pattern', body).value,
            durationSec: Number($('#det-flash-dur', body).value) || 20
          }
        });
        toast(`Spotlight ${res.label} started on ${res.cameraName} (${res.durationSec}s)${res.simulated ? ' [demo]' : ''}`);
      } catch (err) { toast(err.message, 'error'); }
    };

    $('#det-flash-stop', body).onclick = async () => {
      const st = window.EseeBridge?.getState?.();
      const camId = st?.selectedCameraId || st?.cameras?.[0]?.id;
      if (!camId) return;
      await api(`/api/cameras/${encodeURIComponent(camId)}/spotlight-pattern/stop`, { method: 'POST' }).catch(() => {});
      toast('Stopped camera spotlight flash');
    };

    $$('.det-id-sel', body).forEach((sel) => {
      sel.onchange = async () => {
        try {
          await api(`/api/identities/${encodeURIComponent(sel.dataset.iid)}`, {
            method: 'PUT',
            body: { deterrentId: sel.value }
          });
          toast('Assigned deterrent to identity');
        } catch (err) { toast(err.message, 'error'); }
      };
    });

    $$('.det-play-btn', body).forEach((btn) => {
      btn.onclick = () => {
        const p = presets.find((x) => x.id === btn.dataset.pid);
        playDeterrentPreset(p);
      };
    });

    $$('.det-upload-in', body).forEach((inp) => {
      inp.onchange = () => {
        const file = inp.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = async () => {
          try {
            await api(`/api/deterrents/${encodeURIComponent(inp.dataset.pid)}/audio`, {
              method: 'POST',
              body: { dataUrl: reader.result }
            });
            toast('Real audio uploaded!');
            renderDeterrentsModal();
          } catch (err) { toast(err.message, 'error'); }
        };
        reader.readAsDataURL(file);
      };
    });

    $$('.det-clear-btn', body).forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/deterrents/${encodeURIComponent(btn.dataset.pid)}/audio`, { method: 'DELETE' }).catch(() => {});
        renderDeterrentsModal();
      };
    });

    $$('.det-del-btn', body).forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/deterrents/presets/${encodeURIComponent(btn.dataset.pid)}`, { method: 'DELETE' }).catch(() => {});
        renderDeterrentsModal();
      };
    });

    $('#det-new-file', body).onchange = (e) => {
      const file = e.target.files?.[0];
      const name = $('#det-new-name', body).value.trim() || file?.name.replace(/\.[^.]+$/, '') || 'Custom Sound';
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          await api('/api/deterrents/presets', {
            method: 'POST',
            body: { name, category: $('#det-new-cat', body).value, dataUrl: reader.result }
          });
          toast(`Added custom deterrent "${name}"`);
          renderDeterrentsModal();
        } catch (err) { toast(err.message, 'error'); }
      };
      reader.readAsDataURL(file);
    };
  }

  // ---------- PTZ Auto-Track, Home Reset & Predictive Neighbor Handoff Modal ----------
  async function renderPtzModal() {
    const body = $('#v8-ptz-modal-body');
    if (!body) return;
    const data = await api('/api/ptz/tracking').catch(() => ({ config: {}, cameras: [] }));
    const cfg = data.config || {};
    const cams = data.cameras || [];
    const camOpts = (sel, excludeId) => `<option value="">Auto (nearest on map)</option>` +
      cams.filter((c) => c.id !== excludeId).map((c) => `<option value="${esc(c.id)}"${c.id === sel ? ' selected' : ''}>CH${c.channel} ${esc(c.name)}</option>`).join('');

    body.innerHTML = `
      <div class="v8-hw-note" style="margin-bottom:10px">
        <strong>Hardware Note (JA-D300):</strong> Fixed-lens solar cameras do <strong>not</strong> have pan/tilt motors — only cameras with <strong>PTZ Motor</strong> enabled can physically rotate &amp; return to OG/Home (<code>preset_1</code>). Even on fixed cameras, <strong>Predictive Neighbor Handoff</strong> wakes &amp; highlights the predicted next camera with a live beam on your Property Map!
      </div>
      <div class="v6-card" style="margin-bottom:10px">
        <div class="v6-grid-2">
          <label class="check-item"><input type="checkbox" id="ptz-auto-chk"${cfg.autoTrackEnabled ? ' checked' : ''} /> <strong>Auto-Track objects</strong> (physical PTZ cameras only)</label>
          <label class="check-item"><input type="checkbox" id="ptz-handoff-chk"${cfg.predictiveHandoff !== false ? ' checked' : ''} /> <strong>Predictive Neighbor Handoff</strong></label>
          <label class="field"><span>OG / Home Preset</span>
            <select id="ptz-home-preset">
              ${['preset_1', 'preset_2', 'preset_3', 'preset_4'].map((p, i) => `<option value="${p}"${cfg.homePreset === p ? ' selected' : ''}>Preset ${i + 1} (${i === 0 ? 'Home / OG' : `Slot ${i + 1}`})</option>`).join('')}
            </select>
          </label>
          <label class="field"><span>Return-to-Home Delay (sec)</span><input id="ptz-return-sec" type="number" min="5" max="180" value="${esc(cfg.returnDelaySec || 15)}" /></label>
          <label class="field"><span>Prediction Lookahead (sec)</span><input id="ptz-lookahead" type="number" min="1" max="10" step="0.5" value="${esc(cfg.lookaheadSec || 3)}" /></label>
          <label class="field"><span>Center Deadzone (%)</span><input id="ptz-deadzone" type="number" min="5" max="35" value="${Math.round((cfg.deadzonePct || 0.14) * 100)}" /></label>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px">
          <button type="button" class="btn-primary" id="ptz-save-btn">Save Tracking Settings</button>
        </div>
      </div>

      <div class="v6-card">
        <h4>Cameras &amp; Neighbor Handoff Links</h4>
        <div class="v6-list" style="max-height:260px">
          ${cams.map((c) => {
            const m = cfg.manualNeighbors?.[c.id] || {};
            return `
              <div class="v6-row-item" style="flex-wrap:wrap" data-pcam="${esc(c.id)}">
                <strong style="min-width:130px">CH${c.channel} ${esc(c.name)}</strong>
                <label class="check-item" style="font-size:.73rem"><input type="checkbox" class="pc-motor"${c.ptzEnabled ? ' checked' : ''} /> PTZ Motor</label>
                <label style="font-size:.7rem">Left: <select class="pc-left">${camOpts(m.leftCamId, c.id)}</select></label>
                <label style="font-size:.7rem">Right: <select class="pc-right">${camOpts(m.rightCamId, c.id)}</select></label>
                <button type="button" class="btn-secondary pc-test" style="padding:2px 7px;font-size:.71rem">Test Handoff</button>
                <button type="button" class="btn-ghost pc-home" style="padding:2px 7px;font-size:.71rem">Reset OG</button>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;

    $('#ptz-save-btn', body).onclick = async () => {
      const manualNeighbors = {};
      $$('[data-pcam]', body).forEach((row) => {
        manualNeighbors[row.dataset.pcam] = {
          leftCamId: row.querySelector('.pc-left').value || '',
          rightCamId: row.querySelector('.pc-right').value || ''
        };
      });
      try {
        await api('/api/ptz/tracking', {
          method: 'PUT',
          body: {
            autoTrackEnabled: $('#ptz-auto-chk', body).checked,
            predictiveHandoff: $('#ptz-handoff-chk', body).checked,
            homePreset: $('#ptz-home-preset', body).value,
            returnDelaySec: Number($('#ptz-return-sec', body).value) || 15,
            lookaheadSec: Number($('#ptz-lookahead', body).value) || 3,
            deadzonePct: (Number($('#ptz-deadzone', body).value) || 14) / 100,
            manualNeighbors
          }
        });
        toast('Saved PTZ tracking & predictive handoff settings');
      } catch (err) { toast(err.message, 'error'); }
    };

    $$('[data-pcam] .pc-motor', body).forEach((chk) => {
      chk.onchange = async () => {
        const id = chk.closest('[data-pcam]').dataset.pcam;
        try {
          await api(`/api/cameras/${encodeURIComponent(id)}`, { method: 'PUT', body: { ptzEnabled: chk.checked } });
          toast(`PTZ motor ${chk.checked ? 'enabled' : 'disabled (fixed camera)'}`);
        } catch (err) { toast(err.message, 'error'); }
      };
    });
    $$('[data-pcam] .pc-home', body).forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.closest('[data-pcam]').dataset.pcam;
        const r = await api(`/api/ptz/home/${encodeURIComponent(id)}`, { method: 'POST' }).catch((e) => ({ error: e.message }));
        if (r.ok) toast(`${r.cameraName}: Reset to OG (${r.preset})${r.physicalMove ? '' : ' [fixed cam — simulated]'}`);
        else toast(r.error, 'error');
      };
    });
    $$('[data-pcam] .pc-test', body).forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.closest('[data-pcam]').dataset.pcam;
        const r = await api('/api/ptz/track-test', { method: 'POST', body: { cameraId: id } }).catch((e) => ({ error: e.message }));
        if (r.handoff) toast(`Handoff predicted → CH${r.handoff.toChannel} ${r.handoff.toCameraName} (${r.handoff.bearingDeg}°, ${r.handoff.turnDirection})`);
        else if (r.error) toast(r.error, 'error');
        else toast('Enable Predictive Neighbor Handoff and save first.');
      };
    });
  }

  // ---------- Live Predicted Handoff Beam on Overhead Property Map ----------
  function ensureHandoffLayer() {
    const wrap = $('#map-canvas-wrap');
    if (!wrap) return null;
    let svg = $('#map-handoff-svg');
    if (!svg) {
      svg = document.createElementNS(SVG_NS, 'svg');
      svg.id = 'map-handoff-svg';
      svg.setAttribute('viewBox', '0 0 1000 750');
      svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      svg.setAttribute('class', 'map-handoff-layer');
      wrap.appendChild(svg);
    }
    return svg;
  }

  async function renderHandoffBeam(handoff) {
    const svg = ensureHandoffLayer();
    if (!svg) return;
    if (!handoff) { svg.innerHTML = ''; return; }
    const map = await api('/api/map').catch(() => null);
    const fromP = map?.cameras?.[handoff.fromCameraId];
    const toP = map?.cameras?.[handoff.toCameraId];
    if (!fromP || !toP) return;

    const x1 = fromP.x * 1000, y1 = fromP.y * 750;
    const px = (handoff.predictedPt?.x ?? toP.x) * 1000;
    const py = (handoff.predictedPt?.y ?? toP.y) * 750;
    const x2 = toP.x * 1000, y2 = toP.y * 750;
    const txt = `PREDICTED HANDOFF → CH${handoff.toChannel} ${handoff.toCameraName} (${handoff.physicalMove ? `rotate ${handoff.turnDirection}` : 'wake feed'})`;
    const bw = Math.max(160, txt.length * 5.7 + 16);

    svg.innerHTML = `
      <line class="v8-handoff-line" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${px.toFixed(1)}" y2="${py.toFixed(1)}" stroke="#f59e0b" stroke-width="2.6" stroke-dasharray="8 4"/>
      <line class="v8-handoff-line" x1="${x2.toFixed(1)}" y1="${y2.toFixed(1)}" x2="${px.toFixed(1)}" y2="${py.toFixed(1)}" stroke="#38bdf8" stroke-width="2.6" stroke-dasharray="8 4"/>
      <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="10" fill="rgba(245,158,11,0.28)" stroke="#f59e0b" stroke-width="2"/>
      <rect x="${(500 - bw / 2).toFixed(1)}" y="14" width="${bw}" height="22" rx="11" fill="rgba(10,16,24,0.92)" stroke="#38bdf8" stroke-width="1.3"/>
      <text x="500" y="28.5" text-anchor="middle" fill="#e0f2fe" font-size="10.2" font-weight="700" font-family="JetBrains Mono, monospace">${esc(txt)}</text>
    `;
  }

  function connectSse() {
    if (v8.sse) return;
    try {
      const es = new EventSource('/api/stream/events');
      es.addEventListener('deterrent', (ev) => {
        try {
          const data = JSON.parse(ev.data);
          if (data?.preset) {
            playDeterrentPreset(data.preset);
            toast(`Deterrent: ${data.preset.name} (${data.reason || 'alert'})`);
          }
        } catch { /* ignore */ }
      });
      es.addEventListener('ptz_handoff', (ev) => {
        try {
          const h = JSON.parse(ev.data);
          v8.activeHandoff = h;
          renderHandoffBeam(h);
          clearTimeout(v8.handoffTimer);
          v8.handoffTimer = setTimeout(() => { v8.activeHandoff = null; renderHandoffBeam(null); }, 8000);
        } catch { /* ignore */ }
      });
      es.addEventListener('ptz_event', (ev) => {
        try {
          const d = JSON.parse(ev.data);
          if (d?.kind === 'home_reset') toast(`PTZ ${d.cameraName}: Returned to OG (${d.preset})`);
        } catch { /* ignore */ }
      });
      es.addEventListener('spotlight_pattern', (ev) => {
        try {
          const d = JSON.parse(ev.data);
          if (!d?.cameraId) return;
          const tile = document.querySelector(`#camera-grid .cam-tile[data-cam-id="${CSS.escape(d.cameraId)}"]`);
          const topBar = tile?.querySelector('.cam-osd-top');
          if (!topBar) return;
          let badge = topBar.querySelector('.cam-v8-flash-badge');
          if (!d.active) {
            if (badge) badge.remove();
            return;
          }
          if (!badge) {
            badge = document.createElement('span');
            badge.className = 'cam-v8-flash-badge';
            topBar.appendChild(badge);
          }
          badge.className = 'cam-v8-flash-badge' + (d.currentOn ? ' on' : '');
          badge.textContent = d.currentOn ? `💡 FLASH ON${d.simulated ? ' (sim)' : ''}` : `💡 FLASH OFF`;
        } catch { /* ignore */ }
      });
      v8.sse = es;
    } catch { /* ignore */ }
  }

  function init() {
    ensureModal('v8-deterrents-modal', 'Audio Deterrents', "Assignable sounds (Lion's Roar, Ghost Wailing, Guard Dog, etc.) — built-in synth or real CC0 audio uploads.");
    ensureModal('v8-ptz-modal', 'PTZ Tracking & Predictive Handoff', 'Physical pan/tilt tracking with OG/Home reset & neighboring camera predictive rotation/wake.');

    // Inject crisp Deterrents & PTZ Track buttons right inside the slim caption strip bar (zero topbar bloat!)
    const strip = $('#v7-caption-strip');
    if (strip && !$('#btn-v8-deterrents')) {
      const detBtn = document.createElement('button');
      detBtn.type = 'button'; detBtn.className = 'v7-cc-btn'; detBtn.id = 'btn-v8-deterrents';
      detBtn.textContent = 'Deterrents';
      detBtn.title = "Selectable audio deterrents (Lion's Roar, Ghost Wailing, Guard Dog, etc.)";
      detBtn.onclick = () => { $('#v8-deterrents-modal').hidden = false; renderDeterrentsModal(); };

      const ptzBtn = document.createElement('button');
      ptzBtn.type = 'button'; ptzBtn.className = 'v7-cc-btn'; ptzBtn.id = 'btn-v8-ptz';
      ptzBtn.textContent = 'PTZ Track';
      ptzBtn.title = 'Auto-track, OG/Home reset & neighboring camera predictive handoff';
      ptzBtn.onclick = () => { $('#v8-ptz-modal').hidden = false; renderPtzModal(); };

      strip.appendChild(detBtn);
      strip.appendChild(ptzBtn);
    }

    connectSse();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(init, 240));
  } else {
    setTimeout(init, 240);
  }
})();
