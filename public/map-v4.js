/* EseeView v4 — Side-by-Side Live Overhead Property Map, Active LoS Cones & Emergency All-Live Mode */
(() => {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const MAP_W = 1000;
  const MAP_H = 750;

  const $ = (sel, root = document) => root.querySelector(sel);
  const el = (tag, attrs = {}, parent = null) => {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, String(v));
    }
    if (parent) parent.appendChild(node);
    return node;
  };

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

  function toast(msg, type = 'info') {
    if (window.EseeBridge?.toast) return window.EseeBridge.toast(msg, type);
    console.log(`[map] ${msg}`);
  }

  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  const STATUS_META = {
    ok: { label: 'All Clear', color: '#10b981', badge: '' },
    watch: { label: 'Watch / Caution', color: '#eab308', badge: '!' },
    medical: { label: 'Medical / Sick', color: '#f59e0b', badge: '+' },
    danger: { label: 'Danger / Alert', color: '#ef4444', badge: '!' },
    restricted: { label: 'Restricted', color: '#ef4444', badge: '✕' },
    sls: { label: 'SLS (Experimental)', color: '#a855f7', badge: '✦' }
  };

  function formatShortTime(iso) {
    if (!iso) return '—';
    const sec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
    if (sec < 60) return `${sec}s ago`;
    if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
    if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
    return new Date(iso).toLocaleDateString();
  }

  const mState = {
    map: null,
    objects: [],
    cameras: [],
    identities: [],
    selectedCameraId: null,
    activeObjectId: null,
    packetEditing: false,
    autoShownKeys: new Set(),
    layout: 'focus',
    mapVisible: true,
    inspectorVisible: false,
    editMode: false,
    dragging: null, // { type: 'cam'|'aim', camId }
    emergency: { active: false, previousBatteryMode: 'eco' },
    previousLayout: 'focus',
    cal: {
      camId: null,
      srcPts: [],
      dstPts: [],
      nextSide: 'src'
    },
    sse: null,
    env: null,
    envTimer: null,
    fadeTimer: null
  };

  function conePath(cx, cy, headingDeg, fovDeg, rangePx) {
    const hRad = (headingDeg * Math.PI) / 180;
    const half = ((fovDeg / 2) * Math.PI) / 180;
    const a1 = hRad - half;
    const a2 = hRad + half;
    const x1 = cx + Math.cos(a1) * rangePx;
    const y1 = cy + Math.sin(a1) * rangePx;
    const x2 = cx + Math.cos(a2) * rangePx;
    const y2 = cy + Math.sin(a2) * rangePx;
    const largeArc = fovDeg > 180 ? 1 : 0;
    return `M ${cx.toFixed(1)} ${cy.toFixed(1)} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${rangePx.toFixed(1)} ${rangePx.toFixed(1)} 0 ${largeArc} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z`;
  }

  function drawBlueprintGrid(svg, hasBg) {
    if (hasBg) return;
    const gridGroup = el('g', { opacity: '0.55' }, svg);
    // Subtle lot grid
    for (let x = 50; x < MAP_W; x += 50) {
      el('line', {
        x1: x, y1: 0, x2: x, y2: MAP_H,
        stroke: x % 200 === 0 ? 'rgba(52,211,153,0.16)' : 'rgba(148,163,184,0.08)',
        'stroke-width': x % 200 === 0 ? '1.2' : '0.8'
      }, gridGroup);
    }
    for (let y = 50; y < MAP_H; y += 50) {
      el('line', {
        x1: 0, y1: y, x2: MAP_W, y2: y,
        stroke: y % 200 === 0 ? 'rgba(52,211,153,0.16)' : 'rgba(148,163,184,0.08)',
        'stroke-width': y % 200 === 0 ? '1.2' : '0.8'
      }, gridGroup);
    }
    // Sample property lot boundary & house footprint (clean blueprint until user uploads survey)
    el('rect', {
      x: 110, y: 70, width: 780, height: 610, rx: 14,
      fill: 'rgba(16,185,129,0.025)',
      stroke: 'rgba(52,211,153,0.28)',
      'stroke-width': '2',
      'stroke-dasharray': '10 6'
    }, gridGroup);
    const lblLot = el('text', {
      x: 126, y: 94, fill: 'rgba(148,163,184,0.55)',
      'font-size': '14', 'font-family': 'JetBrains Mono, monospace'
    }, gridGroup);
    lblLot.textContent = `LOT BLUEPRINT · ${mState.map?.lotWidthFt || 120}ft × ${mState.map?.lotHeightFt || 90}ft (upload survey or aerial image)`;

    // Driveway hint
    el('rect', {
      x: 375, y: 70, width: 120, height: 225, rx: 4,
      fill: 'rgba(148,163,184,0.07)',
      stroke: 'rgba(148,163,184,0.18)',
      'stroke-width': '1.2'
    }, gridGroup);
    // Main house footprint
    el('rect', {
      x: 340, y: 295, width: 320, height: 155, rx: 8,
      fill: 'rgba(30,41,59,0.85)',
      stroke: 'rgba(148,163,184,0.42)',
      'stroke-width': '2'
    }, gridGroup);
    const lblHouse = el('text', {
      x: 500, y: 378, 'text-anchor': 'middle',
      fill: 'rgba(203,213,225,0.65)', 'font-size': '18', 'font-weight': '600',
      'letter-spacing': '0.14em'
    }, gridGroup);
    lblHouse.textContent = 'HOUSE';

    // Compass N arrow
    const c = el('g', { transform: 'translate(935, 62)' }, gridGroup);
    el('circle', { cx: 0, cy: 0, r: 22, fill: 'rgba(15,23,42,0.75)', stroke: 'rgba(148,163,184,0.3)' }, c);
    el('polygon', { points: '0,-15 5,3 0,-1 -5,3', fill: '#34d399' }, c);
    const nt = el('text', { x: 0, y: 16, 'text-anchor': 'middle', fill: '#cbd5e1', 'font-size': '10', 'font-weight': '700' }, c);
    nt.textContent = 'N';
  }

  function objectColor(obj) {
    if (obj.statusTag === 'sls') return '#a855f7';
    if (obj.statusTag === 'danger' || obj.statusTag === 'restricted' || obj.alertTier === 'alert' || obj.action === 'full_alarm') return '#ef4444';
    if (obj.statusTag === 'medical') return '#f59e0b';
    if (obj.statusTag === 'watch') return '#eab308';
    if (obj.category === 'pet') return '#2dd4bf';
    if (obj.category === 'vehicle') return '#60a5fa';
    return '#10b981';
  }

  function drawObjectIcon(g, obj, defs) {
    const color = objectColor(obj);
    const sMeta = STATUS_META[obj.statusTag] || STATUS_META.ok;
    const isFlagged = ['danger', 'restricted', 'medical', 'watch', 'sls'].includes(obj.statusTag);
    const isAlert = ['danger', 'restricted', 'medical', 'watch'].includes(obj.statusTag) || obj.alertTier === 'alert' || obj.action === 'full_alarm';
    const hasThumb = Boolean(obj.thumbnailUrl);
    const radius = hasThumb ? 18 : 14;

    if (isAlert || mState.emergency.active) {
      el('circle', {
        class: 'map-obj-pulse',
        cx: 0, cy: 0, r: radius + 2,
        stroke: color
      }, g);
    }

    el('circle', {
      cx: 0, cy: 0, r: radius,
      fill: '#0f172a',
      stroke: color,
      'stroke-width': hasThumb ? '2.8' : '2.6'
    }, g);

    if (hasThumb && defs) {
      const clipId = `obj-clip-${String(obj.id || 'x').replace(/[^a-zA-Z0-9_-]/g, '')}`;
      const cp = el('clipPath', { id: clipId }, defs);
      el('circle', { cx: 0, cy: 0, r: radius - 1.5 }, cp);
      const imgEl = el('image', {
        x: -(radius - 1.5),
        y: -(radius - 1.5),
        width: (radius - 1.5) * 2,
        height: (radius - 1.5) * 2,
        preserveAspectRatio: 'xMidYMid slice',
        'clip-path': `url(#${clipId})`
      }, g);
      imgEl.setAttribute('href', obj.thumbnailUrl);
      imgEl.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', obj.thumbnailUrl);
    } else if (obj.category === 'vehicle') {
      el('rect', { x: -8, y: -4, width: 16, height: 8, rx: 2, fill: color }, g);
      el('rect', { x: -5, y: -7.5, width: 10, height: 4.5, rx: 1.5, fill: color }, g);
      el('circle', { cx: -4.5, cy: 4.5, r: 2, fill: '#0f172a' }, g);
      el('circle', { cx: 4.5, cy: 4.5, r: 2, fill: '#0f172a' }, g);
    } else if (obj.category === 'pet') {
      el('circle', { cx: 0, cy: 2.5, r: 4.2, fill: color }, g);
      el('circle', { cx: -5, cy: -2.5, r: 2, fill: color }, g);
      el('circle', { cx: -1.8, cy: -5, r: 2, fill: color }, g);
      el('circle', { cx: 1.8, cy: -5, r: 2, fill: color }, g);
      el('circle', { cx: 5, cy: -2.5, r: 2, fill: color }, g);
    } else {
      el('circle', { cx: 0, cy: -4.5, r: 3.4, fill: color }, g);
      el('path', { d: 'M -6 7 C -6 1.5, 6 1.5, 6 7 Z', fill: color }, g);
    }

    // Small status badge on top-right corner when flagged (danger/restricted/medical/watch)
    if (isFlagged && sMeta.badge) {
      el('circle', {
        cx: radius - 3, cy: -(radius - 3), r: 7.5,
        fill: color, stroke: '#0f172a', 'stroke-width': '1.6'
      }, g);
      const bt = el('text', {
        x: radius - 3, y: -(radius - 6.8), 'text-anchor': 'middle',
        fill: '#0f172a', 'font-size': '10', 'font-weight': '900'
      }, g);
      bt.textContent = sMeta.badge;
    }

    // Calibrated speed badge (~MPH) for vehicles
    if (obj.category === 'vehicle' && obj.calibrated && typeof obj.speedMph === 'number' && obj.speedMph > 0.5) {
      const spTxt = `~${Math.round(obj.speedMph)} MPH`;
      const spW = spTxt.length * 5.8 + 10;
      const spOver = obj.speedMph > (mState.map?.speedLimitMph || 15);
      el('rect', {
        x: -spW / 2, y: -(radius + 17), width: spW, height: 14, rx: 4,
        fill: spOver ? '#b91c1c' : '#0284c7', stroke: '#0f172a', 'stroke-width': '1'
      }, g);
      const st = el('text', {
        x: 0, y: -(radius + 6.5), 'text-anchor': 'middle',
        fill: '#fff', 'font-size': '8.8', 'font-weight': '700'
      }, g);
      st.textContent = spTxt;
    }

    // Visual fade after 30s idle (kept visible while fading until 2 min expiry or pinned)
    const ageMs = Date.now() - (obj.updatedAtMs || new Date(obj.updatedAt || Date.now()).getTime());
    if (ageMs > 30000) {
      g.setAttribute('opacity', ageMs > 90000 ? '0.38' : '0.6');
    }

    // Label tag below marker
    const fleetShort = obj.fleet?.matchedKeyword ? ` [${String(obj.fleet.group || 'fleet').toUpperCase()}]` : '';
    const suffix = obj.statusLabel
      ? ` · ${obj.statusLabel.slice(0, 14)}`
      : (isFlagged ? ` · ${sMeta.label.split(' ')[0]}` : (obj.calibrated ? '' : ' (approx)'));
    const text = `${obj.label}${fleetShort}${suffix}`;
    const tagW = Math.max(48, text.length * 6.5 + 14);
    el('rect', {
      x: -tagW / 2, y: radius + 4, width: tagW, height: 18, rx: 5,
      fill: 'rgba(15,23,42,0.92)', stroke: color, 'stroke-width': '1.1'
    }, g);
    const t = el('text', {
      x: 0, y: radius + 16.5, 'text-anchor': 'middle',
      fill: '#f8fafc', 'font-size': '10.2', 'font-weight': '600'
    }, g);
    t.textContent = text;
  }

  function showInfoPacket(objId, editing = false) {
    mState.activeObjectId = objId;
    mState.packetEditing = editing;
    renderInfoPacket();
  }

  function closeInfoPacket() {
    mState.activeObjectId = null;
    mState.packetEditing = false;
    const card = $('#map-info-packet');
    if (card) card.hidden = true;
  }

  function renderInfoPacket() {
    const card = $('#map-info-packet');
    if (!card) return;
    const obj = mState.objects.find((o) => o.id === mState.activeObjectId);
    if (!obj) {
      card.hidden = true;
      return;
    }
    const sTag = STATUS_META[obj.statusTag] ? obj.statusTag : 'ok';
    const sMeta = STATUS_META[sTag];
    const cam = mState.cameras.find((c) => c.id === obj.cameraId);
    const camLabel = cam ? `CH${Number(cam.channel) + 1} ${cam.name}` : 'Camera';
    const initials = String(obj.label || '?').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
    const avatarHtml = obj.thumbnailUrl
      ? `<img class="mip-avatar" style="border-color:${sMeta.color}" src="${escapeHtml(obj.thumbnailUrl)}" alt="${escapeHtml(obj.label)}" />`
      : `<div class="mip-avatar" style="border-color:${sMeta.color}">${escapeHtml(initials)}</div>`;

    card.className = `map-info-packet status-${sTag}`;
    card.hidden = false;

    if (mState.packetEditing && obj.identityId) {
      card.innerHTML = `
        <div class="mip-head">
          ${avatarHtml}
          <div class="mip-title-wrap">
            <h4 class="mip-name">Update ${escapeHtml(obj.label)}</h4>
            <div class="mip-sub">Info Packet · saved locally</div>
          </div>
          <button type="button" class="mip-close" id="mip-close-btn" aria-label="Close">✕</button>
        </div>
        <div class="mip-edit-form">
          <select id="mip-edit-status">
            <option value="ok"${sTag === 'ok' ? ' selected' : ''}>All Clear</option>
            <option value="watch"${sTag === 'watch' ? ' selected' : ''}>Watch / Caution</option>
            <option value="medical"${sTag === 'medical' ? ' selected' : ''}>Medical / Sick</option>
            <option value="danger"${sTag === 'danger' ? ' selected' : ''}>Danger / Do Not Trust</option>
            <option value="restricted"${sTag === 'restricted' ? ' selected' : ''}>Restricted / Trespass</option>
          </select>
          <input type="text" id="mip-edit-headline" maxlength="60" value="${escapeHtml(obj.statusLabel || '')}" placeholder="Short headline (e.g. Dog is sick)" />
          <textarea id="mip-edit-packet" rows="3" maxlength="2000" placeholder="Up-to-date notes, meds, safety warnings...">${escapeHtml(obj.infoPacket || '')}</textarea>
        </div>
        <div class="mip-actions">
          <button type="button" class="mip-btn" id="mip-cancel-btn">Cancel</button>
          <button type="button" class="mip-btn primary" id="mip-save-btn">Save Info</button>
        </div>
      `;
      $('#mip-close-btn', card)?.addEventListener('click', closeInfoPacket);
      $('#mip-cancel-btn', card)?.addEventListener('click', () => { mState.packetEditing = false; renderInfoPacket(); });
      $('#mip-save-btn', card)?.addEventListener('click', async () => {
        try {
          const payload = {
            statusTag: $('#mip-edit-status', card).value,
            statusLabel: $('#mip-edit-headline', card).value.trim(),
            infoPacket: $('#mip-edit-packet', card).value.trim()
          };
          const res = await api(`/api/identities/${encodeURIComponent(obj.identityId)}`, { method: 'PUT', body: payload });
          if (res?.identity) {
            const idx = mState.identities.findIndex((i) => i.id === res.identity.id);
            if (idx >= 0) mState.identities[idx] = res.identity;
          }
          const mapObjs = await api('/api/map/objects');
          mState.objects = mapObjs.objects || mState.objects;
          mState.packetEditing = false;
          renderMap();
          renderInfoPacket();
          toast(`Updated info packet for ${obj.label}`);
        } catch (err) { toast(err.message, 'error'); }
      });
      return;
    }

    const packetText = (obj.infoPacket || '').trim();
    const roleSub = [obj.role || obj.category, obj.plate].filter(Boolean).join(' · ');
    const vehDesc = [obj.yearRange, obj.vehicleColor, obj.vehicleMake, obj.vehicleModel].filter(Boolean).join(' ');
    const traits = Array.isArray(obj.nonStockTraits) ? obj.nonStockTraits : [];
    const fleetHtml = obj.fleet?.matchedKeyword ? `
      <div class="mip-fleet-box">
        <div><strong>${escapeHtml(obj.fleet.badge || obj.fleet.matchedKeyword)}</strong> · ${escapeHtml(obj.fleet.recommendation || '')}</div>
        ${obj.fleet.warning ? `<div style="font-size:10px;opacity:.85">${escapeHtml(obj.fleet.warning)}</div>` : ''}
        <div class="mip-quick-row">
          <button type="button" class="mip-btn" id="mip-act-silence">Silence Klaxon</button>
          <button type="button" class="mip-btn" id="mip-act-hold4">Hold All-4 Live</button>
          <button type="button" class="mip-btn" id="mip-act-alarm">Keep Full Alarm</button>
        </div>
      </div>
    ` : '';
    const vehHtml = (vehDesc || traits.length || obj.expectedFactory || (obj.calibrated && typeof obj.speedMph === 'number')) ? `
      <div class="mip-traits">
        ${obj.calibrated && typeof obj.speedMph === 'number' ? `<span class="v6-badge">~${Math.round(obj.speedMph)} MPH</span>` : ''}
        ${vehDesc ? `<span class="v6-badge">${escapeHtml(vehDesc)}</span>` : ''}
        ${traits.map((t) => `<span class="v6-badge trait">${escapeHtml(t)}</span>`).join('')}
      </div>
      ${obj.expectedFactory ? `<div style="font-size:10.5px;color:#94a3b8">Factory baseline: ${escapeHtml(obj.expectedFactory)}</div>` : ''}
    ` : '';
    card.innerHTML = `
      <div class="mip-head">
        ${avatarHtml}
        <div class="mip-title-wrap">
          <h4 class="mip-name">${escapeHtml(obj.label)}</h4>
          <div class="mip-sub">${escapeHtml(roleSub)} · <span class="status-pill status-${sTag}">${escapeHtml(sMeta.label)}</span></div>
        </div>
        <button type="button" class="mip-close" id="mip-close-btn" aria-label="Close">✕</button>
      </div>
      ${obj.statusLabel ? `<div class="mip-headline" style="color:${sMeta.color}">${escapeHtml(obj.statusLabel)}</div>` : ''}
      ${fleetHtml}
      ${vehHtml}
      <div class="mip-body${packetText ? '' : ' empty'}">${packetText ? escapeHtml(packetText) : 'No up-to-date info packet yet. Click Edit Info to add health, safety, or access notes.'}</div>
      <div class="mip-meta">
        <span>📷 ${escapeHtml(camLabel)}</span>
        <span>${obj.calibrated ? 'Calibrated' : 'Approx position'}</span>
        <span>Seen ${formatShortTime(obj.updatedAt)}</span>
        ${obj.infoUpdatedAt ? `<span>Info updated ${formatShortTime(obj.infoUpdatedAt)}</span>` : ''}
      </div>
      <div class="mip-actions">
        <button type="button" class="mip-btn" id="mip-focus-btn">Focus Camera</button>
        ${obj.category === 'vehicle' ? `<button type="button" class="mip-btn" id="mip-inspect-btn">Vehicle Intel</button>` : ''}
        ${obj.identityId
          ? `<button type="button" class="mip-btn primary" id="mip-edit-btn">Edit Info</button>`
          : `<span style="font-size:10.5px;color:#94a3b8;align-self:center">Tag in Identities to save notes</span>`}
      </div>
    `;
    $('#mip-close-btn', card)?.addEventListener('click', closeInfoPacket);
    $('#mip-focus-btn', card)?.addEventListener('click', () => {
      window.EseeBridge?.focusCamera(obj.cameraId, Boolean(mState.emergency.active));
    });
    $('#mip-inspect-btn', card)?.addEventListener('click', () => {
      window.EseeV6?.openModal?.('v6-vehicles-modal');
    });
    $('#mip-act-silence', card)?.addEventListener('click', async () => {
      await api('/api/audio/stop', { method: 'POST' }).catch(() => {});
      toast('Speaker klaxon silenced (keeping All-4 Live)');
    });
    $('#mip-act-hold4', card)?.addEventListener('click', () => setEmergencyMode(true));
    $('#mip-act-alarm', card)?.addEventListener('click', () => toast('Full alarm status kept active'));
    $('#mip-edit-btn', card)?.addEventListener('click', () => {
      mState.packetEditing = true;
      renderInfoPacket();
    });
  }

  function renderMap() {
    const svg = $('#map-svg');
    if (!svg || !mState.map) return;

    const bgImg = $('#map-bg-img');
    const hasBg = Boolean(mState.map.backgroundUrl);
    if (bgImg) {
      if (hasBg) {
        if (bgImg.getAttribute('src') !== mState.map.backgroundUrl) bgImg.src = mState.map.backgroundUrl;
        bgImg.hidden = false;
      } else {
        bgImg.hidden = true;
      }
    }

    svg.innerHTML = '';
    const defs = el('defs', {}, svg);
    drawBlueprintGrid(svg, hasBg);

    const isEmg = Boolean(mState.emergency.active);
    const cams = mState.cameras || [];
    const activeCam = cams.find((c) => c.id === mState.selectedCameraId) || cams[0];

    // Update header pills
    const pill = $('#map-active-cam-pill');
    if (pill) {
      if (isEmg) {
        pill.textContent = `ALL ${cams.length} LIVE · LoS ACTIVE`;
      } else if (activeCam) {
        const ch = Number(activeCam.channel) + 1;
        pill.textContent = `CH${ch} ${activeCam.name} · Active LoS`;
      }
    }
    const objCount = $('#map-obj-count');
    if (objCount) {
      const n = mState.objects.length;
      objCount.textContent = `${n} object${n === 1 ? '' : 's'}`;
    }

    // 1. Draw LoS cones (inactive first, active on top)
    const sortedCams = cams.slice().sort((a, b) => (a.id === mState.selectedCameraId ? 1 : b.id === mState.selectedCameraId ? -1 : 0));
    const coneLayer = el('g', {}, svg);
    for (const cam of sortedCams) {
      const p = mState.map.cameras?.[cam.id] || { x: 0.5, y: 0.5, headingDeg: 0, fovDeg: 75, rangePct: 0.32 };
      const cx = p.x * MAP_W;
      const cy = p.y * MAP_H;
      const rangePx = Math.max(80, p.rangePct * MAP_W);
      const isActive = cam.id === mState.selectedCameraId || mState.layout === '2x2';
      const coneCls = isEmg
        ? `los-cone emergency${cam.id === mState.selectedCameraId ? ' active' : ''}`
        : `los-cone ${isActive ? 'active' : 'inactive'}`;
      const path = el('path', {
        class: coneCls,
        d: conePath(cx, cy, p.headingDeg, p.fovDeg, rangePx),
        'data-cam-id': cam.id
      }, coneLayer);
      path.addEventListener('click', () => {
        if (!mState.editMode) window.EseeBridge?.focusCamera(cam.id, isEmg);
      });

      if (isActive || isEmg) {
        const hRad = (p.headingDeg * Math.PI) / 180;
        el('line', {
          class: `los-centerline${isEmg ? ' emergency' : ''}`,
          x1: cx, y1: cy,
          x2: cx + Math.cos(hRad) * rangePx,
          y2: cy + Math.sin(hRad) * rangePx
        }, coneLayer);
      }
    }

    // 2. Draw movement trails
    const trailLayer = el('g', {}, svg);
    for (const obj of mState.objects) {
      if (!Array.isArray(obj.trail) || obj.trail.length < 2) continue;
      const pts = obj.trail.map((pt) => `${(pt.x * MAP_W).toFixed(1)},${(pt.y * MAP_H).toFixed(1)}`).join(' ');
      el('polyline', {
        points: pts,
        fill: 'none',
        stroke: objectColor(obj),
        'stroke-width': '2.2',
        'stroke-dasharray': '4 4',
        opacity: '0.65'
      }, trailLayer);
    }

    // 3. Draw camera nodes & aim handles
    const camLayer = el('g', {}, svg);
    for (const cam of sortedCams) {
      const p = mState.map.cameras?.[cam.id] || { x: 0.5, y: 0.5, headingDeg: 0, fovDeg: 75, rangePct: 0.32 };
      const cx = p.x * MAP_W;
      const cy = p.y * MAP_H;
      const isActive = cam.id === mState.selectedCameraId;
      const isCal = Boolean(p.calibration?.matrix);
      const chLabel = `CH${Number(cam.channel) + 1}`;

      const g = el('g', {
        class: `map-cam-node${isActive ? ' active' : ''}${isEmg ? ' emergency' : ''}${mState.editMode ? ' editing' : ''}`,
        transform: `translate(${cx.toFixed(1)}, ${cy.toFixed(1)})`,
        'data-cam-id': cam.id
      }, camLayer);

      if (isActive || isEmg) {
        el('circle', {
          cx: 0, cy: 0, r: 22,
          fill: 'none',
          stroke: isEmg ? 'rgba(248,113,113,0.45)' : 'rgba(52,211,153,0.45)',
          'stroke-width': '2'
        }, g);
      }

      el('circle', { class: 'map-cam-ring', cx: 0, cy: 0, r: 15 }, g);
      const label = el('text', {
        x: 0, y: 4, 'text-anchor': 'middle',
        fill: '#f8fafc', 'font-size': '10', 'font-weight': '700',
        'font-family': 'JetBrains Mono, monospace',
        'pointer-events': 'none'
      }, g);
      label.textContent = chLabel;

      const nameText = `${cam.name}${isCal ? ' ✓' : ''}`;
      const pillW = Math.max(54, nameText.length * 6.5 + 12);
      el('rect', {
        x: -pillW / 2, y: -35, width: pillW, height: 16, rx: 4,
        fill: 'rgba(10,16,23,0.86)',
        stroke: isEmg ? 'rgba(248,113,113,0.55)' : isActive ? 'rgba(52,211,153,0.55)' : 'rgba(148,163,184,0.2)',
        'stroke-width': '1',
        'pointer-events': 'none'
      }, g);
      const nameTag = el('text', {
        x: 0, y: -23.5, 'text-anchor': 'middle',
        fill: isEmg ? '#fecaca' : isActive ? '#a7f3d0' : '#cbd5e1',
        'font-size': '10.5', 'font-weight': '600',
        'pointer-events': 'none'
      }, g);
      nameTag.textContent = nameText;

      g.addEventListener('pointerdown', (e) => {
        if (!mState.editMode) return;
        e.stopPropagation();
        mState.dragging = { type: 'cam', camId: cam.id };
        selectEditorCam(cam.id);
        svg.setPointerCapture?.(e.pointerId);
      });
      g.addEventListener('click', (e) => {
        e.stopPropagation();
        if (mState.editMode) {
          selectEditorCam(cam.id);
        } else {
          window.EseeBridge?.focusCamera(cam.id, isEmg);
        }
      });

      if (mState.editMode && isActive) {
        const hRad = (p.headingDeg * Math.PI) / 180;
        const handleDist = Math.max(70, Math.min(260, p.rangePct * MAP_W * 0.65));
        const hx = cx + Math.cos(hRad) * handleDist;
        const hy = cy + Math.sin(hRad) * handleDist;
        const aim = el('circle', {
          class: 'map-aim-handle',
          cx: hx, cy: hy, r: 9
        }, camLayer);
        aim.addEventListener('pointerdown', (e) => {
          e.stopPropagation();
          mState.dragging = { type: 'aim', camId: cam.id };
          svg.setPointerCapture?.(e.pointerId);
        });
      }
    }

    // 4. Draw live projected object icons on top
    const objLayer = el('g', {}, svg);
    for (const obj of mState.objects) {
      const gx = obj.x * MAP_W;
      const gy = obj.y * MAP_H;
      const og = el('g', {
        class: 'map-obj-marker',
        transform: `translate(${gx.toFixed(1)}, ${gy.toFixed(1)})`
      }, objLayer);
      drawObjectIcon(og, obj, defs);
      og.addEventListener('click', (e) => {
        e.stopPropagation();
        showInfoPacket(obj.id, false);
      });
    }

    // 5. Draw Compass Rose with live Sun, Moon (real SVG phase disc), and Wind direction
    drawCompassSunMoon(svg, defs);
  }

  function compassPoint(cx, cy, r, azDeg) {
    // Compass bearing: 0° = North (up), 90° = East (right), 180° = South (down), 270° = West (left)
    const rad = ((azDeg - 90) * Math.PI) / 180;
    return { x: cx + Math.cos(rad) * r, y: cy + Math.sin(rad) * r };
  }

  function drawMoonPhaseDisc(parent, defs, cx, cy, r, illuminationPct, isWaxing, isUp) {
    const clipId = `moon-disc-clip-${Math.round(cx)}-${Math.round(cy)}`;
    const cp = el('clipPath', { id: clipId }, defs);
    el('circle', { cx, cy, r }, cp);

    // Dark side background
    el('circle', {
      cx, cy, r,
      fill: isUp ? '#0f172a' : 'rgba(15,23,42,0.55)',
      stroke: isUp ? '#cbd5e1' : 'rgba(148,163,184,0.45)',
      'stroke-width': isUp ? '1.3' : '1',
      'stroke-dasharray': isUp ? '' : '2.2 2'
    }, parent);

    // Lit portion inside clipped circle (accurate waxing/waning terminator)
    const illum = Math.max(0, Math.min(100, Number(illuminationPct) || 0)) / 100;
    if (illum > 0.02) {
      const litGroup = el('g', { 'clip-path': `url(#${clipId})` }, parent);
      const fill = isUp ? '#e2e8f0' : 'rgba(203,213,225,0.45)';
      if (illum >= 0.98) {
        el('circle', { cx, cy, r, fill }, litGroup);
      } else {
        // Draw half-disc on right (waxing) or left (waning) + ellipse terminator
        const sweepRight = isWaxing ? 1 : 0;
        const halfD = `M ${cx} ${cy - r} A ${r} ${r} 0 0 ${sweepRight} ${cx} ${cy + r} Z`;
        el('path', { d: halfD, fill }, litGroup);
        const rx = Math.abs(Math.cos(illum * Math.PI)) * r;
        const termColor = illum > 0.5 ? fill : (isUp ? '#0f172a' : 'rgba(15,23,42,0.7)');
        el('ellipse', { cx, cy, rx: rx.toFixed(2), ry: r, fill: termColor }, litGroup);
      }
    }
  }

  function drawCompassSunMoon(svg, defs) {
    const cx = 82;
    const cy = 84;
    const R = 52;
    const s = mState.env?.solar;
    const m = mState.env?.moon;
    const w = mState.env?.weather;

    const g = el('g', { 'pointer-events': 'none' }, svg);

    // Subtle map-wide sun/shadow bearing ray from the center when sun is above horizon
    if (s && Number.isFinite(s.azimuthDeg) && s.elevationDeg > -4) {
      const pEdge = compassPoint(MAP_W / 2, MAP_H / 2, 340, s.azimuthDeg);
      const pShadow = compassPoint(MAP_W / 2, MAP_H / 2, 340, s.shadowDeg);
      el('line', {
        x1: MAP_W / 2, y1: MAP_H / 2, x2: pEdge.x, y2: pEdge.y,
        stroke: 'rgba(251,191,36,0.28)', 'stroke-width': '1.6', 'stroke-dasharray': '7 6'
      }, g);
      el('line', {
        x1: MAP_W / 2, y1: MAP_H / 2, x2: pShadow.x, y2: pShadow.y,
        stroke: 'rgba(15,23,42,0.34)', 'stroke-width': '2.2', 'stroke-dasharray': '5 6'
      }, g);
    }

    // Main compass backdrop & ring
    el('circle', {
      cx, cy, r: R + 8,
      fill: 'rgba(10,16,24,0.82)',
      stroke: 'rgba(148,163,184,0.36)',
      'stroke-width': '1.4'
    }, g);
    el('circle', {
      cx, cy, r: R,
      fill: 'none',
      stroke: 'rgba(148,163,184,0.25)',
      'stroke-width': '1',
      'stroke-dasharray': '2 4'
    }, g);

    // Subtle crosshairs & cardinal degree ticks
    for (let deg = 0; deg < 360; deg += 30) {
      const isCard = deg % 90 === 0;
      const p1 = compassPoint(cx, cy, R - (isCard ? 7 : 4), deg);
      const p2 = compassPoint(cx, cy, R, deg);
      el('line', {
        x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y,
        stroke: isCard ? 'rgba(226,232,240,0.65)' : 'rgba(148,163,184,0.28)',
        'stroke-width': isCard ? '1.6' : '1'
      }, g);
    }

    // North arrow pointer in center
    el('polygon', { points: `${cx},${cy - 18} ${cx + 5},${cy + 2} ${cx},${cy - 3} ${cx - 5},${cy + 2}`, fill: '#34d399' }, g);
    el('polygon', { points: `${cx},${cy + 16} ${cx + 4},${cy + 1} ${cx},${cy - 3} ${cx - 4},${cy + 1}`, fill: 'rgba(148,163,184,0.45)' }, g);

    // N / E / S / W labels
    const cards = [
      { l: 'N', d: 0, fill: '#34d399' },
      { l: 'E', d: 90, fill: '#cbd5e1' },
      { l: 'S', d: 180, fill: '#cbd5e1' },
      { l: 'W', d: 270, fill: '#cbd5e1' }
    ];
    for (const c of cards) {
      const lp = compassPoint(cx, cy, R - 16, c.d);
      const t = el('text', {
        x: lp.x, y: lp.y + 3.6, 'text-anchor': 'middle',
        fill: c.fill, 'font-size': c.l === 'N' ? '11.5' : '9.5',
        'font-weight': '800', 'font-family': 'JetBrains Mono, monospace'
      }, g);
      t.textContent = c.l;
    }

    // Wind arrow on outer ring (when live weather has wind)
    if (w && Number.isFinite(w.windDirDeg) && Number(w.windMph || 0) >= 1) {
      const wp = compassPoint(cx, cy, R + 8, w.windDirDeg);
      const tip = compassPoint(cx, cy, R - 2, w.windDirDeg);
      el('line', {
        x1: wp.x, y1: wp.y, x2: tip.x, y2: tip.y,
        stroke: '#38bdf8', 'stroke-width': '2.4', 'stroke-linecap': 'round'
      }, g);
      el('circle', { cx: wp.x, cy: wp.y, r: 3, fill: '#38bdf8' }, g);
    }

    // Sun marker on compass ring
    if (s && Number.isFinite(s.azimuthDeg)) {
      const sunUp = s.elevationDeg >= 0;
      const sp = compassPoint(cx, cy, R, s.azimuthDeg);
      el('line', {
        x1: cx, y1: cy, x2: sp.x, y2: sp.y,
        stroke: sunUp ? 'rgba(251,191,36,0.62)' : 'rgba(251,191,36,0.2)',
        'stroke-width': sunUp ? '1.6' : '1',
        'stroke-dasharray': sunUp ? '' : '2.5 3'
      }, g);
      if (sunUp) {
        el('circle', { cx: sp.x, cy: sp.y, r: 10.5, fill: 'rgba(251,191,36,0.22)' }, g);
      }
      el('circle', {
        cx: sp.x, cy: sp.y, r: 6.8,
        fill: sunUp ? '#fbbf24' : 'rgba(15,23,42,0.75)',
        stroke: sunUp ? '#fef3c7' : 'rgba(251,191,36,0.55)',
        'stroke-width': '1.4'
      }, g);
      const sl = el('text', {
        x: sp.x, y: sp.y + 3.2, 'text-anchor': 'middle',
        fill: sunUp ? '#78350f' : '#fcd34d',
        'font-size': '8.2', 'font-weight': '900'
      }, g);
      sl.textContent = '☀';
    }

    // Moon marker on compass ring (drawn with real SVG lit/dark phase disc!)
    if (m && Number.isFinite(m.azimuthDeg)) {
      const mp = compassPoint(cx, cy, R, m.azimuthDeg);
      el('line', {
        x1: cx, y1: cy, x2: mp.x, y2: mp.y,
        stroke: m.isUp ? 'rgba(191,219,254,0.52)' : 'rgba(148,163,184,0.2)',
        'stroke-width': m.isUp ? '1.3' : '1',
        'stroke-dasharray': m.isUp ? '3 3' : '2 4'
      }, g);
      if (m.isUp) {
        el('circle', { cx: mp.x, cy: mp.y, r: 10.5, fill: 'rgba(191,219,254,0.16)' }, g);
      }
      drawMoonPhaseDisc(g, defs, mp.x, mp.y, 7.2, m.illuminationPct, m.isWaxing, m.isUp);
    }

    // Clean compact phase & bearing caption pill directly under the compass
    const caption = m ? `${m.emoji} ${m.phaseName} · ${m.illuminationPct}%` : 'Compass N ↑';
    const cw = Math.max(114, caption.length * 5.7 + 16);
    el('rect', {
      x: cx - cw / 2, y: cy + R + 14, width: cw, height: 18, rx: 9,
      fill: 'rgba(10,16,24,0.86)', stroke: 'rgba(148,163,184,0.32)', 'stroke-width': '1'
    }, g);
    const ct = el('text', {
      x: cx, y: cy + R + 26.2, 'text-anchor': 'middle',
      fill: '#e2e8f0', 'font-size': '9.4', 'font-weight': '600'
    }, g);
    ct.textContent = caption;
  }

  function svgNormPoint(svg, clientX, clientY) {
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return { x: 0.5, y: 0.5 };
    return {
      x: Math.max(0.02, Math.min(0.98, (clientX - rect.left) / rect.width)),
      y: Math.max(0.02, Math.min(0.98, (clientY - rect.top) / rect.height))
    };
  }

  function selectEditorCam(camId) {
    mState.selectedCameraId = camId;
    const cam = mState.cameras.find((c) => c.id === camId);
    const p = mState.map?.cameras?.[camId];
    if (cam && p) {
      $('#map-cam-editor-name').textContent = `CH${Number(cam.channel) + 1} · ${cam.name}`;
      $('#map-cam-fov').value = Math.round(p.fovDeg || 75);
      $('#map-cam-range').value = Math.round((p.rangePct || 0.32) * 100);
    }
    renderMap();
  }

  async function saveMapCameras() {
    if (!mState.map) return;
    try {
      const updated = await api('/api/map', {
        method: 'PUT',
        body: { cameras: mState.map.cameras }
      });
      mState.map = updated;
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function applyEmergencyUi() {
    const active = Boolean(mState.emergency.active);
    const isAuto = active && Boolean(mState.emergency.autoDetected);
    document.body.classList.toggle('emergency-active', active);
    const btn = $('#btn-emergency');
    const lbl = $('#emergency-btn-label');
    const banner = $('#emergency-banner');
    if (btn) btn.classList.toggle('active', active);
    if (lbl) lbl.textContent = active ? (isAuto ? 'Return to Eco' : 'Exit Emergency') : 'Emergency Live';
    if (banner) {
      banner.hidden = !active;
      const badge = banner.querySelector('.emergency-badge');
      const strong = banner.querySelector('strong');
      if (badge) badge.textContent = isAuto ? 'ACTIVE DETECTION · ALL 4 LIVE' : 'EMERGENCY ALL-LIVE';
      if (strong) {
        strong.textContent = isAuto
          ? `${mState.emergency.reason || 'Motion/person detected'} — Rotate & Solar Saver paused until quiet`
          : 'All 4 cameras awake & streaming live with Property Map';
      }
    }
    renderMap();
  }

  async function setEmergencyMode(wantActive) {
    try {
      if (wantActive && !mState.emergency.active) {
        mState.previousLayout = window.EseeBridge?.getState()?.layout || 'focus';
      }
      const res = await api('/api/emergency', {
        method: 'POST',
        body: { active: wantActive, reason: 'Manual Emergency All-Live toggle' }
      });
      mState.emergency = res.emergency || { active: wantActive };
      const solarSel = $('#solar-mode-select');
      if (solarSel && res.batteryMode) {
        solarSel.value = res.batteryMode;
        solarSel.className = `solar-select mode-${res.batteryMode}`;
      }
      if (wantActive) {
        // Force live map visible, switch to 2x2 live quad, and use SD for reliable 4-stream JA-D300 HomeBase bandwidth
        mState.mapVisible = true;
        $('#live-body')?.classList.remove('map-hidden');
        $('#btn-toggle-map')?.classList.add('active');
        window.EseeBridge?.setLayout('2x2');
        window.EseeBridge?.setAllQuality('sub');
        toast('Emergency All-Live active: all 4 cameras + map live (SD 800×448)');
      } else {
        window.EseeBridge?.clearQualityOverrides();
        window.EseeBridge?.setLayout(mState.previousLayout || 'focus');
        toast(`Exited Emergency Live — restored ${res.batteryMode || 'Solar Eco'} mode`);
      }
      applyEmergencyUi();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // ---------- 4-Point Calibration Modal ----------
  function openCalibrationModal() {
    const sel = $('#cal-camera-select');
    if (!sel) return;
    sel.innerHTML = mState.cameras.map((c) => `<option value="${c.id}">CH${Number(c.channel) + 1} · ${c.name}</option>`).join('');
    mState.cal.camId = mState.selectedCameraId || mState.cameras[0]?.id || null;
    if (mState.cal.camId) sel.value = mState.cal.camId;
    resetCalPoints();
    loadCalImages();
    $('#modal-map-calibrate').hidden = false;
  }

  function resetCalPoints() {
    const existing = mState.map?.cameras?.[mState.cal.camId]?.calibration;
    mState.cal.srcPts = existing?.srcPoints ? existing.srcPoints.map((p) => ({ ...p })) : [];
    mState.cal.dstPts = existing?.dstPoints ? existing.dstPoints.map((p) => ({ ...p })) : [];
    mState.cal.nextSide = mState.cal.srcPts.length <= mState.cal.dstPts.length ? 'src' : 'dst';
    renderCalOverlays();
  }

  function loadCalImages() {
    const cam = mState.cameras.find((c) => c.id === mState.cal.camId);
    const srcImg = $('#cal-src-img');
    if (srcImg && cam) {
      const isDemo = window.EseeBridge?.getState()?.mode === 'demo';
      srcImg.src = cam.lastFrame?.url || (isDemo ? (cam.demoImage || '/demo/driveway.jpg') : `/api/cameras/${encodeURIComponent(cam.id)}/last-frame?t=${Date.now()}`);
    }
    const dstImg = $('#cal-dst-img');
    if (dstImg) {
      if (mState.map?.backgroundUrl) {
        dstImg.src = mState.map.backgroundUrl;
        dstImg.hidden = false;
      } else {
        dstImg.hidden = true;
      }
    }
    renderCalOverlays();
  }

  function renderCalOverlays() {
    const srcSvg = $('#cal-src-svg');
    const dstSvg = $('#cal-dst-svg');
    if (!srcSvg || !dstSvg) return;
    srcSvg.innerHTML = '';
    dstSvg.innerHTML = '';
    drawBlueprintGrid(dstSvg, Boolean(mState.map?.backgroundUrl));

    const colors = ['#34d399', '#60a5fa', '#f59e0b', '#f472b6'];
    mState.cal.srcPts.forEach((p, i) => {
      const g = el('g', { transform: `translate(${(p.x * 1000).toFixed(1)}, ${(p.y * 562).toFixed(1)})` }, srcSvg);
      el('circle', { cx: 0, cy: 0, r: 12, fill: colors[i], stroke: '#0f172a', 'stroke-width': '2.5' }, g);
      const t = el('text', { x: 0, y: 4, 'text-anchor': 'middle', fill: '#0f172a', 'font-size': '13', 'font-weight': '800' }, g);
      t.textContent = String(i + 1);
    });
    if (mState.cal.srcPts.length === 4) {
      el('polygon', {
        points: mState.cal.srcPts.map((p) => `${(p.x * 1000).toFixed(1)},${(p.y * 562).toFixed(1)}`).join(' '),
        fill: 'rgba(52,211,153,0.14)', stroke: '#34d399', 'stroke-width': '2', 'stroke-dasharray': '6 4'
      }, srcSvg);
    }

    mState.cal.dstPts.forEach((p, i) => {
      const g = el('g', { transform: `translate(${(p.x * MAP_W).toFixed(1)}, ${(p.y * MAP_H).toFixed(1)})` }, dstSvg);
      el('circle', { cx: 0, cy: 0, r: 14, fill: colors[i], stroke: '#0f172a', 'stroke-width': '2.5' }, g);
      const t = el('text', { x: 0, y: 5, 'text-anchor': 'middle', fill: '#0f172a', 'font-size': '14', 'font-weight': '800' }, g);
      t.textContent = String(i + 1);
    });
    if (mState.cal.dstPts.length === 4) {
      el('polygon', {
        points: mState.cal.dstPts.map((p) => `${(p.x * MAP_W).toFixed(1)},${(p.y * MAP_H).toFixed(1)}`).join(' '),
        fill: 'rgba(52,211,153,0.14)', stroke: '#34d399', 'stroke-width': '2', 'stroke-dasharray': '6 4'
      }, dstSvg);
    }

    $('#cal-src-count').textContent = `${mState.cal.srcPts.length}/4`;
    $('#cal-dst-count').textContent = `${mState.cal.dstPts.length}/4`;
    const ready = mState.cal.srcPts.length === 4 && mState.cal.dstPts.length === 4;
    $('#btn-cal-save').disabled = !ready;
    const statusEl = $('#cal-status-text');
    if (ready) {
      statusEl.innerHTML = 'All 4 matching points placed! Click <strong>Save calibration</strong> to compute the perspective transform.';
    } else if (mState.cal.srcPts.length <= mState.cal.dstPts.length) {
      statusEl.innerHTML = `Click point <strong>${mState.cal.srcPts.length + 1}</strong> on the <strong>camera frame (left)</strong>.`;
    } else {
      statusEl.innerHTML = `Now click matching point <strong>${mState.cal.dstPts.length + 1}</strong> on the <strong>overhead map (right)</strong>.`;
    }
  }

  function connectSse() {
    if (mState.sse) return;
    try {
      const es = new EventSource('/api/stream/events');
      es.addEventListener('map_object', (ev) => {
        try {
          const { object } = JSON.parse(ev.data);
          if (!object) return;
          const idx = mState.objects.findIndex((o) => o.id === object.id || o.trackKey === object.trackKey);
          if (idx >= 0) mState.objects[idx] = object;
          else mState.objects.unshift(object);
          renderMap();
          // Auto-show Info Packet once per tracked arrival for flagged or info-carrying ID'd objects
          const isFlagged = ['danger', 'restricted', 'medical', 'watch'].includes(object.statusTag);
          const hasPacket = Boolean((object.statusLabel || '').trim() || (object.infoPacket || '').trim());
          if ((isFlagged || (object.isIdentified && hasPacket)) && !mState.autoShownKeys.has(object.trackKey)) {
            mState.autoShownKeys.add(object.trackKey);
            showInfoPacket(object.id, false);
          } else if (mState.activeObjectId === object.id) {
            renderInfoPacket();
          }
        } catch { /* ignore */ }
      });
      es.addEventListener('map_objects_refresh', (ev) => {
        try {
          const { objects } = JSON.parse(ev.data);
          if (Array.isArray(objects)) {
            mState.objects = objects;
            renderMap();
            if (mState.activeObjectId) renderInfoPacket();
          }
        } catch { /* ignore */ }
      });
      es.addEventListener('map_objects_cleared', () => {
        mState.objects = [];
        mState.autoShownKeys.clear();
        closeInfoPacket();
        renderMap();
      });
      es.addEventListener('map_updated', (ev) => {
        try {
          const { map } = JSON.parse(ev.data);
          if (map) {
            mState.map = map;
            mState.objects = map.objects || mState.objects;
            renderMap();
          }
        } catch { /* ignore */ }
      });
      es.addEventListener('emergency', (ev) => {
        try {
          const { emergency, batteryMode } = JSON.parse(ev.data);
          if (emergency) {
            const wasAuto = Boolean(mState.emergency.autoDetected && mState.emergency.active);
            mState.emergency = emergency;
            applyEmergencyUi();
            if (emergency.active && emergency.autoDetected) {
              mState.mapVisible = true;
              $('#live-body')?.classList.remove('map-hidden');
              $('#btn-toggle-map')?.classList.add('active');
              window.EseeBridge?.setAutoAllLive?.(true, emergency.triggerCameraId);
            } else if (!emergency.active && wasAuto) {
              window.EseeBridge?.setAutoAllLive?.(false);
            }
          }
          const sel = $('#solar-mode-select');
          if (sel && batteryMode) {
            sel.value = batteryMode;
            sel.className = `solar-select mode-${batteryMode}`;
          }
        } catch { /* ignore */ }
      });
      mState.sse = es;
    } catch { /* ignore */ }
  }

  function bindEvents() {
    // Sync active camera & layout from app.js
    document.addEventListener('esee:camera-rendered', (ev) => {
      const d = ev.detail || {};
      mState.layout = d.layout || mState.layout;
      mState.selectedCameraId = d.selectedCameraId || mState.selectedCameraId;
      if (Array.isArray(d.cameras) && d.cameras.length) mState.cameras = d.cameras;
      renderMap();
    });

    // Map & Inspector toggles
    $('#btn-toggle-map')?.addEventListener('click', () => {
      mState.mapVisible = !mState.mapVisible;
      $('#live-body')?.classList.toggle('map-hidden', !mState.mapVisible);
      $('#btn-toggle-map')?.classList.toggle('active', mState.mapVisible);
    });
    $('#btn-toggle-inspector')?.addEventListener('click', () => {
      mState.inspectorVisible = !mState.inspectorVisible;
      $('#live-body')?.classList.toggle('inspector-collapsed', !mState.inspectorVisible);
      $('#btn-toggle-inspector')?.classList.toggle('active', mState.inspectorVisible);
    });

    // Emergency All-Live buttons
    $('#btn-emergency')?.addEventListener('click', () => setEmergencyMode(!mState.emergency.active));
    $('#btn-emg-exit')?.addEventListener('click', () => setEmergencyMode(false));
    $('#btn-emg-stop-alarms')?.addEventListener('click', async () => {
      try {
        await api('/api/alarms/stop-all', { method: 'POST' });
        toast('Lights restored & speaker alarms silenced');
      } catch (err) { toast(err.message, 'error'); }
    });

    // Edit Cameras drag/rotate
    $('#btn-map-edit-cams')?.addEventListener('click', () => {
      mState.editMode = !mState.editMode;
      $('#btn-map-edit-cams')?.classList.toggle('active', mState.editMode);
      $('#map-cam-editor').hidden = !mState.editMode;
      if (mState.editMode) selectEditorCam(mState.selectedCameraId || mState.cameras[0]?.id);
      renderMap();
    });
    $('#btn-map-edit-done')?.addEventListener('click', async () => {
      mState.editMode = false;
      $('#btn-map-edit-cams')?.classList.remove('active');
      $('#map-cam-editor').hidden = true;
      await saveMapCameras();
      renderMap();
      toast('Saved camera positions on Property Map');
    });

    const svg = $('#map-svg');
    if (svg) {
      svg.addEventListener('pointermove', (e) => {
        if (!mState.dragging || !mState.map) return;
        const p = mState.map.cameras[mState.dragging.camId];
        if (!p) return;
        const pt = svgNormPoint(svg, e.clientX, e.clientY);
        if (mState.dragging.type === 'cam') {
          p.x = pt.x;
          p.y = pt.y;
        } else if (mState.dragging.type === 'aim') {
          const dx = (pt.x - p.x) * MAP_W;
          const dy = (pt.y - p.y) * MAP_H;
          p.headingDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
        }
        renderMap();
      });
      const stopDrag = async () => {
        if (!mState.dragging) return;
        mState.dragging = null;
        await saveMapCameras();
      };
      svg.addEventListener('pointerup', stopDrag);
      svg.addEventListener('pointercancel', stopDrag);
    }

    $('#map-cam-fov')?.addEventListener('input', (e) => {
      const p = mState.map?.cameras?.[mState.selectedCameraId];
      if (!p) return;
      p.fovDeg = Number(e.target.value);
      renderMap();
    });
    $('#map-cam-fov')?.addEventListener('change', saveMapCameras);
    $('#map-cam-range')?.addEventListener('input', (e) => {
      const p = mState.map?.cameras?.[mState.selectedCameraId];
      if (!p) return;
      p.rangePct = Number(e.target.value) / 100;
      renderMap();
    });
    $('#map-cam-range')?.addEventListener('change', saveMapCameras);

    // Upload aerial / property survey image
    $('#btn-map-upload')?.addEventListener('click', () => $('#map-bg-file')?.click());
    $('#map-bg-file')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          mState.map = await api('/api/map/background', {
            method: 'POST',
            body: { dataUrl: reader.result }
          });
          renderMap();
          toast('Uploaded property map background');
        } catch (err) { toast(err.message, 'error'); }
      };
      reader.readAsDataURL(file);
      e.target.value = '';
    });
    $('#btn-map-reset-bg')?.addEventListener('click', async () => {
      try {
        mState.map = await api('/api/map/background', { method: 'DELETE' });
        renderMap();
        toast('Reverted to blueprint grid');
      } catch (err) { toast(err.message, 'error'); }
    });

    // Drop Test Object button (cycles real saved ID'd identities first, plus sample flagged presets)
    let simIdx = 0;
    $('#btn-map-test-obj')?.addEventListener('click', async () => {
      try {
        const idData = await api('/api/identities').catch(() => ({ identities: mState.identities }));
        if (Array.isArray(idData.identities)) mState.identities = idData.identities;
      } catch { /* ignore */ }

      const realPresets = (mState.identities || []).slice(0, 4).map((ident) => ({
        identityId: ident.id,
        category: ident.category,
        label: ident.name,
        alertTier: ident.alertTier || 'trusted',
        action: ident.alertTier === 'alert' ? 'notify' : 'quiet_log'
      }));
      const fallbackPresets = [
        { category: 'person', label: 'Visitor', statusTag: 'watch', statusLabel: 'Unrecognized', infoPacket: 'Unknown person on property. Review live feed before opening door.', alertTier: 'alert', action: 'notify' },
        { category: 'pet', label: 'Buddy', statusTag: 'medical', statusLabel: 'Sick · Vet care', infoPacket: 'Recovering from vet visit — keep indoors and give meds at 6 PM.', alertTier: 'trusted', action: 'suppress' },
        { category: 'vehicle', label: 'Unknown Car', statusTag: 'restricted', statusLabel: 'Check plate', infoPacket: 'Unregistered vehicle stopped near driveway entrance.', alertTier: 'alert', action: 'notify' }
      ];
      const presets = realPresets.length ? [...realPresets, fallbackPresets[0]] : fallbackPresets;
      const pick = presets[simIdx++ % presets.length];
      const camId = mState.selectedCameraId || mState.cameras[0]?.id;
      try {
        const res = await api('/api/map/test-object', {
          method: 'POST',
          body: { cameraId: camId, ...pick }
        });
        if (res?.object) showInfoPacket(res.object.id, false);
      } catch (err) { toast(err.message, 'error'); }
    });

    $('#btn-map-clear')?.addEventListener('click', async () => {
      try {
        await api('/api/map/objects', { method: 'DELETE' });
        mState.objects = [];
        renderMap();
      } catch (err) { toast(err.message, 'error'); }
    });

    // Calibration modal events
    $('#btn-map-calibrate')?.addEventListener('click', openCalibrationModal);
    $('#cal-camera-select')?.addEventListener('change', (e) => {
      mState.cal.camId = e.target.value;
      resetCalPoints();
      loadCalImages();
    });
    $('#cal-src-svg')?.addEventListener('click', (e) => {
      if (mState.cal.srcPts.length >= 4) return;
      mState.cal.srcPts.push(svgNormPoint($('#cal-src-svg'), e.clientX, e.clientY));
      renderCalOverlays();
    });
    $('#cal-dst-svg')?.addEventListener('click', (e) => {
      if (mState.cal.dstPts.length >= 4) return;
      mState.cal.dstPts.push(svgNormPoint($('#cal-dst-svg'), e.clientX, e.clientY));
      renderCalOverlays();
    });
    $('#btn-cal-reset-pts')?.addEventListener('click', () => {
      mState.cal.srcPts = [];
      mState.cal.dstPts = [];
      renderCalOverlays();
    });
    $('#btn-cal-clear-saved')?.addEventListener('click', async () => {
      if (!mState.cal.camId) return;
      try {
        mState.map = await api(`/api/map/calibrate/${encodeURIComponent(mState.cal.camId)}`, { method: 'DELETE' });
        mState.cal.srcPts = [];
        mState.cal.dstPts = [];
        renderCalOverlays();
        renderMap();
        toast('Cleared calibration (using approx LoS cone fallback)');
      } catch (err) { toast(err.message, 'error'); }
    });
    $('#btn-cal-save')?.addEventListener('click', async () => {
      if (!mState.cal.camId || mState.cal.srcPts.length !== 4 || mState.cal.dstPts.length !== 4) return;
      try {
        mState.map = await api(`/api/map/calibrate/${encodeURIComponent(mState.cal.camId)}`, {
          method: 'POST',
          body: { srcPoints: mState.cal.srcPts, dstPoints: mState.cal.dstPts }
        });
        $('#modal-map-calibrate').hidden = true;
        renderMap();
        toast('Saved 4-point ground calibration!');
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  function estimateCameraCondition() {
    const media = document.querySelector('#camera-grid .cam-tile video, #camera-grid .cam-tile img.cam-media');
    if (!media) return null;
    try {
      const c = document.createElement('canvas');
      c.width = 48; c.height = 27;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(media, 0, 0, 48, 27);
      const data = ctx.getImageData(0, 0, 48, 27).data;
      let lumSum = 0, satSum = 0, lumSq = 0;
      const n = 48 * 27;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        lumSum += lum;
        lumSq += lum * lum;
        satSum += Math.max(r, g, b) - Math.min(r, g, b);
      }
      const meanLum = lumSum / n;
      const meanSat = satSum / n;
      const stdLum = Math.sqrt(Math.max(0, lumSq / n - meanLum * meanLum));
      const isIr = meanSat < 6;
      const isNight = isIr || meanLum < 52;
      const isHazy = !isNight && stdLum < 30 && meanLum > 110;
      return {
        isIr, isNight, isHazy,
        meanLum: Math.round(meanLum),
        label: isIr ? 'IR Night' : (isNight ? 'Low Light' : (isHazy ? 'Hazy / Fog?' : (meanLum > 155 ? 'Bright Sun' : 'Day / Shade')))
      };
    } catch {
      return null;
    }
  }

  function resolveOverlayMode() {
    const pref = mState.map?.weatherFilter || 'auto';
    if (pref !== 'auto') return pref;
    const w = mState.env?.weather;
    const s = mState.env?.solar;
    const camEst = estimateCameraCondition();
    if (w?.kind && ['rain', 'snow', 'fog', 'storm'].includes(w.kind)) return w.kind === 'storm' ? 'rain' : w.kind;
    if (camEst?.isNight) return 'night';
    if (camEst?.isHazy) return 'fog';
    if (s?.phase === 'night') return 'night';
    if (['dusk', 'golden'].includes(s?.phase) || (w?.cloudCoverPct ?? 0) >= 65) return 'shade';
    return 'sun';
  }

  function applyEnvironmentOverlay() {
    const wrap = $('#map-canvas-wrap');
    if (!wrap) return;
    let overlay = $('#map-weather-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'map-weather-overlay';
      overlay.className = 'map-weather-overlay';
      wrap.appendChild(overlay);
    }
    let sunBadge = $('#map-sun-badge');
    if (!sunBadge) {
      sunBadge = document.createElement('div');
      sunBadge.id = 'map-sun-badge';
      sunBadge.className = 'map-sun-badge';
      wrap.appendChild(sunBadge);
    }
    const mode = resolveOverlayMode();
    overlay.className = `map-weather-overlay${mode === 'off' ? '' : ` mode-${mode}`}`;
    const s = mState.env?.solar;
    const m = mState.env?.moon;
    const w = mState.env?.weather;
    const camEst = estimateCameraCondition();
    const parts = [];
    if (s) parts.push(`${s.phase === 'night' ? '🌙' : s.phase === 'dusk' || s.phase === 'golden' ? '🌆' : '☀'} ${s.azimuthDeg ?? '--'}° / ${s.elevationDeg ?? '--'}°`);
    if (m) parts.push(`${m.emoji} ${m.illuminationPct}% ${m.azimuthDeg ?? '--'}°${m.isUp ? '' : ' (down)'}`);
    if (w?.tempF !== undefined && w?.tempF !== null) parts.push(`${Math.round(w.tempF)}°F`);
    if (w?.windMph !== undefined && w?.windMph !== null) parts.push(`💨 ${Math.round(w.windMph)} mph`);
    if (camEst) parts.push(`Cam: ${camEst.label}`);
    sunBadge.textContent = parts.join(' · ') || `Filter: ${mode}`;

    const envBar = $('#map-env-bar');
    if (envBar) {
      const sel = $('#map-weather-filter', envBar);
      if (sel && mState.map?.weatherFilter) sel.value = mState.map.weatherFilter;
      const pinChk = $('#map-pin-alerts', envBar);
      if (pinChk) pinChk.checked = mState.map?.pinAlerts !== false;
      const latIn = $('#map-lat-in', envBar);
      const lonIn = $('#map-lon-in', envBar);
      if (latIn && document.activeElement !== latIn) latIn.value = mState.map?.lat ?? '';
      if (lonIn && document.activeElement !== lonIn) lonIn.value = mState.map?.lon ?? '';
      const infoSpan = $('#map-env-summary', envBar);
      if (infoSpan) {
        const chunks = [];
        if (w?.label) chunks.push(w.label);
        if (m) chunks.push(`${m.emoji} ${m.phaseName} (${m.illuminationPct}%)`);
        if (camEst) chunks.push(`Cam sees: ${camEst.label}`);
        if (w?.advisory) chunks.push(w.advisory);
        infoSpan.textContent = chunks.join(' · ') || 'Set rough Lat/Lon for live weather';
        infoSpan.className = `map-env-pill${w?.advisory ? ' advisory' : ''}`;
      }
    }
  }

  async function refreshEnvironment() {
    try {
      mState.env = await api('/api/map/environment');
      renderMap();
      applyEnvironmentOverlay();
    } catch { /* ignore */ }
  }

  async function refreshAllMapData(notify = false) {
    try {
      const [mapData, stateData, envData] = await Promise.all([
        api('/api/map'),
        api('/api/state'),
        api('/api/map/environment').catch(() => mState.env)
      ]);
      mState.map = mapData;
      mState.objects = mapData.objects || [];
      mState.cameras = stateData.cameras || mState.cameras;
      mState.identities = stateData.identities || mState.identities;
      mState.env = envData;
      renderMap();
      applyEnvironmentOverlay();
      if (mState.activeObjectId) renderInfoPacket();
      if (notify) toast('Refreshed Property Map, objects & weather');
    } catch (err) {
      if (notify) toast(err.message, 'error');
    }
  }

  async function setWeatherFilter(filter) {
    const allowed = ['auto', 'sun', 'shade', 'night', 'rain', 'snow', 'fog', 'off'];
    if (!allowed.includes(filter)) return;
    try {
      mState.map = await api('/api/map', { method: 'PUT', body: { weatherFilter: filter } });
      applyEnvironmentOverlay();
    } catch (err) { toast(err.message, 'error'); }
  }

  function bindEnvControls() {
    $('#btn-map-refresh')?.addEventListener('click', () => refreshAllMapData(true));
    $('#map-weather-filter')?.addEventListener('change', (e) => setWeatherFilter(e.target.value));
    $('#map-pin-alerts')?.addEventListener('change', async (e) => {
      try {
        mState.map = await api('/api/map', { method: 'PUT', body: { pinAlerts: e.target.checked } });
        toast(e.target.checked ? 'Danger/Alert pins will stay on map until cleared' : 'All map pins expire after 2 min');
      } catch (err) { toast(err.message, 'error'); }
    });
    $('#btn-map-save-loc')?.addEventListener('click', async () => {
      const latRaw = $('#map-lat-in')?.value.trim();
      const lonRaw = $('#map-lon-in')?.value.trim();
      try {
        mState.map = await api('/api/map', {
          method: 'PUT',
          body: { lat: latRaw === '' ? null : Number(latRaw), lon: lonRaw === '' ? null : Number(lonRaw) }
        });
        await refreshEnvironment();
        toast('Saved rough location for sun & live weather');
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  window.EseeMapV4 = {
    refresh: () => refreshAllMapData(true),
    setWeatherFilter
  };

  async function init() {
    bindEvents();
    bindEnvControls();
    connectSse();
    try {
      const [mapData, stateData] = await Promise.all([api('/api/map'), api('/api/state')]);
      mState.map = mapData;
      mState.objects = mapData.objects || [];
      mState.cameras = stateData.cameras || [];
      mState.identities = stateData.identities || [];
      mState.emergency = stateData.emergency || { active: false };
      const bridgeState = window.EseeBridge?.getState();
      mState.selectedCameraId = bridgeState?.selectedCameraId || mState.cameras[0]?.id || null;
      mState.layout = bridgeState?.layout || stateData.defaultLayout || 'focus';
      applyEmergencyUi();
      renderMap();
      refreshEnvironment();
      // Periodic 5s fade-after-30s / expire-at-2min check & camera condition update
      if (!mState.fadeTimer) {
        mState.fadeTimer = setInterval(async () => {
          const pinAlerts = mState.map?.pinAlerts !== false;
          const now = Date.now();
          let needResync = false;
          for (const o of mState.objects) {
            const age = now - (o.updatedAtMs || new Date(o.updatedAt || now).getTime());
            const isPinned = pinAlerts && (o.statusTag === 'danger' || o.statusTag === 'restricted' || o.alertTier === 'alert');
            if (age > 120000 && !isPinned) needResync = true;
          }
          if (needResync) {
            const res = await api('/api/map/objects').catch(() => null);
            if (res?.objects) mState.objects = res.objects;
          }
          if (mState.objects.length) renderMap();
          applyEnvironmentOverlay();
        }, 5000);
      }
      if (!mState.envTimer) {
        mState.envTimer = setInterval(refreshEnvironment, 5 * 60 * 1000);
      }
    } catch (err) {
      console.warn('Property Map init warning:', err.message);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(init, 120));
  } else {
    setTimeout(init, 120);
  }
})();
