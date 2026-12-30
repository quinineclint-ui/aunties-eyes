/* Auntie's Eyes v7.3 — Sentry Search Mode, Multi-Method Verifier & FP Learning, Fast-Load Rotation, & Bug Reports */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const v9 = {
    sse: null,
    activeSentry: new Map(), // cameraId -> payload
    clientErrors: [],
    lastBugBundle: null,
    mapCache: null
  };

  // Capture browser errors silently for privacy-scrubbed Bug Reports
  window.addEventListener('error', (e) => {
    const msg = `${e.message || 'Error'} (${(e.filename || '').split('/').pop()}:${e.lineno || 0})`;
    v9.clientErrors.unshift(msg.slice(0, 200));
    if (v9.clientErrors.length > 10) v9.clientErrors.length = 10;
  });
  window.addEventListener('unhandledrejection', (e) => {
    const msg = `Unhandled rejection: ${e.reason?.message || e.reason || 'unknown'}`;
    v9.clientErrors.unshift(String(msg).slice(0, 200));
    if (v9.clientErrors.length > 10) v9.clientErrors.length = 10;
  });

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function toast(msg, type = 'info') {
    if (window.EseeBridge?.toast) return window.EseeBridge.toast(msg, type);
    console.log(`[v9] ${msg}`);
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
          <button class="icon-btn" type="button" data-v9-close="${id}" aria-label="Close">✕</button>
        </div>
        <div class="modal-body" id="${id}-body"></div>
      </div>
    `;
    document.body.appendChild(el);
    el.addEventListener('click', (e) => {
      if (e.target === el || e.target.closest(`[data-v9-close="${id}"]`)) el.hidden = true;
    });
    return el;
  }

  // ---------- Sentry Search Map Radar Cone & Camera Tile Badge ----------
  function ensureSentryLayer() {
    const wrap = $('#map-canvas-wrap');
    if (!wrap) return null;
    let svg = $('#map-sentry-svg');
    if (!svg) {
      svg = document.createElementNS(SVG_NS, 'svg');
      svg.id = 'map-sentry-svg';
      svg.setAttribute('viewBox', '0 0 1000 750');
      svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      svg.setAttribute('class', 'map-sentry-layer');
      wrap.appendChild(svg);
    }
    return svg;
  }

  function conePath(cx, cy, radius, headingDeg, halfFovDeg) {
    const r1 = ((headingDeg - halfFovDeg) * Math.PI) / 180;
    const r2 = ((headingDeg + halfFovDeg) * Math.PI) / 180;
    const x1 = cx + Math.cos(r1) * radius;
    const y1 = cy + Math.sin(r1) * radius;
    const x2 = cx + Math.cos(r2) * radius;
    const y2 = cy + Math.sin(r2) * radius;
    return `M ${cx.toFixed(1)} ${cy.toFixed(1)} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${radius} ${radius} 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z`;
  }

  async function renderSentryMapLayer() {
    const svg = ensureSentryLayer();
    if (!svg) return;
    if (!v9.activeSentry.size) {
      svg.innerHTML = '';
      return;
    }
    if (!v9.mapCache) v9.mapCache = await api('/api/map').catch(() => null);
    const cams = v9.mapCache?.cameras || {};
    let html = '';
    for (const [camId, s] of v9.activeSentry.entries()) {
      const pos = cams[camId];
      if (!pos) continue;
      const cx = pos.x * 1000, cy = pos.y * 750;
      const baseHeading = Number(pos.headingDeg || 0);
      const heading = baseHeading + (Number(s.sweepOffsetDeg) || 0);
      const d = conePath(cx, cy, 130, heading, 24);
      const label = `${s.physicalMove ? 'SENTRY PAN' : 'SENTRY SCAN'} · ${s.cameraName || camId} (${s.remainingSec || 0}s)`;
      html += `
        <path d="${d}" fill="rgba(245,158,11,0.20)" stroke="#f59e0b" stroke-width="2" stroke-dasharray="6 4"/>
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="16" fill="none" stroke="#fbbf24" stroke-width="1.6" opacity="0.8"/>
        <text x="${cx.toFixed(1)}" y="${(cy - 22).toFixed(1)}" text-anchor="middle" fill="#fde68a" font-size="10" font-weight="700" font-family="JetBrains Mono, monospace">${esc(label)}</text>
      `;
    }
    svg.innerHTML = html;
  }

  function updateSentryTileBadge(d) {
    if (!d?.cameraId) return;
    const tile = document.querySelector(`#camera-grid .cam-tile[data-cam-id="${CSS.escape(d.cameraId)}"]`);
    const topBar = tile?.querySelector('.cam-osd-top');
    if (!topBar) return;
    let badge = topBar.querySelector('.cam-v9-sentry-badge');
    if (!d.active) {
      if (badge) badge.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'cam-v9-sentry-badge';
      topBar.appendChild(badge);
    }
    badge.className = 'cam-v9-sentry-badge' + (d.physicalMove ? ' motor' : '');
    badge.textContent = d.physicalMove ? `🔍 SENTRY ${String(d.currentStep || '').toUpperCase()}` : `🔍 SENTRY SCAN`;
  }

  // ---------- Sentry Search Modal ----------
  async function renderSentryModal() {
    const body = $('#v9-sentry-modal-body');
    if (!body) return;
    const data = await api('/api/sentry/status');
    const cfg = data.config || {};
    const patterns = data.patterns || [];
    const cams = data.cameras || [];
    const activeMap = new Map((data.active || []).map((a) => [a.cameraId, a]));

    body.innerHTML = `
      <div class="v8-hw-note" style="margin-bottom:10px">
        <strong>Hardware Note:</strong> Cameras with <strong>PTZ Motor</strong> enabled physically sweep left/right/up/down when searching for a lost target, then reset to Home/OG (<code>preset_1</code>). Fixed <strong>JA-D300</strong> cameras stay awake with a live sweeping <strong>SENTRY SCAN</strong> beam on your Property Map without claiming physical movement.
      </div>
      <div class="v6-card" style="margin-bottom:10px">
        <div class="v6-grid-2">
          <label class="check-item"><input type="checkbox" id="sen-en"${cfg.enabled ? ' checked' : ''} /> <strong>Enable Sentry Search Mode</strong></label>
          <label class="check-item"><input type="checkbox" id="sen-auto"${cfg.triggerOnLostAlert ? ' checked' : ''} /> Auto-search when alert target is lost</label>
          <label class="check-item"><input type="checkbox" id="sen-fixed"${cfg.fixedCamScanWake !== false ? ' checked' : ''} /> Wake &amp; show scan cone on fixed cameras</label>
          <label class="field"><span>Sweep Pattern</span>
            <select id="sen-pat">${patterns.map((p) => `<option value="${esc(p.id)}"${p.id === cfg.pattern ? ' selected' : ''}>${esc(p.label)}</option>`).join('')}</select>
          </label>
          <label class="field"><span>Start After Lost For (sec)</span><input id="sen-lost" type="number" min="2" max="30" value="${esc(cfg.lostAfterSec || 4)}" /></label>
          <label class="field"><span>Max Search Duration Cap (sec)</span><input id="sen-max" type="number" min="15" max="120" value="${esc(cfg.maxDurationSec || 45)}" /></label>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px">
          <button type="button" class="btn-ghost" id="sen-stop-all">Stop All Sentry</button>
          <button type="button" class="btn-primary" id="sen-save">Save Sentry Settings</button>
        </div>
      </div>

      <div class="v6-card">
        <h4>Cameras</h4>
        <div class="v6-list" style="max-height:220px">
          ${cams.map((c) => {
            const act = activeMap.get(c.id);
            return `
              <div class="v6-row-item" style="flex-wrap:wrap" data-scam="${esc(c.id)}">
                <strong style="min-width:140px">CH${c.channel} ${esc(c.name)}</strong>
                <span class="meta">${c.ptzEnabled ? 'Motorized PTZ' : 'Fixed lens (scan wake)'}</span>
                ${act ? `<span class="v9-fp-badge real">Active · ${act.remainingSec}s</span>` : ''}
                <span style="margin-left:auto;display:flex;gap:5px">
                  <button type="button" class="btn-secondary sen-start-btn" style="padding:2px 8px;font-size:.72rem">Start Sentry</button>
                  <button type="button" class="btn-ghost sen-stop-btn" style="padding:2px 8px;font-size:.72rem">Stop</button>
                </span>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;

    $('#sen-save', body).onclick = async () => {
      try {
        await api('/api/sentry/config', {
          method: 'PUT',
          body: {
            enabled: $('#sen-en', body).checked,
            triggerOnLostAlert: $('#sen-auto', body).checked,
            fixedCamScanWake: $('#sen-fixed', body).checked,
            pattern: $('#sen-pat', body).value,
            lostAfterSec: Number($('#sen-lost', body).value) || 4,
            maxDurationSec: Number($('#sen-max', body).value) || 45
          }
        });
        toast('Saved Sentry Search settings');
      } catch (err) { toast(err.message, 'error'); }
    };

    $('#sen-stop-all', body).onclick = async () => {
      await api('/api/sentry/stop-all', { method: 'POST' }).catch(() => {});
      toast('Stopped all active Sentry searches');
      renderSentryModal();
    };

    $$('.sen-start-btn', body).forEach((btn) => {
      btn.onclick = async () => {
        const camId = btn.closest('[data-scam]').dataset.scam;
        try {
          const r = await api('/api/sentry/start', {
            method: 'POST',
            body: {
              cameraId: camId,
              pattern: $('#sen-pat', body).value,
              maxDurationSec: Number($('#sen-max', body).value) || 45
            }
          });
          toast(`Sentry started on ${r.cameraName} (${r.physicalMove ? 'PTZ sweep' : 'fixed scan wake'}, ${r.durationSec}s)`);
          renderSentryModal();
        } catch (err) { toast(err.message, 'error'); }
      };
    });

    $$('.sen-stop-btn', body).forEach((btn) => {
      btn.onclick = async () => {
        const camId = btn.closest('[data-scam]').dataset.scam;
        await api('/api/sentry/stop', { method: 'POST', body: { cameraId: camId } }).catch(() => {});
        renderSentryModal();
      };
    });
  }

  // ---------- Verify AI (Multi-Method Verifier + FP Learning + Fast-Load Rotation) Modal ----------
  async function renderVerifierModal() {
    const body = $('#v9-verify-modal-body');
    if (!body) return;
    const [verData, flData] = await Promise.all([
      api('/api/verifier'),
      api('/api/fastload/status')
    ]);
    const cfg = verData.config || {};
    const stats = verData.stats || {};
    const hotspots = verData.hotspots || [];
    const loadEntries = Object.entries(flData.kp2p?.loadStats || {});

    body.innerHTML = `
      <div class="v9-stat-grid">
        <div class="v9-stat"><strong>${stats.totalEvaluated || 0}</strong><span>Evaluated</span></div>
        <div class="v9-stat warn"><strong>${stats.checking || 0}</strong><span>Checking</span></div>
        <div class="v9-stat bad"><strong>${stats.suppressed || 0}</strong><span>Suppressed</span></div>
        <div class="v9-stat good"><strong>${stats.confirmedNotify || 0}</strong><span>Alerts</span></div>
        <div class="v9-stat bad"><strong>${stats.confirmedEmergency || 0}</strong><span>Emergencies</span></div>
        <div class="v9-stat"><strong>${stats.falsePositiveReports || 0}</strong><span>Marked FP</span></div>
      </div>

      <div class="v6-card" style="margin-bottom:10px">
        <h4>Multi-Method Verification Protocol (Stops False Alarms)</h4>
        <div class="v6-grid-2">
          <label class="check-item"><input type="checkbox" id="ver-en"${cfg.enabled !== false ? ' checked' : ''} /> <strong>Enable Multi-Method Verifier</strong></label>
          <label class="check-item"><input type="checkbox" id="ver-mot"${cfg.requireMotionForStatic !== false ? ' checked' : ''} /> Require real movement (ignore static objects)</label>
          <label class="field"><span>Frames Required to Confirm</span><input id="ver-frames" type="number" min="1" max="8" value="${esc(cfg.minFramesToConfirm || 3)}" /></label>
          <label class="field"><span>Emergency Bar (%)</span><input id="ver-emg" type="number" min="50" max="98" value="${Math.round((cfg.minVerifyScoreEmergency || 0.8) * 100)}" /></label>
          <label class="field"><span>Person Min Confidence (%)</span><input id="ver-cp" type="number" min="35" max="95" value="${Math.round((cfg.minConfidencePerson || 0.62) * 100)}" /></label>
          <label class="field"><span>Emergency Cooldown (sec)</span><input id="ver-cd" type="number" min="5" max="300" value="${esc(cfg.emergencyCooldownSec || 30)}" /></label>
        </div>
        <div style="display:flex;justify-content:flex-end">
          <button type="button" class="btn-primary" id="ver-save">Save Verifier Rules</button>
        </div>
      </div>

      <div class="v6-card" style="margin-bottom:10px">
        <h4>Fast-Load &amp; Smart Rotation</h4>
        <div class="v6-grid-2">
          <label class="check-item"><input type="checkbox" id="fl-prewarm"${flData.fastPrewarm !== false ? ' checked' : ''} /> <strong>Lookahead Pre-Warm</strong> (wake next camera early)</label>
          <label class="check-item"><input type="checkbox" id="fl-wait"${flData.waitForFirstFrame !== false ? ' checked' : ''} /> <strong>Wait for First Frame</strong> before countdown</label>
          <label class="check-item" style="grid-column:1/-1"><input type="checkbox" id="fl-autohd"${flData.autoHdOnDetect !== false ? ' checked' : ''} /> <strong>Stay in SD until detection</strong> — switch <em>only</em> the detecting camera to HD while co-viewed cameras stay in SD</label>
          <label class="check-item" style="grid-column:1/-1"><input type="checkbox" id="fl-batt"${flData.batteryAwareRotation !== false ? ' checked' : ''} /> <strong>Battery-Aware Rotation</strong> — lower-battery cameras appear less often (1/2×–1/4×), get shorter dwell time &amp; skip pre-warm</label>
          <label class="field"><span>Pre-Warm Lead Time (sec)</span><input id="fl-lead" type="number" min="4" max="25" value="${esc(flData.prewarmLeadSec || 9)}" /></label>
          <label class="field"><span>Warm Standby Grace (sec)</span><input id="fl-standby" type="number" min="4" max="45" value="${esc(flData.warmStandbySec || 18)}" /></label>
          <label class="field"><span>Max Offline Wait Skip (sec)</span><input id="fl-maxwait" type="number" min="10" max="60" value="${esc(flData.maxWaitLoadSec || 30)}" /></label>
          <div class="meta" style="align-self:center">
            ${loadEntries.length ? loadEntries.map(([k, v]) => `<code>${esc(k)}</code>: avg ${v.avgLoadMs}ms`).join(' · ') : 'Load times populate after live camera switches.'}
          </div>
        </div>
        <div style="display:flex;justify-content:flex-end">
          <button type="button" class="btn-secondary" id="fl-save">Save Fast-Load Settings</button>
        </div>
      </div>

      <div class="v6-card">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <h4 style="margin:0">Learned False-Positive / Real Spots (${hotspots.length})</h4>
          <button type="button" class="btn-ghost" id="ver-reset" style="padding:2px 8px;font-size:.72rem">Reset Memory</button>
        </div>
        <div class="v6-list" style="max-height:150px;margin-top:6px">
          ${hotspots.length ? hotspots.map((h) => `
            <div class="v6-row-item">
              <span class="v9-fp-badge${h.kind === 'confirmed_real' ? ' real' : ''}">${h.kind === 'confirmed_real' ? 'Real' : 'False Spot'}</span>
              <span><strong>${esc(h.cameraId)}</strong> · ${esc(h.category)} (${h.count}×) <span class="meta">${esc(h.note || '')}</span></span>
              <button type="button" class="icon-btn ver-del-fp" data-hid="${esc(h.id)}" style="margin-left:auto">✕</button>
            </div>
          `).join('') : '<div class="meta">Click "False Positive" or "Real ✓" on any detection toast or activity row to teach Auntie!</div>'}
        </div>
      </div>
    `;

    $('#ver-save', body).onclick = async () => {
      try {
        await api('/api/verifier/config', {
          method: 'PUT',
          body: {
            enabled: $('#ver-en', body).checked,
            requireMotionForStatic: $('#ver-mot', body).checked,
            minFramesToConfirm: Number($('#ver-frames', body).value) || 3,
            minVerifyScoreEmergency: (Number($('#ver-emg', body).value) || 80) / 100,
            minConfidencePerson: (Number($('#ver-cp', body).value) || 62) / 100,
            emergencyCooldownSec: Number($('#ver-cd', body).value) || 30
          }
        });
        toast('Saved multi-method verification rules');
      } catch (err) { toast(err.message, 'error'); }
    };

    $('#fl-save', body).onclick = async () => {
      try {
        const autoHdOnDetect = $('#fl-autohd', body).checked;
        const batteryAwareRotation = $('#fl-batt', body).checked;
        await api('/api/settings', {
          method: 'PUT',
          body: {
            slideshow: {
              fastPrewarm: $('#fl-prewarm', body).checked,
              waitForFirstFrame: $('#fl-wait', body).checked,
              prewarmLeadSec: Number($('#fl-lead', body).value) || 9,
              warmStandbySec: Number($('#fl-standby', body).value) || 18,
              maxWaitLoadSec: Number($('#fl-maxwait', body).value) || 30,
              autoHdOnDetect,
              batteryAwareRotation
            }
          }
        });
        const st = window.EseeBridge?.getState?.();
        if (st?.slideshow) {
          st.slideshow.fastPrewarm = $('#fl-prewarm', body).checked;
          st.slideshow.waitForFirstFrame = $('#fl-wait', body).checked;
          st.slideshow.prewarmLeadSec = Number($('#fl-lead', body).value) || 9;
          st.slideshow.warmStandbySec = Number($('#fl-standby', body).value) || 18;
          st.slideshow.maxWaitLoadSec = Number($('#fl-maxwait', body).value) || 30;
          st.slideshow.autoHdOnDetect = autoHdOnDetect;
          st.slideshow.batteryAwareRotation = batteryAwareRotation;
        }
        toast('Saved Fast-Load, SD→HD & Battery Rotation settings');
      } catch (err) { toast(err.message, 'error'); }
    };

    $('#ver-reset', body).onclick = async () => {
      if (!confirm('Clear all learned false-positive spots and stats?')) return;
      await api('/api/verifier/reset', { method: 'POST' }).catch(() => {});
      renderVerifierModal();
    };

    $$('.ver-del-fp', body).forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/verifier/hotspots/${encodeURIComponent(btn.dataset.hid)}`, { method: 'DELETE' }).catch(() => {});
        renderVerifierModal();
      };
    });
  }

  // ---------- Privacy-Scrubbed Bug Report Modal ----------
  async function renderBugModal() {
    const body = $('#v9-bug-modal-body');
    if (!body) return;
    let screenshotDataUrl = null;
    body.innerHTML = `
      <div style="margin-bottom:8px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px">
        <span class="v9-privacy-pill">🛡 Auto-scrubs passwords, keys, Hub IP, EseeID &amp; GPS</span>
        <span class="meta">${v9.clientErrors.length} recent browser error(s) captured</span>
      </div>
      <div class="v6-grid-2" style="margin-bottom:8px">
        <label class="field"><span>Category</span>
          <select id="bug-cat">
            <option value="false_alarm">False Alarms / AI Detection</option>
            <option value="slow_load">Slow Camera Loading / Rotation</option>
            <option value="stream">Video Stream / KP2P / Audio</option>
            <option value="map">Property Map / Weather / Sentry</option>
            <option value="general">Other / General Bug</option>
          </select>
        </label>
        <label class="field"><span>Short Title</span><input id="bug-title" type="text" placeholder="e.g. Back Gate slow to wake on rotate" /></label>
      </div>
      <label class="field" style="margin-bottom:8px"><span>What happened?</span><textarea id="bug-note" rows="3" placeholder="Tell Auntie what you saw and what you expected..."></textarea></label>
      <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px">
        <label class="btn-secondary" style="cursor:pointer;margin:0;padding:4px 10px;font-size:.76rem">Attach Screenshot<input type="file" accept="image/*" id="bug-file" hidden /></label>
        <span id="bug-file-lbl" class="meta">Optional</span>
        <button type="button" class="btn-secondary" id="bug-preview-btn" style="margin-left:auto">Preview Scrubbed Report</button>
        <button type="button" class="btn-primary" id="bug-save-btn">Save Locally</button>
      </div>
      <pre class="v9-bug-preview" id="bug-preview-box">Click "Preview Scrubbed Report" or "Save Locally" to inspect the privacy-safe report.</pre>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:8px;flex-wrap:wrap">
        <button type="button" class="btn-secondary" id="bug-copy-btn">Copy Summary</button>
        <a class="btn-primary" id="bug-gh-link" href="https://github.com/quinineclint-ui/aunties-eyes/issues/new" target="_blank" rel="noopener" style="text-decoration:none;display:inline-flex;align-items:center;padding:6px 12px">Open GitHub Issue Draft ↗</a>
      </div>
    `;

    $('#bug-file', body).onchange = (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => {
        screenshotDataUrl = r.result;
        $('#bug-file-lbl', body).textContent = f.name;
      };
      r.readAsDataURL(f);
    };

    const payload = () => {
      const st = window.EseeBridge?.getState?.();
      return {
        category: $('#bug-cat', body).value,
        title: $('#bug-title', body).value.trim() || `Bug Report (${$('#bug-cat', body).value})`,
        note: $('#bug-note', body).value.trim(),
        screenshotDataUrl,
        clientInfo: {
          userAgent: navigator.userAgent,
          layout: st?.layout || '',
          viewport: `${window.innerWidth}x${window.innerHeight}`,
          liveAiOn: localStorage.getItem('esee_live_ai') === '1',
          recentErrors: v9.clientErrors
        }
      };
    };

    const applyBundle = (bundle) => {
      v9.lastBugBundle = bundle;
      $('#bug-preview-box', body).textContent = bundle.markdown;
      $('#bug-gh-link', body).href = bundle.githubIssueUrl;
    };

    $('#bug-preview-btn', body).onclick = async () => {
      try { applyBundle(await api('/api/bug-reports/preview', { method: 'POST', body: payload() })); }
      catch (err) { toast(err.message, 'error'); }
    };

    $('#bug-save-btn', body).onclick = async () => {
      try {
        const b = await api('/api/bug-reports', { method: 'POST', body: payload() });
        applyBundle(b);
        toast(`Saved scrubbed bug report to data/bug-reports/${b.summary.id}.md`);
      } catch (err) { toast(err.message, 'error'); }
    };

    $('#bug-copy-btn', body).onclick = async () => {
      try {
        if (!v9.lastBugBundle) applyBundle(await api('/api/bug-reports/preview', { method: 'POST', body: payload() }));
        await navigator.clipboard.writeText(v9.lastBugBundle.markdown);
        toast('Copied scrubbed bug summary to clipboard!');
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  // ---------- One-Click False Positive / Real Feedback Toast on Live Detections ----------
  function showFeedbackBar(evt, verification) {
    if (!evt?.cameraId || verification?.verdict === 'suppressed') return;
    let host = $('#v9-fb-toast');
    if (!host) {
      host = document.createElement('div');
      host.id = 'v9-fb-toast';
      host.style.cssText = 'position:fixed;bottom:48px;right:14px;z-index:900;background:rgba(10,16,26,0.95);border:1px solid rgba(148,163,184,0.35);border-radius:10px;padding:8px 10px;font-size:.76rem;color:#e2e8f0;max-width:340px;box-shadow:0 8px 24px rgba(0,0,0,0.45)';
      document.body.appendChild(host);
    }
    let inner = host.querySelector('.v9-fb-inner');
    if (!inner) {
      inner = document.createElement('div');
      inner.className = 'v9-fb-inner';
      host.appendChild(inner);
    }
    const vLabel = verification?.verdict === 'checking'
      ? `Checking (${verification.framesSeen || 1} frame)`
      : (verification?.verdict === 'full_alarm' ? 'EMERGENCY' : 'Verified Alert');
    inner.innerHTML = `
      <div style="display:flex;justify-content:space-between;gap:8px;align-items:center">
        <strong>${esc(vLabel)} · ${esc(evt.cameraName || 'Camera')}</strong>
        <button type="button" id="v9-fb-x" style="background:none;border:none;color:#94a3b8;cursor:pointer">✕</button>
      </div>
      <div style="color:#94a3b8;font-size:.7rem;margin:2px 0 6px">${esc(evt.label || evt.category)}${verification?.score != null ? ` · ${Math.round(verification.score * 100)}% score` : ''}</div>
      <div class="v9-verify-bar" style="margin-left:0">
        <button type="button" class="fp" id="v9-fb-fp">False Positive</button>
        <button type="button" class="ok" id="v9-fb-ok">Real ✓</button>
      </div>
    `;
    host.hidden = false;
    $('#v9-fb-x', host).onclick = () => { host.hidden = true; };
    const sendFb = async (kind) => {
      await api('/api/verifier/feedback', {
        method: 'POST',
        body: { cameraId: evt.cameraId, category: evt.category || 'person', bbox: evt.bbox || null, kind }
      }).catch(() => {});
      toast(kind === 'false_positive' ? 'Learned! Auntie will filter false positives at this spot.' : 'Confirmed real detection — thanks, Nephew!');
      host.hidden = true;
    };
    $('#v9-fb-fp', host).onclick = () => sendFb('false_positive');
    $('#v9-fb-ok', host).onclick = () => sendFb('confirmed_real');
    clearTimeout(host._t);
    host._t = setTimeout(() => { host.hidden = true; }, 12000);
  }

  function connectSse() {
    if (v9.sse) return;
    try {
      const es = new EventSource('/api/stream/events');
      es.addEventListener('sentry_search', (ev) => {
        try {
          const d = JSON.parse(ev.data);
          if (!d?.cameraId) return;
          if (d.active) v9.activeSentry.set(d.cameraId, d);
          else v9.activeSentry.delete(d.cameraId);
          updateSentryTileBadge(d);
          renderSentryMapLayer();
        } catch { /* ignore */ }
      });
      es.addEventListener('detection', (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg?.event && msg?.verification && msg.verification.verdict !== 'suppressed') {
            showFeedbackBar(msg.event, msg.verification);
          }
        } catch { /* ignore */ }
      });
      v9.sse = es;
    } catch { /* ignore */ }
  }

  function init() {
    ensureModal('v9-sentry-modal', 'Sentry Search Mode', 'Lost-target search sweeps for PTZ cameras & live wake/scan cones for fixed JA-D300 cameras.');
    ensureModal('v9-verify-modal', 'Verify AI & Fast-Load', 'Multi-method false-positive defense, learned hotspots, and rotation pre-warming speed controls.');
    ensureModal('v9-bug-modal', 'Report a Bug', 'Privacy-scrubbed diagnostics bundle — saves locally or drafts a GitHub issue for your review.');

    const strip = $('#v7-caption-strip');
    if (strip && !$('#btn-v9-sentry')) {
      const senBtn = document.createElement('button');
      senBtn.type = 'button'; senBtn.className = 'v7-cc-btn'; senBtn.id = 'btn-v9-sentry';
      senBtn.textContent = 'Sentry';
      senBtn.title = 'Sentry Search Mode (lost-target sweep)';
      senBtn.onclick = () => { $('#v9-sentry-modal').hidden = false; renderSentryModal(); };

      const verBtn = document.createElement('button');
      verBtn.type = 'button'; verBtn.className = 'v7-cc-btn'; verBtn.id = 'btn-v9-verify';
      verBtn.textContent = 'Verify AI';
      verBtn.title = 'False-positive learning, multi-method verification & fast-load rotation';
      verBtn.onclick = () => { $('#v9-verify-modal').hidden = false; renderVerifierModal(); };

      const bugBtn = document.createElement('button');
      bugBtn.type = 'button'; bugBtn.className = 'v7-cc-btn'; bugBtn.id = 'btn-v9-bug';
      bugBtn.textContent = 'Report Bug';
      bugBtn.title = 'Generate a privacy-scrubbed bug report';
      bugBtn.onclick = () => { $('#v9-bug-modal').hidden = false; renderBugModal(); };

      strip.appendChild(senBtn);
      strip.appendChild(verBtn);
      strip.appendChild(bugBtn);
    }

    connectSse();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(init, 280));
  } else {
    setTimeout(init, 280);
  }
})();
