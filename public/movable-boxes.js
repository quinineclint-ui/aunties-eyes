/* Auntie's Eyes v7.3.2 — Movable, Resizable & Customizable Floating / Comms Boxes */
(() => {
  'use strict';

  const STORAGE_KEY = 'ae_movable_boxes_v1';
  const $ = (sel, root = document) => root.querySelector(sel);

  const BOX_DEFS = [
    { id: 'talkbox-panel', label: 'Talkbox & Comms', handleSel: '.tb-head', minW: 230, minH: 120, fixed: true },
    { id: 'soundboard-panel', label: 'Soundboard & Audio I/O', handleSel: '.tb-head', minW: 260, minH: 180, fixed: true },
    { id: 'map-info-packet', label: 'Map Info Packet', handleSel: '.mip-head', minW: 200, minH: 90, fixed: false },
    { id: 'v9-fb-toast', label: 'Detection Feedback', handleSel: '.ae-min-keep', minW: 210, minH: 60, fixed: true },
    { id: 'toast-stack', label: 'Alert Toasts', handleSel: '.ae-movable-toast-bar', minW: 200, minH: 40, fixed: true, noResize: true }
  ];

  function loadLayout() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      return raw && typeof raw === 'object' ? raw : {};
    } catch {
      return {};
    }
  }

  function saveLayout(all) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(all)); } catch { /* ignore */ }
  }

  function getBoxCfg(id) {
    const all = loadLayout();
    return {
      left: null,
      top: null,
      width: null,
      height: null,
      opacity: 100,
      scale: 100,
      compact: false,
      minimized: false,
      locked: false,
      snapEdges: true,
      ...(all[id] || {})
    };
  }

  function setBoxCfg(id, patch) {
    const all = loadLayout();
    all[id] = { ...getBoxCfg(id), ...patch };
    saveLayout(all);
    return all[id];
  }

  function resetBoxCfg(id) {
    const all = loadLayout();
    delete all[id];
    saveLayout(all);
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function clampPosition(el, left, top, isFixed) {
    const parent = isFixed ? { width: window.innerWidth, height: window.innerHeight } : (el.offsetParent?.getBoundingClientRect() || { width: window.innerWidth, height: window.innerHeight });
    const rect = el.getBoundingClientRect();
    const maxL = Math.max(4, parent.width - Math.min(rect.width || 240, parent.width - 8) - 4);
    const maxT = Math.max(4, parent.height - Math.min(rect.height || 48, parent.height - 8) - 4);
    return {
      left: Math.round(Math.max(4, Math.min(maxL, left))),
      top: Math.round(Math.max(4, Math.min(maxT, top)))
    };
  }

  function applyBoxStyles(el, def, cfg) {
    if (!el) return;
    if (cfg.left !== null && cfg.top !== null) {
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      const c = clampPosition(el, cfg.left, cfg.top, def.fixed);
      el.style.left = `${c.left}px`;
      el.style.top = `${c.top}px`;
    } else {
      el.style.left = '';
      el.style.top = '';
      el.style.right = '';
      el.style.bottom = '';
    }
    if (cfg.width) el.style.width = `${Math.max(def.minW, Math.min(window.innerWidth - 16, cfg.width))}px`;
    else el.style.width = '';
    if (cfg.height && !cfg.minimized) el.style.height = `${Math.max(def.minH, Math.min(window.innerHeight - 24, cfg.height))}px`;
    else el.style.height = '';

    const op = Math.max(35, Math.min(100, Number(cfg.opacity) || 100));
    el.style.opacity = op < 100 ? String(op / 100) : '';

    const sc = Math.max(80, Math.min(125, Number(cfg.scale) || 100));
    if (sc !== 100) {
      el.style.transformOrigin = 'top left';
      el.style.transform = `scale(${sc / 100})`;
    } else {
      el.style.transform = '';
      el.style.transformOrigin = '';
    }

    el.classList.toggle('ae-box-compact', Boolean(cfg.compact));
    el.classList.toggle('ae-box-minimized', Boolean(cfg.minimized));
    el.classList.toggle('ae-box-locked', Boolean(cfg.locked));

    const minBtn = el.querySelector('.ae-btn-min');
    if (minBtn) minBtn.textContent = cfg.minimized ? '+' : '–';
    const lockBtn = el.querySelector('.ae-btn-lock');
    if (lockBtn) {
      lockBtn.classList.toggle('active', Boolean(cfg.locked));
      lockBtn.title = cfg.locked ? 'Unlock position' : 'Lock position';
      lockBtn.textContent = cfg.locked ? '🔒' : '🔓';
    }
  }

  function snapToCorner(el, def, corner) {
    const parent = def.fixed ? { width: window.innerWidth, height: window.innerHeight } : (el.offsetParent?.getBoundingClientRect() || { width: window.innerWidth, height: window.innerHeight });
    const rect = el.getBoundingClientRect();
    const w = rect.width || 300;
    const h = rect.height || 180;
    const pad = 14;
    const topSafe = def.fixed ? 62 : 10;
    let left = pad, top = topSafe;
    if (corner === 'tr') { left = parent.width - w - pad; top = topSafe; }
    if (corner === 'bl') { left = pad; top = parent.height - h - pad; }
    if (corner === 'br') { left = parent.width - w - pad; top = parent.height - h - pad; }
    const clamped = clampPosition(el, left, top, def.fixed);
    applyBoxStyles(el, def, setBoxCfg(def.id, clamped));
  }

  function enhanceBox(def) {
    const el = document.getElementById(def.id);
    if (!el || el.dataset.aeEnhanced === '1') return;
    el.dataset.aeEnhanced = '1';

    // Ensure feedback toast & toast-stack have explicit drag headers
    if (def.id === 'v9-fb-toast' && !el.querySelector('.ae-min-keep')) {
      const bar = document.createElement('div');
      bar.className = 'ae-min-keep';
      bar.style.cssText = 'display:flex;align-items:center;gap:6px;margin-bottom:4px;font-size:.66rem;text-transform:uppercase;color:#94a3b8;font-weight:700;letter-spacing:.04em';
      bar.innerHTML = '<span>⋮⋮ Detection</span>';
      el.prepend(bar);
    }
    if (def.id === 'toast-stack' && !el.querySelector('.ae-movable-toast-bar')) {
      const bar = document.createElement('div');
      bar.className = 'ae-movable-toast-bar';
      bar.innerHTML = '<span>⋮⋮ Alerts</span>';
      el.prepend(bar);
    }

    const handle = el.querySelector(def.handleSel) || el;
    handle.classList.add('ae-drag-handle');
    if (!handle.title) handle.title = `Drag to move ${def.label}`;

    // Control buttons strip inside handle
    let ctrl = el.querySelector('.ae-box-controls');
    if (!ctrl) {
      ctrl = document.createElement('span');
      ctrl.className = 'ae-box-controls';
      ctrl.innerHTML = `
        <button type="button" class="ae-box-btn ae-btn-min" title="Minimize / Expand">–</button>
        <button type="button" class="ae-box-btn ae-btn-lock" title="Lock position">🔓</button>
        <button type="button" class="ae-box-btn ae-btn-gear" title="Customize box">⚙</button>
      `;
      // Put before existing close button if present so close stays on the far right
      const closeBtn = handle.querySelector('.mip-close, #tb-close-btn, #v9-fb-x');
      if (closeBtn) handle.insertBefore(ctrl, closeBtn);
      else handle.appendChild(ctrl);
    }

    // Inline customization popover
    let pop = el.querySelector('.ae-box-popover');
    if (!pop) {
      pop = document.createElement('div');
      pop.className = 'ae-box-popover';
      pop.hidden = true;
      const c = getBoxCfg(def.id);
      pop.innerHTML = `
        <div class="ae-pop-row"><span>Opacity</span><input type="range" class="ae-opt-opacity" min="35" max="100" value="${c.opacity}" /></div>
        <div class="ae-pop-row"><span>Size / Scale</span><input type="range" class="ae-opt-scale" min="80" max="125" value="${c.scale}" /></div>
        <div class="ae-pop-row">
          <label class="check-item" style="font-size:.7rem"><input type="checkbox" class="ae-opt-compact"${c.compact ? ' checked' : ''} /> Compact</label>
          <label class="check-item" style="font-size:.7rem"><input type="checkbox" class="ae-opt-snap"${c.snapEdges !== false ? ' checked' : ''} /> Snap edges</label>
        </div>
        <div class="ae-corner-row">
          <span style="margin-right:auto;color:#94a3b8">Dock:</span>
          <button type="button" data-corner="tl" title="Top Left">↖</button>
          <button type="button" data-corner="tr" title="Top Right">↗</button>
          <button type="button" data-corner="bl" title="Bottom Left">↙</button>
          <button type="button" data-corner="br" title="Bottom Right">↘</button>
          <button type="button" class="ae-opt-reset" title="Reset box">Reset</button>
        </div>
      `;
      handle.insertAdjacentElement('afterend', pop);

      pop.querySelector('.ae-opt-opacity').oninput = (e) => applyBoxStyles(el, def, setBoxCfg(def.id, { opacity: Number(e.target.value) }));
      pop.querySelector('.ae-opt-scale').oninput = (e) => applyBoxStyles(el, def, setBoxCfg(def.id, { scale: Number(e.target.value) }));
      pop.querySelector('.ae-opt-compact').onchange = (e) => applyBoxStyles(el, def, setBoxCfg(def.id, { compact: e.target.checked }));
      pop.querySelector('.ae-opt-snap').onchange = (e) => setBoxCfg(def.id, { snapEdges: e.target.checked });
      pop.querySelectorAll('[data-corner]').forEach((b) => {
        b.onclick = () => snapToCorner(el, def, b.dataset.corner);
      });
      pop.querySelector('.ae-opt-reset').onclick = () => {
        resetBoxCfg(def.id);
        applyBoxStyles(el, def, getBoxCfg(def.id));
        pop.hidden = true;
      };
    }

    ctrl.querySelector('.ae-btn-min').onclick = (e) => {
      e.stopPropagation();
      const cur = getBoxCfg(def.id);
      applyBoxStyles(el, def, setBoxCfg(def.id, { minimized: !cur.minimized }));
    };
    ctrl.querySelector('.ae-btn-lock').onclick = (e) => {
      e.stopPropagation();
      const cur = getBoxCfg(def.id);
      applyBoxStyles(el, def, setBoxCfg(def.id, { locked: !cur.locked }));
    };
    ctrl.querySelector('.ae-btn-gear').onclick = (e) => {
      e.stopPropagation();
      pop.hidden = !pop.hidden;
    };

    // Resize grip
    if (!def.noResize && !el.querySelector('.ae-resize-grip')) {
      const grip = document.createElement('div');
      grip.className = 'ae-resize-grip';
      grip.title = 'Drag corner to resize';
      el.appendChild(grip);

      grip.addEventListener('pointerdown', (e) => {
        if (getBoxCfg(def.id).locked) return;
        e.preventDefault();
        e.stopPropagation();
        grip.setPointerCapture(e.pointerId);
        const startX = e.clientX, startY = e.clientY;
        const rect = el.getBoundingClientRect();
        const startW = rect.width, startH = rect.height;
        const onMove = (ev) => {
          const nw = Math.max(def.minW, Math.min(window.innerWidth - 16, startW + (ev.clientX - startX)));
          const nh = Math.max(def.minH, Math.min(window.innerHeight - 24, startH + (ev.clientY - startY)));
          el.style.width = `${Math.round(nw)}px`;
          el.style.height = `${Math.round(nh)}px`;
        };
        const onUp = () => {
          grip.removeEventListener('pointermove', onMove);
          grip.removeEventListener('pointerup', onUp);
          const r = el.getBoundingClientRect();
          setBoxCfg(def.id, { width: Math.round(r.width), height: Math.round(r.height) });
        };
        grip.addEventListener('pointermove', onMove);
        grip.addEventListener('pointerup', onUp);
      });
    }

    // Drag behavior (mouse & touch via Pointer Events)
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (e.target.closest('button, input, select, textarea, a, label')) return;
      const cfg = getBoxCfg(def.id);
      if (cfg.locked) return;
      e.preventDefault();

      const startX = e.clientX, startY = e.clientY;
      const rect = el.getBoundingClientRect();
      const parentRect = def.fixed ? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight } : (el.offsetParent?.getBoundingClientRect() || { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight });
      const origLeft = rect.left - parentRect.left;
      const origTop = rect.top - parentRect.top;

      el.classList.add('ae-box-dragging');
      handle.setPointerCapture(e.pointerId);

      const onMove = (ev) => {
        let nl = origLeft + (ev.clientX - startX);
        let nt = origTop + (ev.clientY - startY);
        const c = clampPosition(el, nl, nt, def.fixed);
        nl = c.left; nt = c.top;
        if (cfg.snapEdges !== false) {
          const snap = 16;
          if (nl < snap) nl = 8;
          if (nt < snap) nt = 8;
          if (parentRect.width - (nl + rect.width) < snap) nl = Math.max(8, parentRect.width - rect.width - 8);
          if (parentRect.height - (nt + rect.height) < snap) nt = Math.max(8, parentRect.height - rect.height - 8);
        }
        el.style.right = 'auto';
        el.style.bottom = 'auto';
        el.style.left = `${Math.round(nl)}px`;
        el.style.top = `${Math.round(nt)}px`;
      };

      const onUp = () => {
        el.classList.remove('ae-box-dragging');
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onUp);
        const r = el.getBoundingClientRect();
        const pr = def.fixed ? { left: 0, top: 0 } : (el.offsetParent?.getBoundingClientRect() || { left: 0, top: 0 });
        setBoxCfg(def.id, { left: Math.round(r.left - pr.left), top: Math.round(r.top - pr.top) });
      };

      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp);
    });

    applyBoxStyles(el, def, getBoxCfg(def.id));
  }

  // ---------- Customize Boxes Manager Modal ----------
  function ensureManagerModal() {
    let el = document.getElementById('ae-boxes-modal');
    if (el) return el;
    el = document.createElement('div');
    el.className = 'modal-backdrop';
    el.id = 'ae-boxes-modal';
    el.hidden = true;
    el.innerHTML = `
      <div class="modal-dialog" role="dialog" aria-modal="true" style="max-width:620px">
        <div class="modal-head">
          <div>
            <h2>Customize Floating Boxes</h2>
            <p>Drag any box's top bar to move it, drag the ◢ corner to resize, or tune opacity &amp; size below.</p>
          </div>
          <button class="icon-btn" type="button" id="ae-boxes-close" aria-label="Close">✕</button>
        </div>
        <div class="modal-body" id="ae-boxes-modal-body"></div>
      </div>
    `;
    document.body.appendChild(el);
    el.addEventListener('click', (e) => {
      if (e.target === el || e.target.closest('#ae-boxes-close')) el.hidden = true;
    });
    return el;
  }

  function renderManagerModal() {
    const body = $('#ae-boxes-modal-body');
    if (!body) return;
    body.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:10px">
        ${BOX_DEFS.map((def) => {
          const c = getBoxCfg(def.id);
          return `
            <div class="ae-box-mgr-card" data-mid="${esc(def.id)}">
              <strong style="min-width:135px">${esc(def.label)}</strong>
              <label style="font-size:.7rem;display:flex;align-items:center;gap:4px">Opacity <input type="range" class="bm-op" min="35" max="100" value="${c.opacity}" style="width:70px" /></label>
              <label style="font-size:.7rem;display:flex;align-items:center;gap:4px">Scale <input type="range" class="bm-sc" min="80" max="125" value="${c.scale}" style="width:64px" /></label>
              <label class="check-item" style="font-size:.7rem"><input type="checkbox" class="bm-lock"${c.locked ? ' checked' : ''} /> Lock</label>
              <label class="check-item" style="font-size:.7rem"><input type="checkbox" class="bm-cmp"${c.compact ? ' checked' : ''} /> Compact</label>
              <button type="button" class="btn-ghost bm-rst" style="margin-left:auto;padding:2px 7px;font-size:.7rem">Reset</button>
            </div>
          `;
        }).join('')}
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
        <span class="meta">Layouts save automatically in this browser.</span>
        <div style="display:flex;gap:8px">
          <button type="button" class="btn-secondary" id="bm-open-comms">Open Talkbox</button>
          <button type="button" class="btn-primary" id="bm-reset-all">Reset All Boxes</button>
        </div>
      </div>
    `;

    body.querySelectorAll('[data-mid]').forEach((row) => {
      const def = BOX_DEFS.find((d) => d.id === row.dataset.mid);
      const getEl = () => document.getElementById(def.id);
      row.querySelector('.bm-op').oninput = (e) => applyBoxStyles(getEl(), def, setBoxCfg(def.id, { opacity: Number(e.target.value) }));
      row.querySelector('.bm-sc').oninput = (e) => applyBoxStyles(getEl(), def, setBoxCfg(def.id, { scale: Number(e.target.value) }));
      row.querySelector('.bm-lock').onchange = (e) => applyBoxStyles(getEl(), def, setBoxCfg(def.id, { locked: e.target.checked }));
      row.querySelector('.bm-cmp').onchange = (e) => applyBoxStyles(getEl(), def, setBoxCfg(def.id, { compact: e.target.checked }));
      row.querySelector('.bm-rst').onclick = () => {
        resetBoxCfg(def.id);
        applyBoxStyles(getEl(), def, getBoxCfg(def.id));
        renderManagerModal();
      };
    });

    $('#bm-open-comms', body).onclick = () => {
      const tb = $('#talkbox-panel');
      if (tb) {
        tb.hidden = false;
        enhanceBox(BOX_DEFS[0]);
      }
      $('#ae-boxes-modal').hidden = true;
    };
    $('#bm-reset-all', body).onclick = () => {
      localStorage.removeItem(STORAGE_KEY);
      BOX_DEFS.forEach((def) => applyBoxStyles(document.getElementById(def.id), def, getBoxCfg(def.id)));
      renderManagerModal();
    };
  }

  function scanAndEnhance() {
    BOX_DEFS.forEach((def) => enhanceBox(def));
  }

  function init() {
    ensureManagerModal();
    scanAndEnhance();
    setTimeout(scanAndEnhance, 1200);

    // Watch for dynamically created floating boxes (e.g. #v9-fb-toast)
    const obs = new MutationObserver(() => scanAndEnhance());
    obs.observe(document.body, { childList: true, subtree: false });

    // Re-clamp on window resize so boxes never hide off-screen
    window.addEventListener('resize', () => {
      BOX_DEFS.forEach((def) => {
        const el = document.getElementById(def.id);
        if (el && !el.hidden) applyBoxStyles(el, def, getBoxCfg(def.id));
      });
    });

    const strip = $('#v7-caption-strip');
    if (strip && !$('#btn-v10-boxes')) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'v7-cc-btn';
      btn.id = 'btn-v10-boxes';
      btn.textContent = 'Boxes';
      btn.title = 'Move, resize, lock & customize floating comms boxes';
      btn.onclick = () => {
        $('#ae-boxes-modal').hidden = false;
        renderManagerModal();
      };
      strip.appendChild(btn);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(init, 320));
  } else {
    setTimeout(init, 320);
  }
})();
