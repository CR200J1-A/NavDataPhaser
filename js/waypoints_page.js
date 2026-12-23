const CAT_META = {
  enroute: { label: '航路点', color: '#d97706', radius: 3.0 },
  navaid: { label: '导航台', color: '#059669', radius: 4.0 },
  p_fix: { label: 'P代号点', color: '#0284c7', radius: 2.5 },
};

// Basemaps
const WhiteGridLayer = L.GridLayer.extend({
  createTile() {
    const tile = document.createElement('canvas');
    tile.width = 256;
    tile.height = 256;
    const ctx = tile.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 256, 256);
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.strokeRect(0, 0, 256, 256);
    ctx.strokeStyle = '#f1f5f9';
    ctx.beginPath();
    ctx.moveTo(128, 0);
    ctx.lineTo(128, 256);
    ctx.moveTo(0, 128);
    ctx.lineTo(256, 128);
    ctx.stroke();
    return tile;
  },
});

const WhitePlainLayer = L.GridLayer.extend({
  createTile() {
    const tile = document.createElement('canvas');
    tile.width = 256;
    tile.height = 256;
    const ctx = tile.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 256, 256);
    return tile;
  },
});

const BingSatelliteLayer = L.TileLayer.extend({
  getTileUrl(coords) {
    let q = '';
    for (let i = coords.z; i > 0; i--) {
      let d = 0;
      const mask = 1 << (i - 1);
      if ((coords.x & mask) !== 0) d += 1;
      if ((coords.y & mask) !== 0) d += 2;
      q += d;
    }
    const s = (coords.x + coords.y) & 3;
    return `https://ecn.t${s}.tiles.virtualearth.net/tiles/a${q}.jpeg?g=1`;
  },
});

const BASEMAPS = {
  whiteGrid: new WhiteGridLayer(),
  whitePlain: new WhitePlainLayer(),
  esriTopo: L.tileLayer(
    'https://mt{s}.google.com/vt/lyrs=p&x={x}&y={y}&z={z}',
    { subdomains: ['0', '1', '2', '3'], attribution: '&copy; Google Terrain', maxZoom: 18 }
  ),
  osm: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; OpenStreetMap contributors',
    maxZoom: 19,
  }),
  satellite: new BingSatelliteLayer('', {
    attribution: '&copy; Microsoft Bing',
    maxZoom: 19,
  }),
};

const map = L.map('map', {
  center: [35.5, 105.0],
  zoom: 5,
  zoomControl: true,
  attributionControl: false,
  layers: [BASEMAPS.whiteGrid],
});

let currentBasemap = BASEMAPS.whiteGrid;
const canvasRenderer = L.canvas({ padding: 0.5, tolerance: 10 });
const sectorsLayer = L.layerGroup().addTo(map);
const sectorLabelsLayer = L.layerGroup().addTo(map);
const airspaceLayer = L.layerGroup().addTo(map);
const airwaysLayer = L.layerGroup().addTo(map);
const airportsLayer = L.layerGroup().addTo(map);
const waypointsLayer = L.layerGroup().addTo(map);
const labelsLayer = L.layerGroup().addTo(map);
const highlightLayer = L.layerGroup().addTo(map);

// State
const state = {
  allWaypoints: [], // decoded objects
  filtered: [],
  catFilter: 'all',
  search: '',
  inViewOnly: false,
  showLabels: true,
  showAirways: true,
  showSectors: true,
  showAirspace: true,
  showAirports: false,
  airwaysLoaded: false,
  sectorsLoaded: false,
  airspaceLoaded: false,
  airportsLoaded: false,
  airwaysData: null,
  sectorsData: null,
  airspaceData: null,
  airportsData: null,
};

// DOM
const searchInput = document.getElementById('searchInput');
const btnClearSearch = document.getElementById('btnClearSearch');
const categoryFilters = document.getElementById('categoryFilters');
const chkInViewOnly = document.getElementById('chkInViewOnly');
const matchCountEl = document.getElementById('matchCount');
const zoomHintEl = document.getElementById('zoomHint');
const waypointList = document.getElementById('waypointList');
const btnToggleAirways = document.getElementById('btnToggleAirways');
const btnToggleSectors = document.getElementById('btnToggleSectors');
const btnToggleAirspace = document.getElementById('btnToggleAirspace');
const btnToggleAirports = document.getElementById('btnToggleAirports');
const btnToggleLabels = document.getElementById('btnToggleLabels');
const btnZoomChina = document.getElementById('btnZoomChina');
const basemapSelect = document.getElementById('basemapSelect');
const cursorCoords = document.getElementById('cursorCoords');

function toDms(val, posChar, negChar) {
  const hemi = val >= 0 ? posChar : negChar;
  const abs = Math.abs(val);
  const d = Math.floor(abs);
  const mFloat = (abs - d) * 60;
  const m = Math.floor(mFloat);
  const s = ((mFloat - m) * 60).toFixed(1).padStart(4, '0');
  return `${hemi}${String(d).padStart(posChar === 'N' ? 2 : 3, '0')}°${String(m).padStart(2, '0')}'${s}"`;
}

function openWaypointPopup(w, fly = false) {
  highlightLayer.clearLayers();
  const meta = CAT_META[w.cat] || CAT_META.other;

  L.circleMarker([w.lat, w.lon], {
    radius: 7,
    color: '#0f172a',
    fillColor: meta.color,
    fillOpacity: 1,
    weight: 2.2,
  }).addTo(highlightLayer);

  if (fly) {
    map.flyTo([w.lat, w.lon], Math.max(map.getZoom(), 9), { duration: 0.5 });
  }

  const title = w.name ? `${w.id} · ${w.name}` : w.id;
  L.popup({ maxWidth: 320 })
    .setLatLng([w.lat, w.lon])
    .setContent(`
      <div class="wp-popup">
        <div class="wp-popup-header">
          <span class="wp-popup-id">${title}</span>
          <span class="wp-popup-cat" style="background:${meta.color}22;color:${meta.color};border:1px solid ${meta.color}55">${meta.label}</span>
        </div>
        <div class="wp-popup-grid">
          <span class="wp-popup-label">WGS-84</span><span class="wp-popup-val">${w.coord}</span>
          <span class="wp-popup-label">十进制度</span><span class="wp-popup-val">${w.lat.toFixed(5)}, ${w.lon.toFixed(5)}</span>
          ${w.freq ? `<span class="wp-popup-label">频率/波道</span><span class="wp-popup-val">${w.freq}${w.ch ? ` / ${w.ch}` : ''}</span>` : ''}
          ${w.elev ? `<span class="wp-popup-label">台站标高</span><span class="wp-popup-val">${w.elev}</span>` : ''}
          ${w.airways ? `<span class="wp-popup-label">途径航路</span><span class="wp-popup-val">${w.airways}</span>` : ''}
        </div>
      </div>
    `)
    .openOn(map);
}

function applyFilters() {
  const q = state.search.trim().toLowerCase();
  const bounds = state.inViewOnly ? map.getBounds() : null;

  state.filtered = state.allWaypoints.filter((w) => {
    if (state.catFilter !== 'all' && w.cat !== state.catFilter) return false;
    if (bounds && !bounds.contains([w.lat, w.lon])) return false;
    if (q) {
      if (!w._search.includes(q)) return false;
    }
    return true;
  });

  matchCountEl.textContent = state.filtered.length.toLocaleString();
  renderList();
  renderCanvasPoints();
  renderSmartLabels();
}

function renderList() {
  const list = state.filtered;
  if (!list.length) {
    waypointList.innerHTML = `<div class="empty-state">没有匹配的航路点</div>`;
    return;
  }

  const MAX_ROWS = 200;
  const slice = list.slice(0, MAX_ROWS);
  const frag = document.createDocumentFragment();

  for (const w of slice) {
    const meta = CAT_META[w.cat] || CAT_META.enroute;
    const sub = [w.name, w.freq, w.airways ? `航路:${w.airways}` : ''].filter(Boolean).join(' · ');
    const dotClass = w.cat === 'p_fix' ? 'dot-terminal' : `dot-${w.cat}`;
    const row = document.createElement('div');
    row.className = 'wp-row';
    row.innerHTML = `
      <div class="wp-id">
        <span class="dot ${dotClass}"></span>
        <span>${w.id}</span>
      </div>
      <div class="wp-coord" title="${w.coord}">
        ${w.coord}
        ${sub ? `<span class="wp-sub">${sub}</span>` : ''}
      </div>
      <div class="wp-src">${meta.label}</div>
    `;
    row.addEventListener('click', () => openWaypointPopup(w, true));
    frag.appendChild(row);
  }

  if (list.length > MAX_ROWS) {
    const more = document.createElement('div');
    more.className = 'empty-state';
    more.textContent = `列表仅展示前 ${MAX_ROWS} 条（共 ${list.length.toLocaleString()} 条），请输入关键词缩小范围`;
    frag.appendChild(more);
  }

  waypointList.innerHTML = '';
  waypointList.appendChild(frag);
}

function renderCanvasPoints() {
  waypointsLayer.clearLayers();
  for (const w of state.filtered) {
    const meta = CAT_META[w.cat] || CAT_META.other;
    const cm = L.circleMarker([w.lat, w.lon], {
      renderer: canvasRenderer,
      radius: meta.radius,
      color: meta.color,
      fillColor: meta.color,
      fillOpacity: 0.82,
      weight: 0.8,
    });
    cm.on('click', (e) => {
      L.DomEvent.stopPropagation(e);
      openWaypointPopup(w, false);
    });
    cm.addTo(waypointsLayer);
  }
}

function renderSmartLabels() {
  labelsLayer.clearLayers();
  if (!state.showLabels) return;

  const zoom = map.getZoom();
  const bounds = map.getBounds();
  const inView = state.filtered.filter((w) => bounds.contains([w.lat, w.lon]));

  zoomHintEl.textContent =
    inView.length <= 180 || zoom >= 8
      ? `视野内 ${inView.length} 点 (已显示标签)`
      : `视野内 ${inView.length} 点 (放大至 Z8+ 显示标签)`;

  if (inView.length > 220 && zoom < 8) return;

  const toLabel = inView.slice(0, 260);
  for (const w of toLabel) {
    L.marker([w.lat, w.lon], {
      interactive: false,
      icon: L.divIcon({
        className: 'wp-label-tooltip',
        html: w.id,
        iconAnchor: [-6, 8],
      }),
    }).addTo(labelsLayer);
  }
}

map.on('moveend zoomend', () => {
  if (state.inViewOnly) {
    applyFilters();
  } else {
    renderSmartLabels();
  }
  renderSectorLabels();
});

map.on('click', () => {
  highlightLayer.clearLayers();
  map.closePopup();
});

map.on('mousemove', (e) => {
  const { lat, lng } = e.latlng;
  cursorCoords.textContent = `WGS-84: ${toDms(lat, 'N', 'S')} ${toDms(lng, 'E', 'W')} (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
});

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371.0088;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function pointToSegDistSq(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return (px - ax) ** 2 + (py - ay) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return (px - projX) ** 2 + (py - projY) ** 2;
}

function formatDirText(dir, id1, id2) {
  if (dir === '↓↑' || dir === '↑↓') return '↓↑ 双向';
  if (dir === '↓') return `↓ 单向 (${id1} → ${id2})`;
  if (dir === '↑') return `↑ 单向 (${id2} → ${id1})`;
  return dir || '未标注';
}

function inspectAirwaySegment(aw, clickLatLng) {
  highlightLayer.clearLayers();
  const pts = aw.p || [];
  if (pts.length < 2) return;

  // Find closest segment index i (pts[i] -> pts[i+1])
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const d = pointToSegDistSq(
      clickLatLng.lng,
      clickLatLng.lat,
      pts[i][2],
      pts[i][1],
      pts[i + 1][2],
      pts[i + 1][1]
    );
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }

  const p1 = pts[bestIdx];
  const p2 = pts[bestIdx + 1];
  const seg = (aw.g && aw.g[bestIdx]) || ['', null, null, '', ''];
  const [dir, rawKm, rawNm, mea, navSpec] = seg;

  const km = rawKm != null ? rawKm : Math.round(haversineKm(p1[1], p1[2], p2[1], p2[2]));
  const nm = rawNm != null ? rawNm : Math.round(km / 1.852);

  // Find all co-located airways sharing the exact same segment (p1 <-> p2)
  const sharedCodes = new Set([aw.c]);
  if (state.airwaysData) {
    for (const other of state.airwaysData.airways) {
      if (other.c === aw.c) continue;
      for (let k = 0; k < other.p.length - 1; k++) {
        const a = other.p[k][0];
        const b = other.p[k + 1][0];
        if ((a === p1[0] && b === p2[0]) || (a === p2[0] && b === p1[0])) {
          sharedCodes.add(other.c);
          break;
        }
      }
    }
  }

  // Softly highlight the full parent airway in blue, and the clicked segment in bright orange-red
  L.polyline(
    pts.map((pt) => [pt[1], pt[2]]),
    { color: '#0284c7', weight: 2.6, opacity: 0.75, dashArray: '5 5', interactive: false }
  ).addTo(highlightLayer);

  L.polyline(
    [
      [p1[1], p1[2]],
      [p2[1], p2[2]],
    ],
    { color: '#ea580c', weight: 4.8, opacity: 0.96, interactive: false }
  ).addTo(highlightLayer);

  for (const ep of [p1, p2]) {
    L.circleMarker([ep[1], ep[2]], {
      radius: 5.5,
      color: '#ea580c',
      fillColor: '#ffffff',
      fillOpacity: 1,
      weight: 2.2,
      interactive: false,
    })
      .bindTooltip(ep[0], { permanent: true, direction: 'top', offset: [0, -5], className: 'wp-label-tooltip' })
      .addTo(highlightLayer);
  }

  L.popup({ maxWidth: 330 })
    .setLatLng(clickLatLng)
    .setContent(`
      <div class="wp-popup">
        <div class="wp-popup-header">
          <span class="wp-popup-id">${p1[0]} ↔ ${p2[0]}</span>
          <span class="wp-popup-cat" style="background:#ea580c22;color:#fb923c;border:1px solid #ea580c55">${aw.c} 航段</span>
        </div>
        <div class="wp-popup-grid">
          <span class="wp-popup-label">所属航路</span><span class="wp-popup-val">${[...sharedCodes].join(' / ')} (${aw.s}系列)</span>
          <span class="wp-popup-label">航段长度</span><span class="wp-popup-val">${km} km (${nm} NM)</span>
          <span class="wp-popup-label">最低高度</span><span class="wp-popup-val">${mea ? `${mea} m (MEA)` : '未公布 / 按管制'}</span>
          <span class="wp-popup-label">航段方向</span><span class="wp-popup-val">${formatDirText(dir, p1[0], p2[0])}</span>
          ${navSpec ? `<span class="wp-popup-label">导航规范</span><span class="wp-popup-val">${navSpec}</span>` : ''}
          <span class="wp-popup-label">航路全线</span><span class="wp-popup-val">${pts[0][0]} → ${pts[pts.length - 1][0]} (${pts.length}点)</span>
        </div>
      </div>
    `)
    .openOn(map);
}

async function renderAirwaysOverlay() {
  airwaysLayer.clearLayers();
  if (!state.showAirways) return;
  if (!state.airwaysLoaded) {
    const resp = await fetch('./data/china_airways.json');
    if (resp.ok) {
      state.airwaysData = await resp.json();
      state.airwaysLoaded = true;
    }
  }
  if (!state.airwaysData) return;

  for (const aw of state.airwaysData.airways) {
    const latlngs = aw.p.map((pt) => [pt[1], pt[2]]);
    const isMajor = ['A', 'B', 'G', 'R', 'RNAV'].includes(aw.s);
    const line = L.polyline(latlngs, {
      renderer: canvasRenderer,
      color: aw.s === 'RNAV' ? '#9333ea' : isMajor ? '#0284c7' : '#94a3b8',
      weight: isMajor ? 1.8 : 1.1,
      opacity: isMajor ? 0.6 : 0.38,
      dashArray: aw.s === 'RNAV' ? '5 4' : null,
      interactive: true,
    });
    line.on('click', (e) => {
      L.DomEvent.stopPropagation(e);
      inspectAirwaySegment(aw, e.latlng);
    });
    line.addTo(airwaysLayer);
  }
}

const AIRSPACE_STYLES = {
  P: { color: '#dc2626', fillColor: '#dc2626', fillOpacity: 0.22, dashArray: null, label: '禁区' },
  R: { color: '#ea580c', fillColor: '#ea580c', fillOpacity: 0.16, dashArray: '6 4', label: '限制区' },
  D: { color: '#9333ea', fillColor: '#9333ea', fillOpacity: 0.16, dashArray: '3 4', label: '危险区' },
};

async function renderAirspaceOverlay() {
  airspaceLayer.clearLayers();
  if (!state.showAirspace) return;
  if (!state.airspaceLoaded) {
    const resp = await fetch('./data/china_airspace.json');
    if (resp.ok) {
      state.airspaceData = await resp.json();
      state.airspaceLoaded = true;
    }
  }
  if (!state.airspaceData) return;

  for (const z of state.airspaceData.zones || []) {
    const st = AIRSPACE_STYLES[z.kind] || AIRSPACE_STYLES.R;
    const layer =
      z.shape === 'circle'
        ? L.circle(z.center, {
            radius: z.radiusM,
            color: st.color,
            fillColor: st.fillColor,
            fillOpacity: st.fillOpacity,
            weight: 1.6,
            dashArray: st.dashArray,
          })
        : L.polygon(z.points, {
            color: st.color,
            fillColor: st.fillColor,
            fillOpacity: st.fillOpacity,
            weight: 1.6,
            dashArray: st.dashArray,
          });

    layer.bindTooltip(`${z.id} (${z.label} · ${z.lower}~${z.upper})`, { sticky: true });
    layer.bindPopup(`
      <div class="wp-popup">
        <div class="wp-popup-header">
          <span class="wp-popup-id">${z.id}</span>
          <span class="wp-popup-cat" style="background:${st.color}22;color:${st.color};border:1px solid ${st.color}55">${z.label}</span>
        </div>
        <div class="wp-popup-grid">
          <span class="wp-popup-label">高度上限</span><span class="wp-popup-val">${z.upper}${/^\d/.test(z.upper) ? ' m' : ''}</span>
          <span class="wp-popup-label">高度下限</span><span class="wp-popup-val">${z.lower}${/^\d/.test(z.lower) ? ' m' : ''}</span>
          ${z.shape === 'circle' ? `<span class="wp-popup-label">半径</span><span class="wp-popup-val">${(z.radiusM / 1000).toFixed(1)} km</span>` : ''}
        </div>
        ${z.remarks ? `<div class="wp-popup-remarks">${z.remarks}</div>` : ''}
      </div>
    `);
    layer.addTo(airspaceLayer);
  }
}

// Optional Background Overlays
btnToggleAirways.addEventListener('click', async () => {
  state.showAirways = !state.showAirways;
  btnToggleAirways.classList.toggle('active', state.showAirways);
  await renderAirwaysOverlay();
});

function pointInPolygon(lat, lon, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const yi = ring[i][0], xi = ring[i][1];
    const yj = ring[j][0], xj = ring[j][1];
    const intersect = (yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function showOverlappingSectorsPopup(latlng, fallbackSector) {
  const hits = (state.sectorsData?.sectors || []).filter((s) =>
    pointInPolygon(latlng.lat, latlng.lng, s.points)
  );
  const list = hits.length > 0 ? hits : [fallbackSector];

  highlightLayer.clearLayers();
  const palette = ['#0f766e', '#0284c7', '#9333ea', '#d97706'];
  list.forEach((s, idx) => {
    const col = palette[idx % palette.length];
    L.polygon(s.points, {
      color: col,
      weight: idx === 0 ? 3 : 2.2,
      dashArray: idx === 0 ? null : '6 4',
      fillColor: col,
      fillOpacity: idx === 0 ? 0.14 : 0.08,
      interactive: false,
    }).addTo(highlightLayer);
  });

  const sectionsHtml = list
    .map((s, idx) => {
      const col = palette[idx % palette.length];
      const primaryFreq = s.freqs && s.freqs.length ? s.freqs.join(' / ') : '未公布';
      const backupFreq = s.backupFreqs && s.backupFreqs.length ? s.backupFreqs.join(' / ') : '';
      return `
        <div class="wp-popup" style="${idx > 0 ? 'margin-top:10px;padding-top:10px;border-top:1px dashed #334155;' : ''}">
          <div class="wp-popup-header">
            <span class="wp-popup-id" style="font-size:13.5px;">
              <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${col};margin-right:5px;"></span>${s.name}
            </span>
            <span class="wp-popup-cat" style="background:${col}22;color:${col};border:1px solid ${col}66">${s.code}</span>
          </div>
          <div class="wp-popup-grid">
            <span class="wp-popup-label">主用频率</span><span class="wp-popup-val" style="color:#34d399;font-weight:700;">${primaryFreq}</span>
            ${backupFreq ? `<span class="wp-popup-label">备用频率</span><span class="wp-popup-val">${backupFreq}</span>` : ''}
            ${s.callsign ? `<span class="wp-popup-label">呼号</span><span class="wp-popup-val">${s.callsign}</span>` : ''}
            ${s.acc ? `<span class="wp-popup-label">区域管制</span><span class="wp-popup-val">${s.acc}</span>` : ''}
            ${s.hours ? `<span class="wp-popup-label">服务时间</span><span class="wp-popup-val">${s.hours}</span>` : ''}
            ${s.vertical ? `<span class="wp-popup-label">高度范围</span><span class="wp-popup-val">${s.vertical}</span>` : ''}
          </div>
        </div>
      `;
    })
    .join('');

  const headerNote =
    list.length > 1
      ? `<div style="font-size:11px;color:#38bdf8;margin-bottom:8px;font-weight:600;">该位置垂直重叠 ${list.length} 个管制扇区（不同高度层）</div>`
      : '';

  L.popup({ maxWidth: 360 })
    .setLatLng(latlng)
    .setContent(`<div style="max-height:360px;overflow-y:auto;">${headerNote}${sectionsHtml}</div>`)
    .openOn(map);
}

async function renderSectorsOverlay() {
  sectorsLayer.clearLayers();
  sectorLabelsLayer.clearLayers();
  if (!state.showSectors) return;
  if (!state.sectorsLoaded) {
    const resp = await fetch('./data/china_sectors.json');
    if (resp.ok) {
      state.sectorsData = await resp.json();
      state.sectorsLoaded = true;
    }
  }
  if (!state.sectorsData) return;

  for (const s of state.sectorsData.sectors || []) {
    const primaryFreq = s.freqs && s.freqs.length ? s.freqs.join(' / ') : '未公布';

    const poly = L.polygon(s.points, {
      renderer: canvasRenderer,
      color: '#0f766e',
      weight: 1.2,
      opacity: 0.65,
      dashArray: '6 4',
      fillColor: '#14b8a6',
      fillOpacity: 0.04,
      interactive: true,
    });

    poly.bindTooltip(`${s.name} (${s.code}) · ${primaryFreq}`, { sticky: true });
    poly.on('click', (e) => {
      L.DomEvent.stopPropagation(e);
      showOverlappingSectorsPopup(e.latlng, s);
    });
    poly.addTo(sectorsLayer);
  }

  renderSectorLabels();
}

function renderSectorLabels() {
  sectorLabelsLayer.clearLayers();
  if (!state.showSectors || !state.sectorsData) return;
  if (map.getZoom() < 6) return;

  const bounds = map.getBounds();
  const visible = state.sectorsData.sectors.filter(
    (s) => s.center && bounds.contains(s.center) && s.freqs && s.freqs.length > 0
  );

  for (const s of visible.slice(0, 80)) {
    const freqShort = s.freqs[0].replace(/\s*MHz/i, '');
    L.marker(s.center, {
      interactive: false,
      icon: L.divIcon({
        className: 'sector-freq-label',
        html: `${s.name} ${freqShort}`,
        iconAnchor: [40, 8],
      }),
    }).addTo(sectorLabelsLayer);
  }
}

btnToggleSectors.addEventListener('click', async () => {
  state.showSectors = !state.showSectors;
  btnToggleSectors.classList.toggle('active', state.showSectors);
  await renderSectorsOverlay();
});

btnToggleAirspace.addEventListener('click', async () => {
  state.showAirspace = !state.showAirspace;
  btnToggleAirspace.classList.toggle('active', state.showAirspace);
  await renderAirspaceOverlay();
});

btnToggleAirports.addEventListener('click', async () => {
  state.showAirports = !state.showAirports;
  btnToggleAirports.classList.toggle('active', state.showAirports);
  airportsLayer.clearLayers();
  if (!state.showAirports) return;

  if (!state.airportsLoaded) {
    const resp = await fetch('./data/china_airports.json');
    if (resp.ok) {
      state.airportsData = await resp.json();
      state.airportsLoaded = true;
    }
  }
  if (!state.airportsData) return;

  for (const ap of state.airportsData.airports) {
    const cm = L.circleMarker([ap.lat, ap.lon], {
      renderer: canvasRenderer,
      radius: 4.5,
      color: '#1e3a8a',
      fillColor: '#ffffff',
      fillOpacity: 1,
      weight: 2,
    });
    cm.bindTooltip(`${ap.icao} ${ap.name}`, { direction: 'top' });
    cm.addTo(airportsLayer);
  }
});

btnToggleLabels.addEventListener('click', () => {
  state.showLabels = !state.showLabels;
  btnToggleLabels.classList.toggle('active', state.showLabels);
  renderSmartLabels();
});

btnZoomChina.addEventListener('click', () => {
  map.fitBounds([[17.5, 74.0], [52.5, 134.5]], { padding: [20, 20] });
});

basemapSelect.addEventListener('change', (e) => {
  const next = BASEMAPS[e.target.value];
  if (next && next !== currentBasemap) {
    map.removeLayer(currentBasemap);
    next.addTo(map);
    currentBasemap = next;
  }
});

// Filters & Search
let searchTimer = null;
searchInput.addEventListener('input', () => {
  state.search = searchInput.value;
  btnClearSearch.classList.toggle('hidden', !state.search);
  clearTimeout(searchTimer);
  searchTimer = setTimeout(applyFilters, 150);
});

btnClearSearch.addEventListener('click', () => {
  state.search = '';
  searchInput.value = '';
  btnClearSearch.classList.add('hidden');
  applyFilters();
});

categoryFilters.querySelectorAll('.pill').forEach((pill) => {
  pill.addEventListener('click', () => {
    state.catFilter = pill.dataset.cat;
    categoryFilters.querySelectorAll('.pill').forEach((p) => p.classList.remove('active'));
    pill.classList.add('active');
    applyFilters();
  });
});

chkInViewOnly.addEventListener('change', () => {
  state.inViewOnly = chkInViewOnly.checked;
  applyFilters();
});

// Export
function downloadFile(content, fileName, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}

document.getElementById('btnExportJson').addEventListener('click', () => {
  const out = state.filtered.map(({ _search, ...rest }) => rest);
  downloadFile(JSON.stringify({ count: out.length, waypoints: out }, null, 2), 'china_waypoints.json', 'application/json');
});

document.getElementById('btnExportCsv').addEventListener('click', () => {
  const header = 'ID,Latitude,Longitude,Coord,Category,Name,Frequency,Channel,Airways,Elevation';
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = state.filtered.map((w) =>
    [w.id, w.lat, w.lon, w.coord, w.cat, w.name, w.freq, w.ch, w.airways, w.elev].map(esc).join(',')
  );
  downloadFile('\uFEFF' + [header, ...rows].join('\r\n'), 'china_enroute_waypoints.csv', 'text/csv;charset=utf-8');
});

document.getElementById('btnExportGeoJson').addEventListener('click', () => {
  const geo = {
    type: 'FeatureCollection',
    features: state.filtered.map((w) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [w.lon, w.lat] },
      properties: { id: w.id, cat: w.cat, name: w.name, freq: w.freq, airways: w.airways, elev: w.elev },
    })),
  };
  downloadFile(JSON.stringify(geo), 'china_enroute_waypoints.geojson', 'application/geo+json');
});

// Boot
async function boot() {
  const resp = await fetch('./data/china_waypoints.json');
  const data = await resp.json();

  state.allWaypoints = (data.waypoints || []).map((r) => {
    const obj = {
      id: r[0],
      lat: r[1],
      lon: r[2],
      cat: r[3],
      name: r[4],
      freq: r[5],
      ch: r[6],
      airways: r[7],
      elev: r[8],
      coord: r[9],
    };
    obj._search = `${obj.id} ${obj.name} ${obj.freq} ${obj.ch} ${obj.airways}`.toLowerCase();
    return obj;
  });

  for (const [k, v] of Object.entries(data.counts || {})) {
    const el = categoryFilters.querySelector(`[data-count="${k}"]`);
    if (el) el.textContent = v;
  }

  await Promise.all([renderSectorsOverlay(), renderAirspaceOverlay(), renderAirwaysOverlay()]);
  applyFilters();
}

boot();
