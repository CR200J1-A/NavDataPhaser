import {
  AIRCRAFT_PROFILES,
  distNm,
  buildAirwayGraph,
  listTerminalProcedures,
  extractTerminalTransitions,
  findFeasibleRoutes,
  buildCustomRouteLegs,
  parseAtcRouteString,
  evaluateFlightPlan,
  recommendAllAlternates,
} from './planner_engine.js';
import { calcTakeoffPerformance, calcLandingPerformance } from './perf_calc.js';
import { parseAdsbTrackText, fitAdsbToNaipRoute } from './adsb_fitter.js';
import { fetchChartPdfBytes, buildZipBlob, triggerBlobDownload } from './chart_loader.js';
import { initLiveTracker } from './live_tracker.js';

// Map Initialization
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
  satellite: new BingSatelliteLayer('', {
    attribution: '&copy; Microsoft Bing',
    maxZoom: 19,
  }),
};

const map = L.map('map', {
  center: [35.5, 110.0],
  zoom: 5,
  zoomControl: true,
  attributionControl: false,
  layers: [BASEMAPS.whiteGrid],
});

let currentBasemap = BASEMAPS.whiteGrid;
const canvasRenderer = L.canvas({ padding: 0.5 });
const pickCanvasRenderer = L.canvas({ padding: 0.5, tolerance: 10 });
const sectorsLayer = L.layerGroup().addTo(map);
const airspaceLayer = L.layerGroup().addTo(map);
const pickAirwaysLayer = L.layerGroup();
const pickWaypointsLayer = L.layerGroup();
const routesLayer = L.layerGroup().addTo(map);
const officialRouteLayer = L.layerGroup().addTo(map);
const customDraftLayer = L.layerGroup().addTo(map);
const adsbLayer = L.layerGroup().addTo(map);
const altLayer = L.layerGroup().addTo(map);

// Loaded Datasets
const data = {
  airports: [],
  airways: null,
  waypoints: [],
  airspace: [],
  sectors: [],
  c919Fcom: null,
  officialAirlines: null,
};

const state = {
  plans: [],
  selectedPlanIdx: 0,
  takeoffAlts: [],
  enrouteAlts: [],
  destAlts: [],
  selectedToAlt: null,
  selectedEnrAlt: null,
  selectedDestAlt: null,
  depAp: null,
  arrAp: null,
  depDetail: null,
  arrDetail: null,
  wxCache: {},
  windField3D: null,
  perfTab: 'DEP',
  showAirspace: true,
  showSectors: false,
  showOfficialRoutes: true,
  showCustomRoutes: true,
  routeSourceMode: 'official', // 'official' | 'custom'
  selectedOfficialIdx: 0,
  customRouteMode: false,
  customItems: [],
  customInsertAfterIdx: null,
  activeGraph: null,
};

// DOM
const inpDep = document.getElementById('inpDep');
const inpArr = document.getElementById('inpArr');
const selDepRwy = document.getElementById('selDepRwy');
const selArrRwy = document.getElementById('selArrRwy');
const selDepSid = document.getElementById('selDepSid');
const selArrStar = document.getElementById('selArrStar');
const airportOptions = document.getElementById('airportOptions');
const selAircraft = document.getElementById('selAircraft');
const selCruiseAlt = document.getElementById('selCruiseAlt');
const inpZfw = document.getElementById('inpZfw');
const inpCi = document.getElementById('inpCi');
const inpIsa = document.getElementById('inpIsa');
const inpWindDir = document.getElementById('inpWindDir');
const inpWindSpd = document.getElementById('inpWindSpd');
const chkAvoidRestricted = document.getElementById('chkAvoidRestricted');
const chkAvoidJointMilitary = document.getElementById('chkAvoidJointMilitary');
const btnFetchWind = document.getElementById('btnFetchWind');
const wind3dBadge = document.getElementById('wind3dBadge');
const plannerForm = document.getElementById('plannerForm');
const plannerStatus = document.getElementById('plannerStatus');
const routeCountBadge = document.getElementById('routeCountBadge');
const routeCards = document.getElementById('routeCards');
const toAltPills = document.getElementById('toAltPills');
const enrAltPills = document.getElementById('enrAltPills');
const destAltPills = document.getElementById('destAltPills');
const inpToAlt = document.getElementById('inpToAlt');
const inpEnrAlt = document.getElementById('inpEnrAlt');
const inpDestAlt = document.getElementById('inpDestAlt');
const warnToAlt = document.getElementById('warnToAlt');
const warnEnrAlt = document.getElementById('warnEnrAlt');
const warnDestAlt = document.getElementById('warnDestAlt');
const ofpKpis = document.getElementById('ofpKpis');
const ofpWarn = document.getElementById('ofpWarn');
const ofpRouteStr = document.getElementById('ofpRouteStr');
const ofpHandovers = document.getElementById('ofpHandovers');
const ofpTableBody = document.getElementById('ofpTableBody');
const btnCopyRoute = document.getElementById('btnCopyRoute');
const btnExportBriefing = document.getElementById('btnExportBriefing');
const selActiveOfpRoute = document.getElementById('selActiveOfpRoute');

function populateOfpRouteDropdown() {
  if (!selActiveOfpRoute) return;
  const dep = state.depAp?.icao || '';
  const arr = state.arrAp?.icao || '';
  const offItems = dep && arr ? (data.officialAirlines?.byPair?.[`${dep}-${arr}`] || []) : [];
  const autoPlans = state.plans || [];

  const groups = [];
  if (offItems.length) {
    const opts = offItems
      .map((item, idx) => `<option value="official:${idx}">[局方] ${item.n}${item.d ? ' · ' + item.d + 'km' : ''}</option>`)
      .join('');
    groups.push(`<optgroup label="📋 局方班机航路 (${offItems.length}条)">${opts}</optgroup>`);
  }
  const autoOnly = autoPlans
    .map((p, idx) => ({ p, idx }))
    .filter(({ p }) => !p.isCustom && !/^局方/.test(p.label || ''));
  if (autoOnly.length) {
    const opts = autoOnly
      .map(({ p, idx }) => `<option value="auto:${idx}">[自动] ${p.label || ('方案 ' + (idx + 1))} · ${Math.round((p.totalDistNm || 0) * 1.852)}km</option>`)
      .join('');
    groups.push(`<optgroup label="🧭 自动规划航路 (${autoOnly.length}条)">${opts}</optgroup>`);
  }
  const customIdx = autoPlans.findIndex((p) => p.isCustom);
  if (customIdx >= 0 && state.routeSourceMode === 'custom') {
    groups.push(`<optgroup label="✎ 自选航路"><option value="custom:${customIdx}">[自选] 当前自定义航路</option></optgroup>`);
  }

  if (!groups.length) {
    selActiveOfpRoute.innerHTML = `<option value="">等待规划航路...</option>`;
    return;
  }
  selActiveOfpRoute.innerHTML = groups.join('');

  if (state.routeSourceMode === 'official' && offItems.length) {
    const idx = Math.min(state.selectedOfficialIdx || 0, offItems.length - 1);
    selActiveOfpRoute.value = `official:${idx}`;
  } else if (state.routeSourceMode === 'custom' && customIdx >= 0) {
    selActiveOfpRoute.value = `custom:${customIdx}`;
  } else if (autoOnly.length) {
    const match = autoOnly.find(({ idx }) => idx === state.selectedPlanIdx) || autoOnly[0];
    selActiveOfpRoute.value = `auto:${match.idx}`;
  }
}

if (selActiveOfpRoute) {
  selActiveOfpRoute.addEventListener('change', () => {
    const val = selActiveOfpRoute.value || '';
    const [kind, rawIdx] = val.split(':');
    const idx = Number(rawIdx) || 0;
    const dep = state.depAp?.icao;
    const arr = state.arrAp?.icao;
    if (kind === 'official') {
      const items = dep && arr ? (data.officialAirlines?.byPair?.[`${dep}-${arr}`] || []) : [];
      const item = items[idx];
      if (!item) return;
      state.routeSourceMode = 'official';
      state.selectedOfficialIdx = idx;
      if (state.customRouteMode) setCustomRouteMode(false);
      syncRouteSourceButtons();
      inpRouteString.value = `${dep} ${item.r} ${arr}`;
      applyRouteStringInput();
      showStatus(`已切换 OFP 查看：局方班机航路 ${item.n}`);
    } else if (kind === 'auto') {
      state.routeSourceMode = 'auto';
      state.selectedPlanIdx = idx;
      if (state.customRouteMode) setCustomRouteMode(false);
      syncRouteSourceButtons();
      renderRouteCards();
      renderRoutesOnMap();
      renderOfpPanel();
      populateOfpRouteDropdown();
      const chosen = state.plans[idx];
      showStatus(`已切换 OFP 查看：自动规划航路 ${chosen?.label || ''}`);
    } else if (kind === 'custom') {
      state.routeSourceMode = 'custom';
      state.selectedPlanIdx = idx;
      syncRouteSourceButtons();
      renderRouteCards();
      renderRoutesOnMap();
      renderOfpPanel();
      populateOfpRouteDropdown();
      showStatus('已切换 OFP 查看：当前图上自选航路');
    }
  });
}
const btnShowAirspace = document.getElementById('btnShowAirspace');
const btnShowSectors = document.getElementById('btnShowSectors');
const basemapSelect = document.getElementById('basemapSelect');

function showStatus(msg, isError = false) {
  plannerStatus.textContent = msg;
  plannerStatus.classList.toggle('error', isError);
  plannerStatus.classList.remove('hidden');
}

function fmtMin(m) {
  const h = Math.floor(m / 60);
  const rm = Math.round(m % 60);
  return h > 0 ? `${h}h ${String(rm).padStart(2, '0')}m` : `${rm}m`;
}

function findAirport(val) {
  const q = val.trim().toUpperCase().split(/\s+/)[0];
  return (
    data.airports.find((a) => a.icao === q || a.iata === q) ||
    data.airports.find((a) => a.name.includes(val.trim()))
  );
}

function renderAirspace() {
  airspaceLayer.clearLayers();
  if (!state.showAirspace) return;
  const styles = {
    P: { color: '#dc2626', fillOpacity: 0.2, dashArray: null },
    R: { color: '#ea580c', fillOpacity: 0.14, dashArray: '5 4' },
    D: { color: '#9333ea', fillOpacity: 0.14, dashArray: '3 4' },
  };
  for (const z of data.airspace) {
    const st = styles[z.kind] || styles.R;
    const shape =
      z.shape === 'circle'
        ? L.circle(z.center, { radius: z.radiusM, color: st.color, fillColor: st.color, fillOpacity: st.fillOpacity, weight: 1.2, dashArray: st.dashArray })
        : L.polygon(z.points, { color: st.color, fillColor: st.color, fillOpacity: st.fillOpacity, weight: 1.2, dashArray: st.dashArray });
    shape.bindTooltip(`${z.id} (${z.label} ${z.lower}~${z.upper})`, { sticky: true });
    shape.addTo(airspaceLayer);
  }
}

function renderSectors() {
  sectorsLayer.clearLayers();
  if (!state.showSectors) return;
  for (const s of data.sectors) {
    L.polygon(s.points, {
      renderer: canvasRenderer,
      color: '#0f766e',
      weight: 1,
      opacity: 0.5,
      dashArray: '5 4',
      fillColor: '#14b8a6',
      fillOpacity: 0.03,
      interactive: false,
    }).addTo(sectorsLayer);
  }
}

function renderMapAndOfp() {
  routesLayer.clearLayers();
  altLayer.clearLayers();

  if (!state.plans.length) return;
  const activePlan = state.plans[state.selectedPlanIdx];
  const bounds = [];

  // Draw non-selected feasible routes in light dashed gray
  state.plans.forEach((plan, idx) => {
    if (idx === state.selectedPlanIdx) return;
    const pts = [
      [plan.legs[0].from.lat, plan.legs[0].from.lon],
      ...plan.legs.map((l) => [l.to.lat, l.to.lon]),
    ];
    const line = L.polyline(pts, {
      color: '#94a3b8',
      weight: 2.2,
      opacity: 0.65,
      dashArray: '6 5',
    });
    line.bindTooltip(`方案 ${idx + 1}: ${plan.totalDistNm}NM · ${plan.tripFuelKg}kg · ${fmtMin(plan.tripMin)}`, { sticky: true });
    line.on('click', () => selectPlan(idx));
    line.addTo(routesLayer);
  });

  // Draw active selected route in bold blue
  const activePts = [
    [activePlan.legs[0].from.lat, activePlan.legs[0].from.lon],
    ...activePlan.legs.map((l) => [l.to.lat, l.to.lon]),
  ];
  bounds.push(...activePts);

  L.polyline(activePts, {
    color: '#0284c7',
    weight: 4,
    opacity: 0.95,
  }).addTo(routesLayer);

  // Waypoint markers along active route
  for (let i = 0; i < activePlan.legs.length; i++) {
    const pt = activePlan.legs[i].to;
    const isEnd = i === activePlan.legs.length - 1;
    L.circleMarker([pt.lat, pt.lon], {
      radius: isEnd ? 6.5 : 3.8,
      color: isEnd ? '#059669' : '#0284c7',
      fillColor: '#ffffff',
      fillOpacity: 1,
      weight: 2.2,
    })
      .bindTooltip(pt.id, {
        permanent: isEnd || activePlan.legs.length <= 22,
        direction: 'top',
        offset: [0, -4],
        className: 'wp-label-tooltip',
      })
      .addTo(routesLayer);
  }

  // Departure marker
  L.circleMarker([state.depAp.lat, state.depAp.lon], {
    radius: 6.5,
    color: '#0284c7',
    fillColor: '#0284c7',
    fillOpacity: 1,
    weight: 2,
  })
    .bindTooltip(`${state.depAp.icao} ${state.depAp.name}`, {
      permanent: true,
      direction: 'top',
      offset: [0, -5],
      className: 'airport-label-tooltip imported',
    })
    .addTo(routesLayer);

  // Draw all 3 selected alternates (Takeoff / Enroute / Destination) with distinct colors
  const drawAltLink = (fromLatLng, altAp, color, tagPrefix) => {
    if (!altAp) return;
    bounds.push([altAp.lat, altAp.lon]);
    L.polyline([fromLatLng, [altAp.lat, altAp.lon]], {
      color,
      weight: 2.3,
      dashArray: '6 5',
      opacity: 0.9,
    }).addTo(altLayer);

    const dNm = Math.round(distNm(fromLatLng[0], fromLatLng[1], altAp.lat, altAp.lon));
    L.circleMarker([altAp.lat, altAp.lon], {
      radius: 5,
      color,
      fillColor: '#ffffff',
      fillOpacity: 1,
      weight: 2.2,
    })
      .bindTooltip(`${tagPrefix}: ${altAp.icao} ${altAp.name} (${dNm}NM)`, {
        permanent: true,
        direction: 'right',
        offset: [6, 0],
        className: 'airport-label-tooltip',
      })
      .addTo(altLayer);
  };

  if (state.selectedToAlt) {
    drawAltLink([state.depAp.lat, state.depAp.lon], state.selectedToAlt, '#0d9488', '起飞备降');
  }
  if (state.selectedEnrAlt) {
    // Connect enroute alternate from the closest waypoint along the active route
    let bestPt = activePlan.legs[Math.floor(activePlan.legs.length / 2)].to;
    let minD = Infinity;
    for (const l of activePlan.legs) {
      const d = distNm(l.to.lat, l.to.lon, state.selectedEnrAlt.lat, state.selectedEnrAlt.lon);
      if (d < minD) { minD = d; bestPt = l.to; }
    }
    drawAltLink([bestPt.lat, bestPt.lon], state.selectedEnrAlt, '#d97706', '中途备降');
  }
  if (state.selectedDestAlt) {
    drawAltLink([state.arrAp.lat, state.arrAp.lon], state.selectedDestAlt, '#9333ea', '落地备降');
  }

  // Draw ACC <-> APP Handover Markers on the active route
  const drawHandoverMarker = (ho) => {
    if (!ho) return;
    const isDep = ho.type === 'DEP';
    const icon = L.divIcon({
      className: '',
      html: `<div class="ho-map-diamond ${isDep ? 'dep' : 'arr'}"></div>`,
      iconSize: [14, 14],
      iconAnchor: [7, 7],
    });
    const label = isDep ? `离场移交(APP→ACC): ${ho.fixId}` : `进场移交(ACC→APP): ${ho.fixId}`;
    const popupHtml = `
      <div style="font-size:12px;line-height:1.55;">
        <div style="font-weight:700;color:${isDep ? '#0284c7' : '#e11d48'};">${label}</div>
        <div><strong>移交双方：</strong>${ho.fromUnit} → ${ho.toUnit}</div>
        <div><strong>移交来源：</strong>${ho.source}</div>
        <div><strong>距${isDep ? '起飞' : '目的'}机场：</strong>${ho.distFromApNm} NM · <strong>累时：</strong>+${fmtMin(ho.etoMin)} · <strong>剩油：</strong>${ho.efobKg} kg</div>
      </div>
    `;
    L.marker([ho.lat, ho.lon], { icon, zIndexOffset: 900 })
      .bindTooltip(label, {
        permanent: true,
        direction: 'left',
        offset: [-8, 0],
        className: 'airport-label-tooltip',
      })
      .bindPopup(popupHtml)
      .addTo(routesLayer);
  };

  if (activePlan.handovers?.dep) drawHandoverMarker(activePlan.handovers.dep);
  if (activePlan.handovers?.arr) drawHandoverMarker(activePlan.handovers.arr);

  map.fitBounds(bounds, { padding: [55, 55], maxZoom: 8 });

  // Render OFP KPIs & Table
  const hwText =
    activePlan.avgHeadwindKt >= 0
      ? `逆风 ${activePlan.avgHeadwindKt}kt`
      : `顺风 ${Math.abs(activePlan.avgHeadwindKt)}kt`;

  ofpKpis.innerHTML = `
    <div class="ofp-kpi"><span>巡航高度</span><strong>${activePlan.cruiseLevel.m}m (FL${activePlan.cruiseLevel.fl})</strong></div>
    <div class="ofp-kpi"><span>马赫/地速</span><strong>${activePlan.machLabel} / ${activePlan.avgGsKt}kt (${hwText})</strong></div>
    <div class="ofp-kpi"><span>高空温差</span><strong>${activePlan.avgTempC}℃ (ISA${activePlan.avgIsaDevC >= 0 ? '+' : ''}${activePlan.avgIsaDevC})</strong></div>
    <div class="ofp-kpi"><span>飞行时间</span><strong>${fmtMin(activePlan.tripMin)}</strong></div>
    <div class="ofp-kpi"><span>航程油</span><strong>${activePlan.tripFuelKg.toLocaleString()} kg</strong></div>
    <div class="ofp-kpi"><span>总轮挡油</span><strong>${activePlan.blockFuelKg.toLocaleString()} kg</strong></div>
    <div class="ofp-kpi"><span>起飞/着陆重</span><strong>${(activePlan.towKg / 1000).toFixed(1)}t / ${(activePlan.lwKg / 1000).toFixed(1)}t</strong></div>
  `;

  if (activePlan.warnings.length) {
    ofpWarn.textContent = `⚠ 限制告警：${activePlan.warnings.join('；')}`;
    ofpWarn.classList.remove('hidden');
  } else {
    ofpWarn.classList.add('hidden');
  }

  const modeTag = state.routeSourceMode === 'official'
    ? `<span style="display:inline-block;padding:1px 6px;margin-right:6px;border-radius:4px;background:rgba(16,185,129,0.22);border:1px solid #10b981;color:#34d399;font-size:10px;font-weight:700;">局方班机航路</span>`
    : state.routeSourceMode === 'auto'
      ? `<span style="display:inline-block;padding:1px 6px;margin-right:6px;border-radius:4px;background:rgba(245,158,11,0.22);border:1px solid #f59e0b;color:#fcd34d;font-size:10px;font-weight:700;">自动规划航路</span>`
      : `<span style="display:inline-block;padding:1px 6px;margin-right:6px;border-radius:4px;background:rgba(56,189,248,0.22);border:1px solid #38bdf8;color:#7dd3fc;font-size:10px;font-weight:700;">图上自选航路</span>`;
  ofpRouteStr.innerHTML = `<span>${modeTag}${activePlan.atcRoute}</span><span style="color:var(--text-secondary);white-space:nowrap;">滑行 ${activePlan.taxiFuelKg} + 航程 ${activePlan.tripFuelKg} + 不可预期 ${activePlan.contFuelKg} + 备降 ${activePlan.altFuelKg} + 最后储备 ${activePlan.finalReserveKg} = ${activePlan.blockFuelKg} kg</span>`;
  ofpRouteStr.classList.remove('hidden');
  btnCopyRoute.classList.remove('hidden');
  if (btnExportBriefing) btnExportBriefing.classList.remove('hidden');
  populateOfpRouteDropdown();

  // Render ACC <-> APP Handover Summary Strip
  const hoParts = [];
  if (activePlan.handovers?.dep) {
    const h = activePlan.handovers.dep;
    hoParts.push(
      `<div class="ho-card dep" title="${h.source}">
        <span class="ho-badge dep">离场移交 APP→ACC</span>
        <strong style="font-family:var(--font-mono);color:#e2e8f0;">${h.fixId}</strong>
        <span style="color:var(--text-secondary);">${h.fromUnit} → ${h.toUnit}</span>
        <span style="color:var(--text-muted);">(距起飞 ${h.distFromApNm}NM · +${fmtMin(h.etoMin)})</span>
      </div>`
    );
  }
  if (activePlan.handovers?.arr) {
    const h = activePlan.handovers.arr;
    hoParts.push(
      `<div class="ho-card arr" title="${h.source}">
        <span class="ho-badge arr">进场移交 ACC→APP</span>
        <strong style="font-family:var(--font-mono);color:#e2e8f0;">${h.fixId}</strong>
        <span style="color:var(--text-secondary);">${h.fromUnit} → ${h.toUnit}</span>
        <span style="color:var(--text-muted);">(距落地 ${h.distFromApNm}NM · +${fmtMin(h.etoMin)})</span>
      </div>`
    );
  }
  if (hoParts.length) {
    ofpHandovers.innerHTML = hoParts.join('');
    ofpHandovers.classList.remove('hidden');
  } else {
    ofpHandovers.classList.add('hidden');
  }

  ofpTableBody.innerHTML = activePlan.ofpRows
    .map((r) => {
      const rowCls =
        r.handover === 'DEP' ? 'ho-row-dep' : r.handover === 'ARR' || r.handover === 'BOTH' ? 'ho-row-arr' : '';
      const badge =
        r.handover === 'DEP'
          ? ' <span class="ho-badge dep">APP→ACC</span>'
          : r.handover === 'ARR'
            ? ' <span class="ho-badge arr">ACC→APP</span>'
            : r.handover === 'BOTH'
              ? ' <span class="ho-badge dep">APP↔ACC</span>'
              : '';
      return `
      <tr class="${rowCls}">
        <td><strong>${r.to}</strong>${badge}</td>
        <td>${r.airway}</td>
        <td>${String(r.brg).padStart(3, '0')}°</td>
        <td>${r.distNm}</td>
        <td>${r.cumDistNm}</td>
        <td>${r.gsKt}</td>
        <td style="white-space:nowrap;color:#93c5fd;">${r.windStr} <span style="color:#94a3b8;">${r.tempStr}</span></td>
        <td>${r.eteMin}</td>
        <td>${fmtMin(r.cumMin)}</td>
        <td>${r.efobKg}</td>
        <td>${r.meaM || '-'}</td>
        <td>${r.sector}</td>
      </tr>`;
    })
    .join('');
}

function renderRouteCards() {
  routeCountBadge.textContent = `${state.plans.length} 条`;
  routeCards.innerHTML = state.plans
    .map(
      (p, idx) => `
      <div class="route-card ${idx === state.selectedPlanIdx ? 'active' : ''}" data-idx="${idx}">
        <div class="route-card-top">
          <span class="route-card-title">${p.isCustomRoute ? '★ 自定义航路' : `方案 ${idx + 1} ${idx === 0 ? '· 推荐最优' : '· 备选航路'}`}</span>
          <span class="count-badge">${p.cruiseLevel.m}m · ${p.machLabel}</span>
        </div>
        <div class="route-card-stats">
          <div>距离 <strong>${p.totalDistNm} NM</strong></div>
          <div>耗时 <strong>${fmtMin(p.tripMin)}</strong></div>
          <div>航程油 <strong>${p.tripFuelKg} kg</strong></div>
        </div>
      </div>`
    )
    .join('');

  routeCards.querySelectorAll('.route-card').forEach((card) => {
    card.addEventListener('click', () => selectPlan(Number(card.dataset.idx)));
  });
}

function renderAlternateSelectors() {
  const renderGroup = (container, list, selectedAp, activeClass, inpEl, warnEl, onSelect) => {
    inpEl.value = selectedAp ? selectedAp.icao : '';
    warnEl.textContent = selectedAp?.jointMilitary ? '⚠ 军民合用' : '';

    container.innerHTML = list
      .map((a) => {
        const isAct = selectedAp && selectedAp.icao === a.icao;
        const extra = a.altFuelKg ? ` · ${a.altFuelKg}kg` : '';
        return `<button type="button" class="alt-pill ${isAct ? activeClass : ''}" data-icao="${a.icao}" title="${a.name} (${a.maxRunwayM ? a.maxRunwayM + 'm' : '民用'})">
          <strong>${a.icao}</strong> ${a.name} (${a.distNm}NM${extra})
        </button>`;
      })
      .join('');

    container.querySelectorAll('.alt-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        const found = data.airports.find((x) => x.icao === btn.dataset.icao);
        if (found) onSelect(found);
      });
    });
  };

  renderGroup(toAltPills, state.takeoffAlts, state.selectedToAlt, 'active-to', inpToAlt, warnToAlt, (ap) => {
    state.selectedToAlt = ap;
    renderAlternateSelectors();
    renderMapAndOfp();
  });

  renderGroup(enrAltPills, state.enrouteAlts, state.selectedEnrAlt, 'active-enr', inpEnrAlt, warnEnrAlt, (ap) => {
    state.selectedEnrAlt = ap;
    renderAlternateSelectors();
    renderMapAndOfp();
  });

  renderGroup(destAltPills, state.destAlts, state.selectedDestAlt, 'active-dest', inpDestAlt, warnDestAlt, (ap) => {
    state.selectedDestAlt = ap;
    recomputePlansWithSelectedAlt(true);
  });
}

function selectPlan(idx) {
  state.selectedPlanIdx = idx;
  renderRouteCards();
  renderMapAndOfp();
}

let cachedRawRoutes = [];

function recomputePlansWithSelectedAlt(preservePlanIdx = false) {
  const prevIdx = state.selectedPlanIdx;
  const aircraftId = selAircraft.value;
  const zfwKg = Number(inpZfw.value) || 58000;
  const ci = Number(inpCi.value) || 30;
  const isaDev = Number(inpIsa.value) || 0;
  const windDir = Number(inpWindDir.value) || 270;
  const windSpdKt = Number(inpWindSpd.value) || 0;
  const manualCruiseM = selCruiseAlt.value === 'AUTO' ? null : Number(selCruiseAlt.value);
  const depRwy = selDepRwy.value || 'AUTO';
  const arrRwy = selArrRwy.value || 'AUTO';

  state.plans = cachedRawRoutes.map((legs) => {
    const plan = evaluateFlightPlan({
      legs,
      depAp: state.depAp,
      arrAp: state.arrAp,
      aircraftId,
      c919Fcom: data.c919Fcom,
      zfwKg,
      ci,
      windDir,
      windSpdKt,
      isaDev,
      altAirport: state.selectedDestAlt,
      sectors: data.sectors,
      manualCruiseM,
      depRwy,
      arrRwy,
      windField3D: state.windField3D,
    });
    plan.isCustomRoute = Boolean(legs.isCustomRoute);
    return plan;
  });

  state.plans.sort((a, b) => Number(b.isCustomRoute) - Number(a.isCustomRoute) || a.cost - b.cost);
  state.selectedPlanIdx = preservePlanIdx ? Math.min(prevIdx, state.plans.length - 1) : 0;

  renderRouteCards();
  renderAlternateSelectors();
  renderMapAndOfp();
}

async function fetchAirportDetail(icao) {
  try {
    const resp = await fetch(`./data/airports/${icao}.json`);
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
  }
}

function populateRunwaySelect(selectEl, detail, prevIcao, newIcao) {
  const prevVal = prevIcao === newIcao ? selectEl.value : 'AUTO';
  const ends = [];
  for (const r of detail?.runways || []) {
    const len = r.lengthM || 0;
    if (r.endA?.designator) ends.push({ des: r.endA.designator, len });
    if (r.endB?.designator) ends.push({ des: r.endB.designator, len });
  }
  selectEl.innerHTML =
    `<option value="AUTO">自动匹配 (${ends.length ? ends.length + '条跑道' : '全部'})</option>` +
    ends.map((e) => `<option value="${e.des}">RWY ${e.des}${e.len ? ` (${e.len}m)` : ''}</option>`).join('');
  if (ends.some((e) => e.des === prevVal)) {
    selectEl.value = prevVal;
  } else {
    selectEl.value = 'AUTO';
  }
}

function populateProcedureSelect(selectEl, detail, type, selectedRwy, prevIcao, newIcao) {
  const prevVal = prevIcao === newIcao ? selectEl.value : 'AUTO';
  const procs = listTerminalProcedures(detail, type, selectedRwy);
  const autoLabel = procs.length ? `自动优选 (${procs.length}条${type})` : `无公布${type} (DCT)`;
  selectEl.innerHTML =
    `<option value="AUTO">${autoLabel}</option>` +
    procs.map((p) => `<option value="${p.key}">${p.display}</option>`).join('');
  if (procs.some((p) => p.key === prevVal)) {
    selectEl.value = prevVal;
  } else {
    selectEl.value = 'AUTO';
  }
}

async function runPlanning() {
  const depAp = findAirport(inpDep.value);
  const arrAp = findAirport(inpArr.value);
  if (!depAp || !arrAp) {
    showStatus('请输入有效的中国民航机场四字码或中文名（如 ZSPD、ZBAA）', true);
    return;
  }
  if (depAp.icao === arrAp.icao) {
    showStatus('起飞机场和目的机场不能相同', true);
    return;
  }

  const prevDepIcao = state.depAp?.icao;
  const prevArrIcao = state.arrAp?.icao;
  state.depAp = depAp;
  state.arrAp = arrAp;
  renderOfficialRoutes(depAp.icao, arrAp.icao);

  // Fetch parsed SID/STAR procedures & runways for DEP and ARR
  const [depDetail, arrDetail] = await Promise.all([
    fetchAirportDetail(depAp.icao),
    fetchAirportDetail(arrAp.icao),
  ]);
  state.depDetail = depDetail;
  state.arrDetail = arrDetail;

  populateRunwaySelect(selDepRwy, depDetail, prevDepIcao, depAp.icao);
  populateRunwaySelect(selArrRwy, arrDetail, prevArrIcao, arrAp.icao);

  const depRwy = selDepRwy.value || 'AUTO';
  const arrRwy = selArrRwy.value || 'AUTO';

  populateProcedureSelect(selDepSid, depDetail, 'SID', depRwy, prevDepIcao, depAp.icao);
  populateProcedureSelect(selArrStar, arrDetail, 'STAR', arrRwy, prevArrIcao, arrAp.icao);

  const forcedSidKey = selDepSid.value || 'AUTO';
  const forcedStarKey = selArrStar.value || 'AUTO';

  const { sidExits: depSidExits, strictDepSid } = extractTerminalTransitions(depDetail, depRwy, forcedSidKey, 'AUTO');
  const { starEntries: arrStarEntries, strictArrStar } = extractTerminalTransitions(arrDetail, arrRwy, 'AUTO', forcedStarKey);

  const graph = buildAirwayGraph(data.airways, data.airspace, chkAvoidRestricted.checked);
  state.activeGraph = graph;
  cachedRawRoutes = findFeasibleRoutes(graph, depAp, arrAp, 4, {
    depSidExits,
    arrStarEntries,
    strictDepSid,
    strictArrStar,
  });

  if (!cachedRawRoutes.length) {
    showStatus(`未找到 ${depAp.icao} → ${arrAp.icao} 的连通航路`, true);
    return;
  }

  const aircraftId = selAircraft.value;
  const zfwKg = Number(inpZfw.value) || 58000;
  const alts = recommendAllAlternates({
    allAirports: data.airports,
    depAp,
    arrAp,
    legs: cachedRawRoutes[0],
    aircraftId,
    c919Fcom: data.c919Fcom,
    lwKg: zfwKg + 2500,
    excludeJointMilitary: chkAvoidJointMilitary.checked,
  });

  state.takeoffAlts = alts.takeoffAlts;
  state.enrouteAlts = alts.enrouteAlts;
  state.destAlts = alts.destAlts;
  state.selectedToAlt = alts.takeoffAlts[0] || null;
  state.selectedEnrAlt = alts.enrouteAlts[0] || null;
  state.selectedDestAlt = alts.destAlts[0] || null;

  recomputePlansWithSelectedAlt(false);
  const officialKey = `${depAp.icao}-${arrAp.icao}`;
  const officialItems = data.officialAirlines?.byPair?.[officialKey] || [];
  if (state.routeSourceMode === 'official' && officialItems.length > 0) {
    const idx = Math.min(state.selectedOfficialIdx || 0, officialItems.length - 1);
    const chosen = officialItems[idx];
    inpRouteString.value = `${depAp.icao} ${chosen.r} ${arrAp.icao}`;
    applyRouteStringInput();
    syncRouteSourceButtons();
    showStatus(`${depAp.icao} → ${arrAp.icao}：已加载局方班机航路 ${chosen.n}（${chosen.d || '-'} km），下方已显示各点航向与距离`);
  } else {
    syncRouteSourceButtons();
    const rwyInfo = `${depRwy !== 'AUTO' ? 'RWY ' + depRwy : '自动跑道'} → ${arrRwy !== 'AUTO' ? 'RWY ' + arrRwy : '自动跑道'}`;
    showStatus(
      `${depAp.icao} → ${arrAp.icao} (${rwyInfo})：已按风场/距离/限制区计算 ${state.plans.length} 条可行航路（${AIRCRAFT_PROFILES[aircraftId].name}）`
    );
  }
}

// Re-plan immediately when user selects a specific departure/arrival runway or SID/STAR
selDepRwy.addEventListener('change', () => {
  if (state.depDetail) populateProcedureSelect(selDepSid, state.depDetail, 'SID', selDepRwy.value, state.depAp?.icao, state.depAp?.icao);
  if (state.depAp && state.arrAp) runPlanning();
});
selArrRwy.addEventListener('change', () => {
  if (state.arrDetail) populateProcedureSelect(selArrStar, state.arrDetail, 'STAR', selArrRwy.value, state.arrAp?.icao, state.arrAp?.icao);
  if (state.depAp && state.arrAp) runPlanning();
});
selDepSid.addEventListener('change', () => {
  if (state.depAp && state.arrAp) runPlanning();
});
selArrStar.addEventListener('change', () => {
  if (state.depAp && state.arrAp) runPlanning();
});

// Pre-load runway & SID/STAR choices immediately when user changes DEP or ARR airport input
inpDep.addEventListener('change', async () => {
  const ap = findAirport(inpDep.value);
  if (!ap) return;
  const det = await fetchAirportDetail(ap.icao);
  populateRunwaySelect(selDepRwy, det, state.depAp?.icao, ap.icao);
  populateProcedureSelect(selDepSid, det, 'SID', selDepRwy.value, state.depAp?.icao, ap.icao);
});
inpArr.addEventListener('change', async () => {
  const ap = findAirport(inpArr.value);
  if (!ap) return;
  const det = await fetchAirportDetail(ap.icao);
  populateRunwaySelect(selArrRwy, det, state.arrAp?.icao, ap.icao);
  populateProcedureSelect(selArrStar, det, 'STAR', selArrRwy.value, state.arrAp?.icao, ap.icao);
});

// Custom manual alternate input handlers
const bindCustomAlt = (inpEl, onPick) => {
  inpEl.addEventListener('change', () => {
    const val = inpEl.value.trim();
    if (!val) {
      onPick(null);
      return;
    }
    const ap = findAirport(val);
    if (ap) {
      onPick(ap);
    } else {
      showStatus(`未找到备降场代码: ${val}`, true);
    }
  });
};

bindCustomAlt(inpToAlt, (ap) => {
  state.selectedToAlt = ap;
  renderAlternateSelectors();
  renderMapAndOfp();
});
bindCustomAlt(inpEnrAlt, (ap) => {
  state.selectedEnrAlt = ap;
  renderAlternateSelectors();
  renderMapAndOfp();
});
bindCustomAlt(inpDestAlt, (ap) => {
  state.selectedDestAlt = ap;
  recomputePlansWithSelectedAlt(true);
});

selCruiseAlt.addEventListener('change', () => {
  if (cachedRawRoutes.length) recomputePlansWithSelectedAlt(true);
});

// Clear 3D wind field if user manually overrides wind or ISA inputs
[inpWindDir, inpWindSpd, inpIsa].forEach((el) => {
  el.addEventListener('input', () => {
    if (state.windField3D) {
      state.windField3D = null;
      wind3dBadge.classList.add('hidden');
    }
  });
});

// Fetch 3D Real-Time Wind & Temperature Field along the active route (6 sample pts × 300/250/200 hPa)
btnFetchWind.addEventListener('click', async () => {
  const depAp = findAirport(inpDep.value);
  const arrAp = findAirport(inpArr.value);
  if (!depAp || !arrAp) {
    showStatus('请先输入起降机场再获取三维高空风温场', true);
    return;
  }

  // Pick 6 evenly spaced sample coordinates along active route (or great-circle interpolation)
  const sampleCoords = [];
  const activeLegs = cachedRawRoutes[state.selectedPlanIdx] || cachedRawRoutes[0];
  if (activeLegs && activeLegs.length >= 2) {
    const allPts = [activeLegs[0].from, ...activeLegs.map((l) => l.to)];
    const N = Math.min(6, allPts.length);
    for (let i = 0; i < N; i++) {
      const idx = Math.round((i * (allPts.length - 1)) / Math.max(1, N - 1));
      sampleCoords.push([allPts[idx].lat, allPts[idx].lon]);
    }
  } else {
    for (let i = 0; i < 6; i++) {
      const t = i / 5;
      sampleCoords.push([
        depAp.lat + (arrAp.lat - depAp.lat) * t,
        depAp.lon + (arrAp.lon - depAp.lon) * t,
      ]);
    }
  }

  btnFetchWind.disabled = true;
  btnFetchWind.textContent = '获取中...';
  try {
    const ptsParam = sampleCoords.map((p) => `${p[0].toFixed(4)},${p[1].toFixed(4)}`).join(';');
    let j = null;
    try {
      const resp = await fetch(`/api/winds3d?points=${encodeURIComponent(ptsParam)}`);
      if (resp.ok) {
        const parsed = await resp.json();
        if (parsed && parsed.ok) j = parsed;
      }
    } catch {
      // Running in standalone Android APK or static hosting -> direct Open-Meteo fallback below
    }

    if (!j) {
      const lats = sampleCoords.map((p) => p[0].toFixed(4)).join(',');
      const lons = sampleCoords.map((p) => p[1].toFixed(4)).join(',');
      const vars = [
        'wind_speed_300hPa', 'wind_direction_300hPa', 'temperature_300hPa',
        'wind_speed_250hPa', 'wind_direction_250hPa', 'temperature_250hPa',
        'wind_speed_200hPa', 'wind_direction_200hPa', 'temperature_200hPa',
      ].join(',');
      const directUrl =
        `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
        `&hourly=${vars}&wind_speed_unit=kn&forecast_hours=1`;
      const r2 = await fetch(directUrl);
      if (!r2.ok) throw new Error(`Open-Meteo HTTP ${r2.status}`);
      const raw = await r2.json();
      const list = Array.isArray(raw) ? raw : [raw];
      j = {
        ok: true,
        source: 'Open-Meteo GFS 3D (直连)',
        samples: list.map((item, idx) => {
          const h = item.hourly || {};
          return {
            lat: sampleCoords[idx][0],
            lon: sampleCoords[idx][1],
            levels: [
              { hpa: 300, fl: 301, m: 9200, windSpdKt: Math.round(h.wind_speed_300hPa?.[0] ?? 0), windDir: Math.round(h.wind_direction_300hPa?.[0] ?? 0), tempC: Math.round((h.temperature_300hPa?.[0] ?? -45) * 10) / 10 },
              { hpa: 250, fl: 341, m: 10400, windSpdKt: Math.round(h.wind_speed_250hPa?.[0] ?? 0), windDir: Math.round(h.wind_direction_250hPa?.[0] ?? 0), tempC: Math.round((h.temperature_250hPa?.[0] ?? -52) * 10) / 10 },
              { hpa: 200, fl: 387, m: 11800, windSpdKt: Math.round(h.wind_speed_200hPa?.[0] ?? 0), windDir: Math.round(h.wind_direction_200hPa?.[0] ?? 0), tempC: Math.round((h.temperature_200hPa?.[0] ?? -56) * 10) / 10 },
            ],
          };
        }),
      };
    }

    state.windField3D = j;

    // Display mid-route 250hPa summary in the input boxes for quick reference
    const midSample = j.samples[Math.floor(j.samples.length / 2)];
    const lvl250 = midSample?.levels?.find((l) => l.hpa === 250) || midSample?.levels?.[0];
    if (lvl250) {
      inpWindDir.value = String(lvl250.windDir);
      inpWindSpd.value = String(lvl250.windSpdKt);
      inpIsa.value = String(Math.round(lvl250.tempC - -52.5));
    }

    const sFirst = j.samples[0]?.levels?.[1];
    const sLast = j.samples[j.samples.length - 1]?.levels?.[1];
    wind3dBadge.textContent = `✓ 已启用沿航路 3D 风温场 (${j.samples.length}点×300/250/200hPa) · 起点 ${sFirst?.windDir}°/${sFirst?.windSpdKt}kt ${sFirst?.tempC}℃ → 终点 ${sLast?.windDir}°/${sLast?.windSpdKt}kt ${sLast?.tempC}℃`;
    wind3dBadge.classList.remove('hidden');

    if (cachedRawRoutes.length) {
      recomputePlansWithSelectedAlt(false);
    } else {
      await runPlanning();
    }
    showStatus(
      `已加载沿航路三维实时风温场 (${j.samples.length} 采样点 × 300/250/200 hPa)，已逐航段插值并重新优选巡航高度层`
    );
  } catch (err) {
    showStatus(`三维高空风温场获取失败: ${err.message}`, true);
  } finally {
    btnFetchWind.disabled = false;
    btnFetchWind.textContent = '3D实时风温';
  }
});

selAircraft.addEventListener('change', () => {
  const prof = AIRCRAFT_PROFILES[selAircraft.value];
  if (prof) inpZfw.value = String(prof.defaultZfwKg);
});

plannerForm.addEventListener('submit', (e) => {
  e.preventDefault();
  runPlanning();
});

btnCopyRoute.addEventListener('click', () => {
  const active = state.plans[state.selectedPlanIdx];
  if (active && navigator.clipboard) {
    navigator.clipboard.writeText(active.atcRoute);
    showStatus('已复制标准 ATC 航路串到剪贴板');
  }
});

// ======================= EXPORT FULL FLIGHT BRIEFING PACKAGE (ZIP) =======================
function buildFenixCompanyRoutesXml(depIcao, arrIcao, atcRoute) {
  // Strip any leading DEP/ARR or SID:/STAR: tags so Fenix CORTE parses cleanly
  const core = String(atcRoute || '')
    .replace(/\b(?:SID|STAR):[^\s]+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  const full = `${depIcao} ${core.replace(new RegExp(`^${depIcao}\\s+`), '').replace(new RegExp(`\\s+${arrIcao}$`), '')} ${arrIcao}`
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<?xml version="1.0" encoding="utf-8"?>\r\n<companyroutes>\r\n  <route name="${depIcao}${arrIcao}01">${full}</route>\r\n</companyroutes>\r\n`;
}

function buildFlpText(depIcao, arrIcao, activePlan) {
  const lines = [
    '[CoRte]',
    `ArptDep=${depIcao}`,
    `ArptArr=${arrIcao}`,
    `RwyDep=${activePlan.depRwy || ''}`,
    `RwyArr=${activePlan.arrRwy || ''}`,
    `SID=${activePlan.sidName || ''}`,
    `STAR=${activePlan.starName || ''}`,
  ];
  const legs = activePlan.legs || [];
  let idx = 1;
  for (let i = 0; i < legs.length; i++) {
    const l = legs[i];
    if (!l?.via || !l?.to?.id) continue;
    if (/^SID:/i.test(l.via) || /^STAR:/i.test(l.via)) continue;
    if (l.to.id === arrIcao) continue;
    const aw = l.via.startsWith('DCT') ? 'DIRECT' : l.via;
    if (idx === 1 && l.from?.id && l.from.id !== depIcao) {
      lines.push(`Airway${idx}=DIRECT`);
      lines.push(`Airway${idx}FROM=${depIcao}`);
      lines.push(`Airway${idx}TO=${l.from.id}`);
      idx++;
    }
    lines.push(`Airway${idx}=${aw}`);
    lines.push(`Airway${idx}FROM=${l.from?.id || ''}`);
    lines.push(`Airway${idx}TO=${l.to.id}`);
    idx++;
  }
  return lines.join('\r\n') + '\r\n';
}

function buildOfpBriefingText(depAp, arrAp, alts, plan) {
  const sep = '='.repeat(76);
  const lines = [
    sep,
    `NavDataPhaser 飞行计划与签派简报 (NAIP 2606 / C919 FCOM)`,
    `生成时间: ${new Date().toISOString()}`,
    sep,
    `起飞机场: ${depAp.icao} ${depAp.name || ''}`,
    `目的机场: ${arrAp.icao} ${arrAp.name || ''}`,
    `起飞备降: ${alts.to ? `${alts.to.icao} ${alts.to.name || ''}` : '无'}`,
    `中途备降: ${alts.enr ? `${alts.enr.icao} ${alts.enr.name || ''}` : '无'}`,
    `落地备降: ${alts.dest ? `${alts.dest.icao} ${alts.dest.name || ''}` : '无'}`,
    `巡航高度: ${plan.cruiseAltM} m (FL${Math.round((plan.cruiseAltM * 3.28084) / 100)})`,
    `预计时间: ${fmtMin(plan.tripMin)} | 航程油: ${plan.tripFuelKg} kg | 总轮挡油: ${plan.blockFuelKg} kg`,
    `油量明细: 滑行 ${plan.taxiFuelKg} + 航程 ${plan.tripFuelKg} + 不可预期 ${plan.contFuelKg} + 备降 ${plan.altFuelKg} + 最后储备 ${plan.finalReserveKg} = ${plan.blockFuelKg} kg`,
    `起飞重量: ${(plan.towKg / 1000).toFixed(1)} t | 着陆重量: ${(plan.lwKg / 1000).toFixed(1)} t`,
    '',
    `标准 ATC 航路串:`,
    `  ${plan.atcRoute}`,
    '',
  ];
  if (plan.handovers?.dep) {
    const h = plan.handovers.dep;
    lines.push(`离场移交 (APP→ACC): ${h.fixId} | ${h.fromUnit} → ${h.toUnit} (距起飞 ${h.distFromApNm} NM)`);
  }
  if (plan.handovers?.arr) {
    const h = plan.handovers.arr;
    lines.push(`进场移交 (ACC→APP): ${h.fixId} | ${h.fromUnit} → ${h.toUnit} (距落地 ${h.distFromApNm} NM)`);
  }
  lines.push('', '航段明细 (OFP):', '-'.repeat(76));
  lines.push('FIX       AIRWAY      TRK   DIST    CUM   GS   WIND/TEMP      TIME  EFOB(kg)  SECTOR');
  for (const l of plan.legs || []) {
    const fix = String(l.to?.id || '').padEnd(9);
    const aw = String(l.via || '').padEnd(11);
    const trk = `${Math.round(l.trackDeg || 0)}°`.padStart(4);
    const dist = `${(l.distNm || 0).toFixed(1)}`.padStart(6);
    const cum = `${Math.round(l.cumNm || 0)}`.padStart(6);
    const gs = `${Math.round(l.gsKt || 0)}`.padStart(4);
    const wt = `${l.windStr || '-'} ${l.tempC != null ? l.tempC + 'C' : ''}`.padEnd(14);
    const tm = `${Math.round(l.cumMin || 0)}m`.padStart(5);
    const efob = `${Math.round(l.efobKg || 0)}`.padStart(9);
    const sec = l.sectorName || '';
    lines.push(`${fix} ${aw} ${trk} ${dist} ${cum} ${gs}  ${wt} ${tm} ${efob}  ${sec}`);
  }
  lines.push(sep);
  return lines.join('\r\n') + '\r\n';
}

if (btnExportBriefing) {
  btnExportBriefing.addEventListener('click', async () => {
    const active = state.plans[state.selectedPlanIdx];
    if (!active || !state.depAp || !state.arrAp) {
      showStatus('请先计算并选中一条航路方案', true);
      return;
    }

    const depAp = state.depAp;
    const arrAp = state.arrAp;
    const alts = {
      to: state.selectedToAlt || null,
      enr: state.selectedEnrAlt || null,
      dest: state.selectedDestAlt || null,
    };

    const airportList = [];
    const seen = new Set();
    for (const [role, ap] of [
      ['DEP', depAp],
      ['ARR', arrAp],
      ['ALT_TO', alts.to],
      ['ALT_ENR', alts.enr],
      ['ALT_DEST', alts.dest],
    ]) {
      if (ap?.icao && !seen.has(ap.icao)) {
        seen.add(ap.icao);
        airportList.push({ role, icao: ap.icao.toUpperCase(), name: ap.name || '' });
      }
    }

    const enc = new TextEncoder();
    const zipEntries = [];

    // 1. Add OFP text, JSON, GeoJSON, and Fenix companyroutes.xml / .flp
    const ofpTxt = buildOfpBriefingText(depAp, arrAp, alts, active);
    zipEntries.push({ name: 'OFP_Briefing.txt', bytes: enc.encode(ofpTxt) });

    const routeJson = {
      generatedAt: new Date().toISOString(),
      source: 'NavDataPhaser (NAIP 2606)',
      departure: depAp,
      arrival: arrAp,
      alternates: alts,
      plan: active,
    };
    zipEntries.push({ name: 'route_data.json', bytes: enc.encode(JSON.stringify(routeJson, null, 2)) });

    const coords = [];
    if (Number.isFinite(depAp.lon) && Number.isFinite(depAp.lat)) coords.push([depAp.lon, depAp.lat]);
    for (const l of active.legs || []) {
      if (Number.isFinite(l.to?.lon) && Number.isFinite(l.to?.lat)) coords.push([l.to.lon, l.to.lat]);
    }
    const geojson = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { name: `${depAp.icao}-${arrAp.icao}`, atcRoute: active.atcRoute, cruiseAltM: active.cruiseAltM },
          geometry: { type: 'LineString', coordinates: coords },
        },
        ...airportList
          .map((a) => {
            const ap = data.airports.find((x) => x.icao === a.icao);
            if (!ap) return null;
            return {
              type: 'Feature',
              properties: { role: a.role, icao: a.icao, name: a.name },
              geometry: { type: 'Point', coordinates: [ap.lon, ap.lat] },
            };
          })
          .filter(Boolean),
      ],
    };
    zipEntries.push({ name: 'route.geojson', bytes: enc.encode(JSON.stringify(geojson, null, 2)) });

    const xml = buildFenixCompanyRoutesXml(depAp.icao, arrAp.icao, active.atcRoute, alts.dest?.icao, active.cruiseAltM);
    zipEntries.push({ name: 'Fenix_CORTE/companyroutes.xml', bytes: enc.encode(xml) });
    const flp = buildFlpText(depAp.icao, arrAp.icao, active);
    zipEntries.push({ name: `Fenix_CORTE/${depAp.icao}${arrAp.icao}.flp`, bytes: enc.encode(flp) });

    // 2. Collect all chart PDFs for DEP + ARR + selected alternates
    btnExportBriefing.disabled = true;
    const origLabel = btnExportBriefing.textContent;
    btnExportBriefing.textContent = '收集航图清单...';

    try {
      const chartTasks = [];
      for (const a of airportList) {
        try {
          const detail = await loadAdsbAirportDetail(a.icao);
          const files = [...new Set((detail?.chartDirectory || []).map((c) => c.fileName).filter(Boolean))];
          for (const file of files) {
            chartTasks.push({ role: a.role, icao: a.icao, file });
          }
        } catch {}
      }

      let done = 0;
      let okCharts = 0;
      let cursor = 0;
      const concurrency = 6;
      async function worker() {
        while (cursor < chartTasks.length) {
          const task = chartTasks[cursor++];
          try {
            const bytes = await fetchChartPdfBytes({ icao: task.icao, file: task.file });
            zipEntries.push({ name: `Charts/${task.icao}_${task.role}/${task.file}`, bytes });
            okCharts++;
          } catch {}
          done++;
          btnExportBriefing.textContent = `打包航图 ${done}/${chartTasks.length}...`;
        }
      }
      await Promise.all(Array.from({ length: Math.min(concurrency, chartTasks.length || 1) }, worker));

      const zipName = `${depAp.icao}_${arrAp.icao}_Briefing_Package.zip`;
      triggerBlobDownload(buildZipBlob(zipEntries), zipName);
      showStatus(`✅ 已导出 ${zipName}（${airportList.map((a) => a.icao).join('/')} 共 ${okCharts} 张原版航图 + OFP + JSON/GeoJSON + Fenix 公司航路）`);
    } catch (err) {
      showStatus(`导出飞行资料包失败: ${err.message || err}`, true);
    } finally {
      btnExportBriefing.disabled = false;
      btnExportBriefing.textContent = origLabel;
    }
  });
}

btnShowAirspace.addEventListener('click', () => {
  state.showAirspace = !state.showAirspace;
  btnShowAirspace.classList.toggle('active', state.showAirspace);
  renderAirspace();
});

btnShowSectors.addEventListener('click', () => {
  state.showSectors = !state.showSectors;
  btnShowSectors.classList.toggle('active', state.showSectors);
  renderSectors();
});

basemapSelect.addEventListener('change', (e) => {
  const next = BASEMAPS[e.target.value];
  if (next && next !== currentBasemap) {
    map.removeLayer(currentBasemap);
    next.addTo(map);
    currentBasemap = next;
  }
});

// ============================================================
// EFB Takeoff / Landing Runway Performance & Live Weather Modal
// ============================================================
const btnOpenPerf = document.getElementById('btnOpenPerf');
const btnClosePerf = document.getElementById('btnClosePerf');
const perfModal = document.getElementById('perfModal');
const tabPerfTo = document.getElementById('tabPerfTo');
const tabPerfLdg = document.getElementById('tabPerfLdg');
const perfApTitle = document.getElementById('perfApTitle');
const btnFetchLocalWx = document.getElementById('btnFetchLocalWx');
const perfMetarBox = document.getElementById('perfMetarBox');
const perfSelRunway = document.getElementById('perfSelRunway');
const lblPerfDist = document.getElementById('lblPerfDist');
const lblPerfWeight = document.getElementById('lblPerfWeight');
const perfDistM = document.getElementById('perfDistM');
const perfRwyHdg = document.getElementById('perfRwyHdg');
const perfSlope = document.getElementById('perfSlope');
const perfElevM = document.getElementById('perfElevM');
const perfWeightKg = document.getElementById('perfWeightKg');
const perfOatC = document.getElementById('perfOatC');
const perfQnh = document.getElementById('perfQnh');
const perfWindDir = document.getElementById('perfWindDir');
const perfWindSpd = document.getElementById('perfWindSpd');
const perfRwyCond = document.getElementById('perfRwyCond');
const perfToOpts = document.getElementById('perfToOpts');
const perfLdgOpts = document.getElementById('perfLdgOpts');
const perfFlap = document.getElementById('perfFlap');
const perfPacksOn = document.getElementById('perfPacksOn');
const perfAntiIce = document.getElementById('perfAntiIce');
const perfAutobrake = document.getElementById('perfAutobrake');
const perfReversers = document.getElementById('perfReversers');
const perfStatusBanner = document.getElementById('perfStatusBanner');
const perfKpiGrid = document.getElementById('perfKpiGrid');
const perfDistBar = document.getElementById('perfDistBar');
const perfMetaStrip = document.getElementById('perfMetaStrip');
const perfAlerts = document.getElementById('perfAlerts');
const perfSourceNote = document.getElementById('perfSourceNote');

let perfRunwayOptions = [];

function parseElevMeters(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return Math.round(val);
  const m = String(val || '').match(/-?\d+(?:\.\d+)?/);
  return m ? Math.round(Number(m[0])) : 10;
}

function normalizeRwyHeading(rawHdg, designator) {
  let hdg = ((Math.round(rawHdg) % 360) + 360) % 360;
  const num = parseInt(String(designator || ''), 10);
  if (Number.isFinite(num) && num >= 1 && num <= 36) {
    const approx = (num * 10) % 360;
    const diff = Math.abs(((hdg - approx + 540) % 360) - 180);
    if (diff > 90) hdg = (hdg + 180) % 360;
  }
  return hdg;
}

function buildRunwayChoices(detail, ap) {
  const list = [];
  const defaultElev = parseElevMeters(ap?.elev);
  for (const r of detail?.runways || []) {
    const len = r.lengthM || 3400;
    const wid = r.widthM || 45;
    if (r.endA?.designator) {
      const hdg = normalizeRwyHeading(r.endA.magBrg ?? r.endA.trueBrg ?? r.trueBrg ?? 0, r.endA.designator);
      list.push({
        des: r.endA.designator,
        label: `RWY ${r.endA.designator} (${len}m × ${wid}m · 航向 ${String(hdg).padStart(3, '0')}°)`,
        len,
        hdg,
        elev: parseElevMeters(r.endA.thrElev || defaultElev),
      });
    }
    if (r.endB?.designator) {
      const hdg = normalizeRwyHeading(r.endB.magBrg ?? r.endB.trueBrg ?? ((r.trueBrg || 0) + 180) % 360, r.endB.designator);
      list.push({
        des: r.endB.designator,
        label: `RWY ${r.endB.designator} (${len}m × ${wid}m · 航向 ${String(hdg).padStart(3, '0')}°)`,
        len,
        hdg,
        elev: parseElevMeters(r.endB.thrElev || defaultElev),
      });
    }
  }
  if (!list.length) {
    list.push({
      label: `默认跑道 (${ap?.maxRunwayM || 3400}m · 可手动编辑)`,
      len: ap?.maxRunwayM || 3400,
      hdg: 180,
      elev: defaultElev,
    });
  }
  return list;
}

function applyWxToPerfInputs(wx) {
  if (!wx) return;
  perfOatC.value = wx.oatC;
  perfQnh.value = wx.qnhHpa;
  perfWindDir.value = wx.windDir;
  perfWindSpd.value = wx.windSpdKt;
  if (wx.rwyCond) perfRwyCond.value = wx.rwyCond;
  perfMetarBox.textContent = `[${wx.source}] ${wx.rawMetar}`;
}

async function fetchLocalWeatherForPerf(force = false) {
  const ap = state.perfTab === 'DEP' ? state.depAp : state.arrAp;
  if (!ap) return;
  if (!force && state.wxCache[ap.icao]) {
    applyWxToPerfInputs(state.wxCache[ap.icao]);
    recalcRunwayPerformance();
    return;
  }
  btnFetchLocalWx.disabled = true;
  btnFetchLocalWx.textContent = '获取中...';
  perfMetarBox.textContent = `正在从 NOAA METAR / Open-Meteo 获取 ${ap.icao} 实时气象...`;
  try {
    let wx = null;
    try {
      const resp = await fetch(`/api/weather?icao=${encodeURIComponent(ap.icao)}&lat=${ap.lat}&lon=${ap.lon}`);
      if (resp.ok) {
        const parsed = await resp.json();
        if (parsed && parsed.ok) wx = parsed;
      }
    } catch {
      // Standalone Android APK / static hosting fallback to Open-Meteo direct
    }

    if (!wx) {
      const url =
        `https://api.open-meteo.com/v1/forecast?latitude=${ap.lat.toFixed(4)}&longitude=${ap.lon.toFixed(4)}` +
        `&current=temperature_2m,pressure_msl,wind_speed_10m,wind_direction_10m,weather_code&wind_speed_unit=kn`;
      const r2 = await fetch(url);
      if (!r2.ok) throw new Error(`Open-Meteo HTTP ${r2.status}`);
      const j2 = await r2.json();
      const c = j2.current || {};
      const wc = Number(c.weather_code || 0);
      let rwyCond = '6';
      if ([71, 73, 75, 77, 85, 86, 56, 57, 66, 67].includes(wc)) rwyCond = '3';
      else if (wc >= 51 && wc <= 99) rwyCond = '5';
      wx = {
        ok: true,
        source: 'Open-Meteo 实时气象 (直连)',
        icao: ap.icao,
        rawMetar: `${ap.icao} LIVE ${String(Math.round(c.wind_direction_10m || 0)).padStart(3, '0')}/${Math.round(c.wind_speed_10m || 0)}KT ${Math.round(c.temperature_2m ?? 15)}°C Q${Math.round(c.pressure_msl || 1013)}`,
        oatC: Math.round((c.temperature_2m ?? 15) * 10) / 10,
        qnhHpa: Math.round(c.pressure_msl || 1013),
        windDir: Math.round(c.wind_direction_10m || 0),
        windSpdKt: Math.round(c.wind_speed_10m || 0),
        rwyCond,
      };
    }

    state.wxCache[ap.icao] = wx;
    applyWxToPerfInputs(wx);
    recalcRunwayPerformance();
  } catch (err) {
    perfMetarBox.textContent = `实时天气获取失败 (${err.message})，可手动输入下方气象参数`;
  } finally {
    btnFetchLocalWx.disabled = false;
    btnFetchLocalWx.textContent = '获取当地实时天气 (METAR)';
  }
}

function recalcRunwayPerformance() {
  const aircraftId = selAircraft.value;
  const common = {
    aircraftId,
    rwyHdg: Number(perfRwyHdg.value) || 0,
    slopePct: Number(perfSlope.value) || 0,
    elevM: Number(perfElevM.value) || 0,
    oatC: Number(perfOatC.value) || 15,
    qnhHpa: Number(perfQnh.value) || 1013,
    windDir: Number(perfWindDir.value) || 0,
    windSpdKt: Number(perfWindSpd.value) || 0,
    rwyCond: perfRwyCond.value || '6',
  };

  let res;
  if (state.perfTab === 'DEP') {
    res = calcTakeoffPerformance({
      ...common,
      towKg: Number(perfWeightKg.value) || 63000,
      toraM: Number(perfDistM.value) || 3400,
      flap: perfFlap.value,
      packsOn: perfPacksOn.checked,
      antiIceOn: perfAntiIce.checked,
    });

    perfKpiGrid.innerHTML = `
      <div class="perf-kpi-box"><span>决断速度 V1</span><strong>${res.v1Kt} kt</strong></div>
      <div class="perf-kpi-box"><span>抬轮速度 VR</span><strong>${res.vrKt} kt</strong></div>
      <div class="perf-kpi-box"><span>安全起飞 V2</span><strong>${res.v2Kt} kt</strong></div>
      <div class="perf-kpi-box"><span>灵活减推力 FLEX</span><strong>${res.flexTempC !== null ? res.flexTempC + ' ℃' : 'TOGA'}</strong></div>
      <div class="perf-kpi-box"><span>起飞所需 TODR</span><strong>${res.todrM} m</strong></div>
      <div class="perf-kpi-box"><span>性能最大限重</span><strong>${(res.perfMtowKg / 1000).toFixed(1)} t</strong></div>
    `;
  } else {
    res = calcLandingPerformance({
      ...common,
      lwKg: Number(perfWeightKg.value) || 59800,
      ldaM: Number(perfDistM.value) || 3400,
      autobrake: perfAutobrake.value,
      reversers: Number(perfReversers.value),
    });

    perfKpiGrid.innerHTML = `
      <div class="perf-kpi-box"><span>基准进近 VREF</span><strong>${res.vrefKt} kt</strong></div>
      <div class="perf-kpi-box"><span>目标进近 VAPP</span><strong>${res.vappKt} kt</strong></div>
      <div class="perf-kpi-box"><span>实际着陆 ALD</span><strong>${res.aldM} m</strong></div>
      <div class="perf-kpi-box"><span>含15%余量 RLD</span><strong>${res.rldM} m</strong></div>
      <div class="perf-kpi-box"><span>可用距离 LDA</span><strong>${res.availDistM} m</strong></div>
      <div class="perf-kpi-box"><span>着陆余量 Margin</span><strong style="color:${res.marginM >= 0 ? '#34d399' : '#f87171'};">${res.marginM >= 0 ? '+' : ''}${res.marginM} m</strong></div>
    `;
  }

  // Status banner
  const statusMap = {
    PASS: { cls: 'pass', txt: state.perfTab === 'DEP' ? '✓ 满足起飞性能要求，允许放行 (PASS)' : '✓ 满足着陆性能要求，允许落地 (PASS)' },
    CAUTION: { cls: 'caution', txt: '⚠ 满足基本限制但裕度偏紧，请核查下方提示 (CAUTION)' },
    FAIL: { cls: 'fail', txt: '✕ 超出跑道或气象性能限制，禁止放行 (FAIL)' },
  };
  const sm = statusMap[res.status] || statusMap.PASS;
  perfStatusBanner.className = `perf-status-banner ${sm.cls}`;
  perfStatusBanner.textContent = sm.txt;

  // Distance progress bar
  const reqM = state.perfTab === 'DEP' ? res.reqDistM : res.rldM;
  const pct = Math.min(100, Math.round((reqM / Math.max(1, res.availDistM)) * 100));
  const barColor = res.marginM < 0 ? '#ef4444' : pct > 85 ? '#f59e0b' : '#10b981';
  perfDistBar.innerHTML = `
    <div style="display:flex;justify-content:space-between;font-size:11.5px;">
      <span>${state.perfTab === 'DEP' ? `所需最大距离 (TODR ${res.todrM}m / ASDR ${res.asdrM}m)` : `运行着陆距离 RLD (含15%安全余量)`}</span>
      <strong style="font-family:var(--font-mono);color:${barColor};">${reqM} / ${res.availDistM} m (${pct}%)</strong>
    </div>
    <div class="perf-bar-track"><div class="perf-bar-fill" style="width:${pct}%;background:${barColor};"></div></div>
    <div style="font-size:11px;color:var(--text-secondary);">剩余跑道安全余量：<strong style="color:${res.marginM >= 0 ? '#34d399' : '#f87171'};">${res.marginM >= 0 ? '+' : ''}${res.marginM} m</strong> · 道面：${res.rwyCondLabel}</div>
  `;

  // Wind & Atmosphere strip
  const hwLabel = res.wind.headwindKt >= 0 ? `顶风 ${res.wind.headwindKt} kt` : `顺风 ${Math.abs(res.wind.headwindKt)} kt`;
  perfMetaStrip.innerHTML = `
    <div>纵风分量: <strong>${hwLabel}</strong></div>
    <div>侧风分量: <strong>${res.wind.xwindSide} ${res.wind.crosswindKt} kt</strong></div>
    <div>压力高度 PA: <strong>${res.atm.paFt} ft</strong></div>
    <div>密度高度 DA: <strong>${res.atm.daFt} ft (ISA ${res.atm.isaDevC >= 0 ? '+' : ''}${res.atm.isaDevC}℃)</strong></div>
  `;

  if (res.alerts.length) {
    perfAlerts.innerHTML = res.alerts.map((a) => `<li>${a}</li>`).join('');
    perfAlerts.classList.remove('hidden');
  } else {
    perfAlerts.classList.add('hidden');
  }
  perfSourceNote.textContent = `计算依据：${res.sourceNote}`;
}

function loadPerfTab(tab) {
  state.perfTab = tab;
  tabPerfTo.classList.toggle('active', tab === 'DEP');
  tabPerfLdg.classList.toggle('active', tab === 'ARR');
  perfToOpts.classList.toggle('hidden', tab !== 'DEP');
  perfLdgOpts.classList.toggle('hidden', tab !== 'ARR');

  const ap = tab === 'DEP' ? state.depAp : state.arrAp;
  const detail = tab === 'DEP' ? state.depDetail : state.arrDetail;
  const activePlan = state.plans[state.selectedPlanIdx];

  perfApTitle.textContent = ap ? `${ap.icao} ${ap.name}` : '未选择机场';
  lblPerfDist.textContent = tab === 'DEP' ? '可用起飞距离 TORA (m)' : '可用着陆距离 LDA (m)';
  lblPerfWeight.textContent = tab === 'DEP' ? '起飞重量 TOW (kg)' : '着陆重量 LW (kg)';

  if (activePlan) {
    perfWeightKg.value = tab === 'DEP' ? activePlan.towKg : activePlan.lwKg;
  }

  perfRunwayOptions = buildRunwayChoices(detail, ap);
  perfSelRunway.innerHTML = perfRunwayOptions
    .map((r, i) => `<option value="${i}">${r.label}</option>`)
    .join('');

  // Sync with the departure/arrival runway selected in the main planner sidebar!
  const sidebarRwy = tab === 'DEP' ? selDepRwy.value : selArrRwy.value;
  let pickIdx = 0;
  if (sidebarRwy && sidebarRwy !== 'AUTO') {
    const foundIdx = perfRunwayOptions.findIndex((r) => r.des === sidebarRwy);
    if (foundIdx >= 0) pickIdx = foundIdx;
  }
  perfSelRunway.value = String(pickIdx);

  const r0 = perfRunwayOptions[pickIdx];
  if (r0) {
    perfDistM.value = r0.len;
    perfRwyHdg.value = r0.hdg;
    perfElevM.value = r0.elev;
    perfSlope.value = 0;
  }

  recalcRunwayPerformance();
  fetchLocalWeatherForPerf(false);
}

perfSelRunway.addEventListener('change', () => {
  const r = perfRunwayOptions[Number(perfSelRunway.value)];
  if (r) {
    perfDistM.value = r.len;
    perfRwyHdg.value = r.hdg;
    perfElevM.value = r.elev;
    recalcRunwayPerformance();
  }
});

[
  perfDistM, perfRwyHdg, perfSlope, perfElevM, perfWeightKg,
  perfOatC, perfQnh, perfWindDir, perfWindSpd,
  perfRwyCond, perfFlap, perfPacksOn, perfAntiIce, perfAutobrake, perfReversers,
].forEach((el) => {
  el.addEventListener('input', recalcRunwayPerformance);
  el.addEventListener('change', recalcRunwayPerformance);
});

btnOpenPerf.addEventListener('click', () => {
  perfModal.classList.remove('hidden');
  loadPerfTab('DEP');
});
btnClosePerf.addEventListener('click', () => perfModal.classList.add('hidden'));
perfModal.addEventListener('click', (e) => {
  if (e.target === perfModal) perfModal.classList.add('hidden');
});
tabPerfTo.addEventListener('click', () => loadPerfTab('DEP'));
tabPerfLdg.addEventListener('click', () => loadPerfTab('ARR'));
btnFetchLocalWx.addEventListener('click', () => fetchLocalWeatherForPerf(true));

// ============================================================
// Interactive Map Custom Route Builder (Pick Waypoints & Airway Segments -> Generate OFP)
// ============================================================
const btnCustomRouteMode = document.getElementById('btnCustomRouteMode');
const btnShowAllAirways = document.getElementById('btnShowAllAirways');
const customRouteBar = document.getElementById('customRouteBar');
const customRouteChips = document.getElementById('customRouteChips');
const customInsertHint = document.getElementById('customInsertHint');
const btnLoadActiveToCustom = document.getElementById('btnLoadActiveToCustom');
const btnUndoCustomPt = document.getElementById('btnUndoCustomPt');
const btnClearCustomPts = document.getElementById('btnClearCustomPts');
const btnBuildCustomOfp = document.getElementById('btnBuildCustomOfp');
const inpRouteString = document.getElementById('inpRouteString');
const btnParseRouteStr = document.getElementById('btnParseRouteStr');
const btnClearRouteStr = document.getElementById('btnClearRouteStr');

let pickAirwaysBuilt = false;

function loadActivePlanIntoCustom() {
  const activePlan = state.plans[state.selectedPlanIdx];
  if (!activePlan?.legs?.length) return;
  const items = [];
  // Convert active plan's enroute waypoints (excluding DEP and ARR endpoints) into editable customItems
  for (let i = 0; i < activePlan.legs.length - 1; i++) {
    const leg = activePlan.legs[i];
    const to = leg.to;
    if (!to || to.id === state.depAp?.icao || to.id === state.arrAp?.icao) continue;
    const isTerminalFirst = i === 0;
    items.push({
      id: to.id,
      lat: to.lat,
      lon: to.lon,
      viaAirway: isTerminalFirst ? '' : leg.airway,
      meaM: isTerminalFirst ? 0 : (leg.meaM || 0),
    });
  }
  state.customItems = items;
  state.customInsertAfterIdx = null;
  renderCustomDraft();
}

function renderCustomDraft() {
  customDraftLayer.clearLayers();

  if (state.customInsertAfterIdx !== null && state.customInsertAfterIdx >= state.customItems.length) {
    state.customInsertAfterIdx = null;
  }

  if (state.customInsertAfterIdx !== null && state.customItems[state.customInsertAfterIdx]) {
    const anchor = state.customItems[state.customInsertAfterIdx];
    customInsertHint.textContent = `— 当前插入点：在 ${anchor.id} 之后插入（单击图上航路点/航段即可插入，再点 ${anchor.id} 取消）`;
    customInsertHint.style.color = '#fbbf24';
  } else {
    customInsertHint.textContent = '— 点标签 × 可删点，点标签可选中间插入位置，再点图上航路点/航段修改';
    customInsertHint.style.color = '';
  }

  // Render chip bar
  const depTag = state.depAp ? `<span class="cr-chip ap">${state.depAp.icao}</span>` : '';
  const arrTag = state.arrAp ? `<span class="cr-chip ap">${state.arrAp.icao}</span>` : '';
  if (!state.customItems.length) {
    customRouteChips.innerHTML = `${depTag}<span class="cr-aw">→ 请在地图上单击航路点或航段，或点「载入当前航路」→</span>${arrTag}`;
    return;
  }

  const midHtml = state.customItems
    .map((it, idx) => {
      const aw = idx > 0 && it.viaAirway ? `<span class="cr-aw">─ ${it.viaAirway} →</span>` : '<span class="cr-aw">→</span>';
      const isCursor = state.customInsertAfterIdx === idx;
      return `${aw}<span class="cr-chip ${isCursor ? 'insert-after' : ''}" data-idx="${idx}" title="单击选中在此点后插入新航路点/航段">${it.id}<button type="button" data-rm="${idx}" title="移除该点">×</button></span>`;
    })
    .join('');
  customRouteChips.innerHTML = `${depTag}${midHtml}<span class="cr-aw">→</span>${arrTag}`;

  customRouteChips.querySelectorAll('.cr-chip[data-idx]').forEach((chip) => {
    chip.addEventListener('click', (e) => {
      if (e.target.closest('button[data-rm]')) return;
      const idx = Number(chip.dataset.idx);
      state.customInsertAfterIdx = state.customInsertAfterIdx === idx ? null : idx;
      renderCustomDraft();
    });
  });

  customRouteChips.querySelectorAll('button[data-rm]').forEach((b) => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const rmIdx = Number(b.dataset.rm);
      state.customItems.splice(rmIdx, 1);
      // Clear stale viaAirway on the next point so buildCustomRouteLegs cleanly bridges the gap
      if (state.customItems[rmIdx]) {
        state.customItems[rmIdx].viaAirway = '';
        state.customItems[rmIdx].meaM = 0;
      }
      if (state.customInsertAfterIdx !== null) {
        if (state.customInsertAfterIdx === rmIdx) state.customInsertAfterIdx = null;
        else if (state.customInsertAfterIdx > rmIdx) state.customInsertAfterIdx--;
      }
      renderCustomDraft();
    });
  });

  // Draw live emerald preview polyline on map
  const pts = [];
  if (state.depAp) pts.push([state.depAp.lat, state.depAp.lon]);
  for (const it of state.customItems) pts.push([it.lat, it.lon]);
  if (state.arrAp) pts.push([state.arrAp.lat, state.arrAp.lon]);

  if (pts.length >= 2) {
    L.polyline(pts, {
      color: '#10b981',
      weight: 4,
      opacity: 0.92,
      dashArray: '8 5',
    }).addTo(customDraftLayer);
  }

  state.customItems.forEach((it, idx) => {
    const isCursor = state.customInsertAfterIdx === idx;
    const m = L.circleMarker([it.lat, it.lon], {
      radius: isCursor ? 7 : 5.5,
      color: isCursor ? '#b45309' : '#065f46',
      fillColor: isCursor ? '#f59e0b' : '#10b981',
      fillOpacity: 1,
      weight: 2,
    })
      .bindTooltip(`${idx + 1}. ${it.id}${isCursor ? ' [在此后插入]' : ' (点此设为插入点)'}`, {
        permanent: isCursor || state.customItems.length <= 12,
        direction: 'top',
        offset: [0, -6],
        className: 'wp-label-tooltip',
      })
      .addTo(customDraftLayer);
    m.on('click', (ev) => {
      L.DomEvent.stopPropagation(ev);
      state.customInsertAfterIdx = state.customInsertAfterIdx === idx ? null : idx;
      renderCustomDraft();
    });
  });
}

function insertCustomItemsAtCursor(newItems) {
  if (!newItems.length) return;
  const insertAt =
    state.customInsertAfterIdx !== null ? state.customInsertAfterIdx + 1 : state.customItems.length;
  state.customItems.splice(insertAt, 0, ...newItems);
  // Clear viaAirway on the item right after inserted items so engine bridges automatically
  const afterIdx = insertAt + newItems.length;
  if (state.customItems[afterIdx]) {
    state.customItems[afterIdx].viaAirway = '';
    state.customItems[afterIdx].meaM = 0;
  }
  if (state.customInsertAfterIdx !== null) {
    state.customInsertAfterIdx = insertAt + newItems.length - 1;
  }
  renderCustomDraft();
}

function appendCustomWaypoint(wp) {
  const prevIdx =
    state.customInsertAfterIdx !== null ? state.customInsertAfterIdx : state.customItems.length - 1;
  const prev = prevIdx >= 0 ? state.customItems[prevIdx] : null;
  if (prev && prev.id === wp.id && distNm(prev.lat, prev.lon, wp.lat, wp.lon) < 1) return;
  insertCustomItemsAtCursor([{ id: wp.id, lat: wp.lat, lon: wp.lon }]);
}

function appendCustomSegment(a, b, airway, meaM) {
  const prevIdx =
    state.customInsertAfterIdx !== null ? state.customInsertAfterIdx : state.customItems.length - 1;
  const prev = prevIdx >= 0 ? state.customItems[prevIdx] : null;
  if (prev) {
    if (prev.id === a.id && distNm(prev.lat, prev.lon, a.lat, a.lon) < 1) {
      insertCustomItemsAtCursor([{ id: b.id, lat: b.lat, lon: b.lon, viaAirway: airway, meaM }]);
    } else if (prev.id === b.id && distNm(prev.lat, prev.lon, b.lat, b.lon) < 1) {
      insertCustomItemsAtCursor([{ id: a.id, lat: a.lat, lon: a.lon, viaAirway: airway, meaM }]);
    } else {
      const dA = distNm(prev.lat, prev.lon, a.lat, a.lon);
      const dB = distNm(prev.lat, prev.lon, b.lat, b.lon);
      const first = dA <= dB ? a : b;
      const second = dA <= dB ? b : a;
      insertCustomItemsAtCursor([
        { id: first.id, lat: first.lat, lon: first.lon },
        { id: second.id, lat: second.lat, lon: second.lon, viaAirway: airway, meaM },
      ]);
    }
  } else {
    const refLat = state.depAp?.lat ?? 35;
    const refLon = state.depAp?.lon ?? 110;
    const dA = distNm(refLat, refLon, a.lat, a.lon);
    const dB = distNm(refLat, refLon, b.lat, b.lon);
    const first = dA <= dB ? a : b;
    const second = dA <= dB ? b : a;
    insertCustomItemsAtCursor([
      { id: first.id, lat: first.lat, lon: first.lon },
      { id: second.id, lat: second.lat, lon: second.lon, viaAirway: airway, meaM },
    ]);
  }
}

function buildPickableAirwaysLayer() {
  if (pickAirwaysBuilt || !data.airways?.airways) return;
  pickAirwaysLayer.clearLayers();

  // Group shared airways per undirected segment so tooltip lists all airways on that segment!
  const segMap = new Map();
  for (const aw of data.airways.airways) {
    const code = aw.c || '';
    const series = aw.s || '';
    const pts = aw.p || [];
    const segs = aw.g || [];
    for (let i = 0; i < pts.length - 1; i++) {
      const p1 = pts[i], p2 = pts[i + 1];
      if (!p1 || !p2 || !p1[1] || !p2[1]) continue;
      const a = { id: String(p1[0]), lat: Number(p1[1]), lon: Number(p1[2]) };
      const b = { id: String(p2[0]), lat: Number(p2[1]), lon: Number(p2[2]) };
      const segKey = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;

      const segInfo = segs[i] || [];
      const dir = segInfo[0] || '↓↑';
      const distNmVal = Number(segInfo[2]) || Math.round(distNm(a.lat, a.lon, b.lat, b.lon));
      const meaM = Number(segInfo[3]) || 0;

      if (!segMap.has(segKey)) {
        segMap.set(segKey, { a, b, codes: [code], series, dir, distNm: distNmVal, meaM });
      } else {
        const ex = segMap.get(segKey);
        if (!ex.codes.includes(code)) ex.codes.push(code);
        if (!ex.meaM && meaM) ex.meaM = meaM;
      }
    }
  }

  const isTrunk = (s) => ['A', 'B', 'G', 'R'].includes(s);

  for (const seg of segMap.values()) {
    const baseColor = isTrunk(seg.series) ? '#2563eb' : '#475569';
    const baseWeight = isTrunk(seg.series) ? 1.8 : 1.3;
    const line = L.polyline(
      [
        [seg.a.lat, seg.a.lon],
        [seg.b.lat, seg.b.lon],
      ],
      {
        renderer: pickCanvasRenderer,
        color: baseColor,
        weight: baseWeight,
        opacity: isTrunk(seg.series) ? 0.58 : 0.42,
      }
    );

    const awLabel = seg.codes.join('/');
    line.bindTooltip(
      `<strong>${awLabel}</strong>: ${seg.a.id} ${seg.dir} ${seg.b.id} (${seg.distNm}NM${seg.meaM ? ` · MEA ${seg.meaM}m` : ''})${state.customRouteMode ? ' · 点击加入航段' : ''}`,
      { sticky: true, direction: 'top' }
    );
    line.on('mouseover', () => {
      line.setStyle({ color: '#f59e0b', weight: 3.5, opacity: 0.95 });
    });
    line.on('mouseout', () => {
      line.setStyle({ color: baseColor, weight: baseWeight, opacity: isTrunk(seg.series) ? 0.58 : 0.42 });
    });
    line.on('click', (ev) => {
      if (!state.customRouteMode) return;
      L.DomEvent.stopPropagation(ev);
      appendCustomSegment(seg.a, seg.b, seg.codes[0], seg.meaM);
    });
    line.addTo(pickAirwaysLayer);
  }
  pickAirwaysBuilt = true;
}

function renderVisiblePickableWaypoints() {
  pickWaypointsLayer.clearLayers();
  if (!state.customRouteMode || !state.activeGraph) return;

  const zoom = map.getZoom();
  const bounds = map.getBounds().pad(0.1);
  const maxNodes = zoom >= 7 ? 500 : zoom >= 6 ? 260 : 120;
  let count = 0;

  for (const n of state.activeGraph.values()) {
    if (!bounds.contains([n.lat, n.lon])) continue;
    // At low zoom (<6), show only junction nodes (degree >= 3) to keep map crisp
    if (zoom < 6 && (n.edges?.length || 0) < 3) continue;
    if (count++ >= maxNodes) break;

    const m = L.circleMarker([n.lat, n.lon], {
      renderer: pickCanvasRenderer,
      radius: zoom >= 7 ? 4.5 : 3.5,
      color: '#0f766e',
      fillColor: '#ffffff',
      fillOpacity: 0.95,
      weight: 1.6,
    });
    m.bindTooltip(`${n.id} · 点击加入航路点`, { direction: 'top', offset: [0, -4] });
    m.on('click', (ev) => {
      L.DomEvent.stopPropagation(ev);
      appendCustomWaypoint(n);
    });
    m.addTo(pickWaypointsLayer);
  }
}

let showAllAirways = false;

function setShowAllAirways(visible) {
  showAllAirways = visible;
  btnShowAllAirways.classList.toggle('active', visible);
  if (visible) {
    buildPickableAirwaysLayer();
    pickAirwaysLayer.addTo(map);
  } else if (!state.customRouteMode) {
    map.removeLayer(pickAirwaysLayer);
  }
}

btnShowAllAirways.addEventListener('click', () => {
  setShowAllAirways(!showAllAirways);
});

function setCustomRouteMode(enabled) {
  state.customRouteMode = enabled;
  btnCustomRouteMode.classList.toggle('active', enabled);
  customRouteBar.classList.toggle('hidden', !enabled);

  if (enabled) {
    if (!state.activeGraph && data.airways) {
      state.activeGraph = buildAirwayGraph(data.airways, data.airspace, chkAvoidRestricted.checked);
    }
    setShowAllAirways(true);
    pickWaypointsLayer.addTo(map);
    renderVisiblePickableWaypoints();
    // Auto-import the currently selected planned route so user can edit directly on top of it!
    if (!state.customItems.length && state.plans[state.selectedPlanIdx]) {
      loadActivePlanIntoCustom();
    } else {
      renderCustomDraft();
    }
  } else {
    if (!showAllAirways) map.removeLayer(pickAirwaysLayer);
    map.removeLayer(pickWaypointsLayer);
    customDraftLayer.clearLayers();
  }
}

btnLoadActiveToCustom.addEventListener('click', () => {
  loadActivePlanIntoCustom();
});

btnCustomRouteMode.addEventListener('click', () => {
  setCustomRouteMode(!state.customRouteMode);
});

btnUndoCustomPt.addEventListener('click', () => {
  if (state.customInsertAfterIdx !== null && state.customInsertAfterIdx < state.customItems.length) {
    state.customItems.splice(state.customInsertAfterIdx, 1);
    state.customInsertAfterIdx = state.customInsertAfterIdx > 0 ? state.customInsertAfterIdx - 1 : null;
  } else {
    state.customItems.pop();
  }
  renderCustomDraft();
});

btnClearCustomPts.addEventListener('click', () => {
  state.customItems = [];
  state.customInsertAfterIdx = null;
  renderCustomDraft();
});

btnBuildCustomOfp.addEventListener('click', () => {
  if (!state.depAp || !state.arrAp) {
    showStatus('请先选择起飞和目的机场', true);
    return;
  }
  if (!state.customItems.length) {
    showStatus('请先在航路图上单击至少 1 个航路点或航段', true);
    return;
  }

  const depRwy = selDepRwy.value || 'AUTO';
  const arrRwy = selArrRwy.value || 'AUTO';
  const { sidExits: depSidExits } = extractTerminalTransitions(state.depDetail, depRwy, selDepSid.value, 'AUTO');
  const { starEntries: arrStarEntries } = extractTerminalTransitions(state.arrDetail, arrRwy, 'AUTO', selArrStar.value);

  const customLegs = buildCustomRouteLegs({
    customItems: state.customItems,
    graph: state.activeGraph,
    depAp: state.depAp,
    arrAp: state.arrAp,
    depSidExits,
    arrStarEntries,
  });

  if (!customLegs.length) {
    showStatus('自定义航路生成失败，请检查所选航路点', true);
    return;
  }

  customLegs.isCustomRoute = true;
  // Replace any previous custom route in cachedRawRoutes and keep auto alternatives alongside it
  cachedRawRoutes = [customLegs, ...cachedRawRoutes.filter((r) => !r.isCustomRoute)];

  // Re-evaluate enroute alternates along the user's custom route
  const aircraftId = selAircraft.value;
  const zfwKg = Number(inpZfw.value) || 58000;
  const alts = recommendAllAlternates({
    allAirports: data.airports,
    depAp: state.depAp,
    arrAp: state.arrAp,
    legs: customLegs,
    aircraftId,
    c919Fcom: data.c919Fcom,
    lwKg: zfwKg + 2500,
    excludeJointMilitary: chkAvoidJointMilitary.checked,
  });
  state.enrouteAlts = alts.enrouteAlts;
  if (alts.enrouteAlts.length) state.selectedEnrAlt = alts.enrouteAlts[0];

  setCustomRouteMode(false);
  recomputePlansWithSelectedAlt(false);
  showStatus(
    `★ 已根据你图上自选的 ${state.customItems.length} 个航路点生成完整计算机航路 (OFP)：共 ${customLegs.length} 航段`
  );
});

map.on('moveend zoomend', () => {
  if (state.customRouteMode) renderVisiblePickableWaypoints();
});

// Direct ATC Route String Parser & Plotter
async function applyRouteStringInput() {
  const rawStr = (inpRouteString.value || '').trim();
  if (!rawStr) {
    showStatus('请输入或粘贴一条 ATC 航路字符串（如 ZSPD PIKAS V53 YCH ... DUMAP ZBAA）', true);
    return;
  }

  // Pre-detect DEP/ARR ICAO codes at start/end so we can load their terminal SID/STAR JSONs first
  const tokens = rawStr.toUpperCase().replace(/[,;，；\r\n]+/g, ' ').trim().split(/\s+/);
  const extractAp = (tok) => {
    const m = (tok || '').match(/^([A-Z]{4})(?:\/(\d{2}[LRC]?))?$/);
    if (!m) return null;
    const ap = data.airports.find((a) => a.icao === m[1]);
    return ap ? { ap, rwy: m[2] || null } : null;
  };
  const firstAp = extractAp(tokens[0]);
  const lastAp = tokens.length > 1 ? extractAp(tokens[tokens.length - 1]) : null;

  const targetDep = firstAp?.ap || state.depAp || findAirport(inpDep.value);
  const targetArr = lastAp?.ap || state.arrAp || findAirport(inpArr.value);

  if (targetDep && targetDep.icao !== state.depAp?.icao) {
    inpDep.value = targetDep.icao;
    state.depDetail = await fetchAirportDetail(targetDep.icao);
    populateRunwaySelect(selDepRwy, state.depDetail, state.depAp?.icao, targetDep.icao);
    state.depAp = targetDep;
  }
  if (targetArr && targetArr.icao !== state.arrAp?.icao) {
    inpArr.value = targetArr.icao;
    state.arrDetail = await fetchAirportDetail(targetArr.icao);
    populateRunwaySelect(selArrRwy, state.arrDetail, state.arrAp?.icao, targetArr.icao);
    state.arrAp = targetArr;
  }
  if (firstAp?.rwy) selDepRwy.value = firstAp.rwy;
  if (lastAp?.rwy) selArrRwy.value = lastAp.rwy;

  const depRwy = selDepRwy.value || 'AUTO';
  const arrRwy = selArrRwy.value || 'AUTO';
  populateProcedureSelect(selDepSid, state.depDetail, 'SID', depRwy, state.depAp?.icao, state.depAp?.icao);
  populateProcedureSelect(selArrStar, state.arrDetail, 'STAR', arrRwy, state.arrAp?.icao, state.arrAp?.icao);

  const { sidExits: depSidExits } = extractTerminalTransitions(state.depDetail, depRwy, 'AUTO', 'AUTO');
  const { starEntries: arrStarEntries } = extractTerminalTransitions(state.arrDetail, arrRwy, 'AUTO', 'AUTO');

  const extraWaypoints = [
    ...(data.waypoints || []),
    ...(state.depDetail?.waypoints || []),
    ...(state.arrDetail?.waypoints || []),
  ];

  const parsed = parseAtcRouteString({
    routeStr: rawStr,
    airwaysData: data.airways,
    allAirports: data.airports,
    depAp: targetDep,
    arrAp: targetArr,
    depSidExits,
    arrStarEntries,
    extraWaypoints,
  });

  if (parsed.error || !parsed.legs?.length) {
    showStatus(parsed.error || '未能解析出有效航路', true);
    return;
  }

  const parsedLegs = parsed.legs;
  parsedLegs.isCustomRoute = true;

  // Ensure DEP/ARR are set even if user pasted a pure enroute string without ICAO codes
  if (!state.depAp && parsed.parsedDepAp) state.depAp = parsed.parsedDepAp;
  if (!state.arrAp && parsed.parsedArrAp) state.arrAp = parsed.parsedArrAp;
  if (!state.depAp) state.depAp = { icao: parsedLegs[0].from.id, name: parsedLegs[0].from.id, lat: parsedLegs[0].from.lat, lon: parsedLegs[0].from.lon };
  if (!state.arrAp) state.arrAp = { icao: parsedLegs[parsedLegs.length - 1].to.id, name: parsedLegs[parsedLegs.length - 1].to.id, lat: parsedLegs[parsedLegs.length - 1].to.lat, lon: parsedLegs[parsedLegs.length - 1].to.lon };

  cachedRawRoutes = [parsedLegs, ...cachedRawRoutes.filter((r) => !r.isCustomRoute)];

  // Recompute alternates along the parsed route
  const aircraftId = selAircraft.value;
  const zfwKg = Number(inpZfw.value) || 58000;
  const alts = recommendAllAlternates({
    allAirports: data.airports,
    depAp: state.depAp,
    arrAp: state.arrAp,
    legs: parsedLegs,
    aircraftId,
    c919Fcom: data.c919Fcom,
    lwKg: zfwKg + 2500,
    excludeJointMilitary: chkAvoidJointMilitary.checked,
  });
  state.takeoffAlts = alts.takeoffAlts;
  state.enrouteAlts = alts.enrouteAlts;
  state.destAlts = alts.destAlts;
  state.selectedToAlt = alts.takeoffAlts[0] || null;
  state.selectedEnrAlt = alts.enrouteAlts[0] || null;
  state.selectedDestAlt = alts.destAlts[0] || null;

  setCustomRouteMode(false);
  recomputePlansWithSelectedAlt(false);
  loadActivePlanIntoCustom(); // Sync into customItems so user can also tweak it on map immediately!

  const unkNote = parsed.unknownTokens?.length ? `（已跳过未识别项：${parsed.unknownTokens.join(', ')}）` : '';
  showStatus(`★ 已解析航路串并绘制：共展开 ${parsedLegs.length} 航段${unkNote}`);
}

btnParseRouteStr.addEventListener('click', applyRouteStringInput);
btnClearRouteStr.addEventListener('click', () => {
  inpRouteString.value = '';
  inpRouteString.focus();
  state.customItems = [];
  state.customInsertAfterIdx = null;
  cachedRawRoutes = [];
  state.plans = [];
  state.selectedPlanIdx = 0;
  state.takeoffAlts = [];
  state.enrouteAlts = [];
  state.destAlts = [];
  state.selectedToAlt = null;
  state.selectedEnrAlt = null;
  state.selectedDestAlt = null;

  routesLayer.clearLayers();
  altLayer.clearLayers();
  customDraftLayer.clearLayers();
  if (state.customRouteMode) renderCustomDraft();

  renderRouteCards();
  renderAlternateSelectors();
  ofpKpis.innerHTML = `<span style="color:var(--text-muted);">已清空航路 — 点击「计算航路与签派」或输入航路串重新规划</span>`;
  ofpWarn.classList.add('hidden');
  ofpRouteStr.classList.add('hidden');
  ofpRouteStr.innerHTML = '';
  ofpHandovers.classList.add('hidden');
  ofpHandovers.innerHTML = '';
  btnCopyRoute.classList.add('hidden');
  if (btnExportBriefing) btnExportBriefing.classList.add('hidden');
  ofpTableBody.innerHTML = '';

  showStatus('已清空航路串及图上绘制的航路');
});
inpRouteString.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    applyRouteStringInput();
  }
});

// ======================= ADS-B TRACK -> NAIP 2606 ROUTE FITTER =======================
const adsbAirportCache = new Map();
async function loadAdsbAirportDetail(icao) {
  const key = String(icao || '').toUpperCase();
  if (!key) return null;
  if (adsbAirportCache.has(key)) return adsbAirportCache.get(key);
  const resp = await fetch(`./data/airports/${key}.json`);
  if (!resp.ok) return null;
  const j = await resp.json();
  adsbAirportCache.set(key, j);
  return j;
}

const CN_IATA_TO_ICAO = {
  MU: 'CES', CA: 'CCA', CZ: 'CSN', HU: 'CHH', MF: 'CXA', '3U': 'CSC',
  ZH: 'CSZ', FM: 'CSH', SC: 'CDG', HO: 'DKH', '9C': 'CQH', GS: 'GCR',
  JD: 'CBJ', KN: 'CUA', BK: 'OKA', EU: 'UEA', GJ: 'CDC', PN: 'CHB',
  TV: 'TBA', '8L': 'LKE', KY: 'KNA', QW: 'QDA', UQ: 'CUH', Y8: 'YZR',
  NS: 'HBH', JR: 'JOY', G5: 'HXA', O3: 'CSS', CF: 'CYZ', DZ: 'EPA',
  GT: 'CGH', DR: 'DRK', FU: 'FZA', GY: 'CGZ', A6: 'HTU', '9H': 'CGN',
  RY: 'CJX', AQ: 'JYH',
};

function toFlightAwareIdent(raw) {
  const s = String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!s) return '';
  // Match 2-char IATA prefix + 1-4 digits (e.g. MU5101, 3U8881, 9C8888)
  const m = s.match(/^([A-Z0-9]{2})(\d{1,4}[A-Z]?)$/);
  if (m && CN_IATA_TO_ICAO[m[1]]) {
    return CN_IATA_TO_ICAO[m[1]] + m[2];
  }
  return s;
}

function initAdsbFitterUi() {
  const inpFa = document.getElementById('inpFaFlight');
  const btnOpenFa = document.getElementById('btnOpenFlightAware');
  const fileInp = document.getElementById('adsbFileInput');
  const btnPick = document.getElementById('btnPickAdsbFile');
  const btnTogglePaste = document.getElementById('btnToggleAdsbPaste');
  const pasteBox = document.getElementById('adsbPasteBox');
  const txtPaste = document.getElementById('txtAdsbPaste');
  const btnFitPaste = document.getElementById('btnFitAdsbPaste');
  const btnClear = document.getElementById('btnClearAdsb');
  const resultBox = document.getElementById('adsbFitResult');
  if (!btnPick || !fileInp || !resultBox) return;

  const openFlightAwarePage = () => {
    const raw = inpFa?.value.trim() || '';
    const ident = toFlightAwareIdent(raw);
    const url = ident
      ? `https://www.flightaware.com/live/flight/${encodeURIComponent(ident)}`
      : 'https://www.flightaware.com/live/';
    window.open(url, '_blank', 'noopener');
    if (pasteBox) pasteBox.classList.remove('hidden');
    if (ident) showStatus(`已打开 FlightAware (${ident})，进入 View Track Log 全选复制航迹表后粘到下方即可拟合！`);
  };
  if (btnOpenFa) btnOpenFa.addEventListener('click', openFlightAwarePage);
  if (inpFa) {
    inpFa.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        openFlightAwarePage();
      }
    });
  }

  const renderAdsbFitOnMap = (parsed, fit) => {
    adsbLayer.clearLayers();
    const rawLatLngs = fit.trackPoints.map((p) => [p.lat, p.lon]);
    if (rawLatLngs.length >= 2) {
      L.polyline(rawLatLngs, {
        color: '#10b981',
        weight: 3.2,
        opacity: 0.9,
        dashArray: '6 5',
        renderer: canvasRenderer,
      })
        .bindTooltip(`真实 ADS-B 轨迹 (${parsed.callsign || parsed.format}, ${fit.stats.rawPointCount} 点)`, { sticky: true })
        .addTo(adsbLayer);
    }

    const fitLatLngs = fit.fittedNodes.map((n) => [n.lat, n.lon]);
    if (fitLatLngs.length >= 2) {
      L.polyline(fitLatLngs, {
        color: '#0284c7',
        weight: 3.5,
        opacity: 0.92,
        renderer: canvasRenderer,
      })
        .bindTooltip(`拟合 NAIP 2606 航路: ${fit.routeString}`, { sticky: true })
        .addTo(adsbLayer);
    }

    for (const n of fit.fittedNodes) {
      const isTerm = n.key === '__START__' || n.key === '__END__';
      L.circleMarker([n.lat, n.lon], {
        radius: isTerm ? 6 : 4.5,
        color: isTerm ? '#0f766e' : '#0284c7',
        fillColor: '#ffffff',
        fillOpacity: 1,
        weight: 2.2,
      })
        .bindTooltip(`${n.id}${n.trackDistNm ? ` (偏航 ${n.trackDistNm.toFixed(1)} NM)` : ''}`, {
          permanent: !isTerm && fit.fittedNodes.length <= 22,
          direction: 'top',
          offset: [0, -6],
          className: 'wp-label-tooltip',
        })
        .addTo(adsbLayer);
    }

    if (rawLatLngs.length >= 2) {
      map.fitBounds(L.latLngBounds(rawLatLngs), { padding: [45, 45] });
    }
  };

  const runFitFromText = async (text, fileName = '') => {
    if (!data.airways) {
      showStatus('航路数据仍在加载，请稍候 1 秒再试', true);
      return;
    }
    resultBox.classList.remove('hidden');
    resultBox.innerHTML = `<span style="color:#38bdf8;">⏳ 正在解析 ADS-B 轨迹并匹配全国 NAIP 2606 航路网...</span>`;
    try {
      const parsed = parseAdsbTrackText(text, fileName);
      const airwaysList = data.airways.airways || data.airways || [];
      const fit = await fitAdsbToNaipRoute(parsed.points, {
        airports: data.airports,
        airwaysList,
        loadAirportDetail: loadAdsbAirportDetail,
      });

      renderAdsbFitOnMap(parsed, fit);
      if (btnClear) btnClear.classList.remove('hidden');

      const depText = fit.depAp ? `${fit.depAp.icao} ${fit.depAp.name}` : '未知起点';
      const arrText = fit.arrAp ? `${fit.arrAp.icao} ${fit.arrAp.name}` : '未知终点';
      const sidText = fit.matchedSid ? `${fit.matchedSid.name} (RWY${fit.matchedSid.runway || '-'})` : '未匹配/直飞';
      const starText = fit.matchedStar ? `${fit.matchedStar.name} (RWY${fit.matchedStar.runway || '-'})` : '未匹配/直飞';

      resultBox.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:4px;">
          <strong style="color:#34d399;">${parsed.callsign ? parsed.callsign + ' · ' : ''}${depText} → ${arrText}</strong>
          <span style="font-size:10px;color:var(--text-muted);">${parsed.format}</span>
        </div>
        <div style="font-size:10.5px;color:#cbd5e1;margin-bottom:5px;">
          SID: <strong>${sidText}</strong> · STAR: <strong>${starText}</strong><br/>
          轨迹 ${fit.stats.totalTrackNm} NM (${fit.stats.rawPointCount}点) · 平均偏航 <strong>${fit.stats.avgErrNm} NM</strong> · 航路覆盖 <strong>${fit.stats.airwayCoveragePct}%</strong>
        </div>
        <div style="font-family:var(--font-mono);font-size:11px;padding:5px 7px;border-radius:5px;background:#020617;border:1px solid var(--border);color:#7dd3fc;word-break:break-all;margin-bottom:6px;user-select:all;">
          ${fit.routeString}
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" id="btnAdsbCopyRoute" class="btn btn-secondary btn-xs">📋 复制航路串</button>
          <button type="button" id="btnAdsbApplyToPlanner" class="btn btn-primary btn-xs">✈ 填入航路规划算油耗</button>
        </div>
        <div style="margin-top:5px;font-size:10px;color:var(--text-muted);">
          <span style="color:#10b981;">--- 绿虚线</span> 真实 ADS-B 轨迹 &nbsp;|&nbsp; <span style="color:#0284c7;">━━ 蓝实线</span> 拟合 NAIP 2606 航路
        </div>
      `;

      document.getElementById('btnAdsbCopyRoute')?.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(fit.routeString);
          showStatus('已复制拟合航路串！');
        } catch {}
      });

      document.getElementById('btnAdsbApplyToPlanner')?.addEventListener('click', () => {
        if (fit.depAp) inpDep.value = fit.depAp.icao;
        if (fit.arrAp) inpArr.value = fit.arrAp.icao;
        inpRouteString.value = fit.routeString;
        applyRouteStringInput();
        showStatus(`已将拟合航路填入签派规划：${fit.routeString}`);
      });

      showStatus(`ADS-B 拟合完成：${fit.routeString}（平均偏差 ${fit.stats.avgErrNm} NM）`);
    } catch (err) {
      resultBox.innerHTML = `<span style="color:#f87171;">❌ 拟合失败：${err.message || err}</span>`;
      showStatus(`ADS-B 拟合失败: ${err.message || err}`, true);
    }
  };

  btnPick.addEventListener('click', () => fileInp.click());
  fileInp.addEventListener('change', async () => {
    const f = fileInp.files?.[0];
    if (!f) return;
    const text = await f.text();
    await runFitFromText(text, f.name);
    fileInp.value = '';
  });

  if (btnTogglePaste && pasteBox) {
    btnTogglePaste.addEventListener('click', () => {
      pasteBox.classList.toggle('hidden');
    });
  }

  if (btnFitPaste && txtPaste) {
    btnFitPaste.addEventListener('click', () => {
      if (!txtPaste.value.trim()) {
        showStatus('请先粘贴 KML 或 Track Log 轨迹文本', true);
        return;
      }
      runFitFromText(txtPaste.value, 'pasted.txt');
    });
  }

  if (btnClear) {
    btnClear.addEventListener('click', () => {
      adsbLayer.clearLayers();
      resultBox.classList.add('hidden');
      resultBox.innerHTML = '';
      btnClear.classList.add('hidden');
      if (txtPaste) txtPaste.value = '';
      showStatus('已清除 ADS-B 轨迹与拟合图层');
    });
  }
}

initAdsbFitterUi();

let _wpLookupCache = null;
function getWpCoordLookup() {
  if (_wpLookupCache) return _wpLookupCache;
  const m = new Map();
  for (const w of data.waypoints || []) {
    if (Array.isArray(w)) {
      const id = String(w[0] || '').toUpperCase();
      if (id && !m.has(id)) m.set(id, { id, lat: Number(w[1]), lon: Number(w[2]) });
    } else if (w?.id) {
      const id = String(w.id).toUpperCase();
      if (!m.has(id)) m.set(id, { id, lat: Number(w.lat), lon: Number(w.lon) });
    }
  }
  const awList = data.airways?.airways || data.airways || [];
  for (const aw of awList) {
    for (const p of aw.p || aw.points || []) {
      const id = String(Array.isArray(p) ? p[0] : (p.id || '')).toUpperCase();
      const lat = Number(Array.isArray(p) ? p[1] : p.lat);
      const lon = Number(Array.isArray(p) ? p[2] : p.lon);
      if (id && Number.isFinite(lat) && Number.isFinite(lon) && !m.has(id)) {
        m.set(id, { id, lat, lon });
      }
    }
  }
  _wpLookupCache = m;
  return m;
}

function drawOfficialRoutesOnMap(depAp, arrAp, items) {
  officialRouteLayer.clearLayers();
  if (!state.showOfficialRoutes || !depAp || !arrAp || !items?.length) return;
  const wpLookup = getWpCoordLookup();

  items.forEach((item, idx) => {
    const isSel = idx === state.selectedOfficialIdx;
    const tokens = String(item.r || '').trim().toUpperCase().split(/\s+/).filter(Boolean);
    const pts = [{ id: depAp.icao, lat: depAp.lat, lon: depAp.lon }];
    for (const tok of tokens) {
      // Skip airway designators (e.g. G330, A593, H132, W286, DCT)
      if (/^(?:[ABGHJLMNQRTVWXYZ]\d{1,4}[A-Z]?|DCT)$/i.test(tok)) continue;
      const wp = wpLookup.get(tok);
      if (wp && Number.isFinite(wp.lat) && Number.isFinite(wp.lon)) {
        pts.push(wp);
      }
    }
    pts.push({ id: arrAp.icao, lat: arrAp.lat, lon: arrAp.lon });
    if (pts.length < 2) return;

    const line = L.polyline(
      pts.map((p) => [p.lat, p.lon]),
      {
        color: isSel ? '#10b981' : '#34d399',
        weight: isSel ? 4.0 : 2.2,
        opacity: isSel ? 0.92 : 0.45,
        dashArray: isSel ? '9 6' : '4 6',
        renderer: canvasRenderer,
      }
    );
    line.bindTooltip(`局方班机航路 ${item.n} (${item.d ? item.d + ' km' : ''})<br/>${item.r}`, { sticky: true });
    line.on('click', () => {
      state.selectedOfficialIdx = idx;
      drawOfficialRoutesOnMap(depAp, arrAp, items);
      renderOfficialRoutes(depAp.icao, arrAp.icao);
    });
    line.addTo(officialRouteLayer);

    if (isSel) {
      for (const p of pts.slice(1, -1)) {
        L.circleMarker([p.lat, p.lon], {
          radius: 3.5,
          color: '#059669',
          fillColor: '#d1fae5',
          fillOpacity: 1,
          weight: 1.5,
        })
          .bindTooltip(`局方点 ${p.id}`, { direction: 'top', offset: [0, -4] })
          .addTo(officialRouteLayer);
      }
    }
  });
}

function renderOfficialRoutes(depIcao, arrIcao) {
  const wrap = document.getElementById('officialRoutesWrap');
  const listEl = document.getElementById('officialRoutesList');
  const badge = document.getElementById('officialRouteBadge');
  if (!wrap || !listEl) return;
  const key = `${String(depIcao || '').toUpperCase()}-${String(arrIcao || '').toUpperCase()}`;
  const items = data.officialAirlines?.byPair?.[key] || [];
  if (!items.length) {
    wrap.classList.add('hidden');
    listEl.innerHTML = '';
    officialRouteLayer.clearLayers();
    if (badge) badge.textContent = '0 条';
    return;
  }
  if (state.selectedOfficialIdx >= items.length) state.selectedOfficialIdx = 0;
  wrap.classList.toggle('hidden', state.routeSourceMode !== 'official');
  if (badge) badge.textContent = `${items.length} 条`;
  listEl.innerHTML = '';
  items.forEach((item, idx) => {
    const isSel = idx === state.selectedOfficialIdx;
    const fullStr = `${depIcao.toUpperCase()} ${item.r} ${arrIcao.toUpperCase()}`;
    const card = document.createElement('div');
    card.style.cssText = `padding:5px 8px;border-radius:6px;border:1px solid ${isSel ? '#10b981' : 'rgba(52,211,153,0.28)'};background:${isSel ? 'rgba(16,185,129,0.16)' : 'rgba(15,23,42,0.65)'};color:var(--text-primary);cursor:pointer;font-size:11px;line-height:1.35;`;
    card.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
        <strong style="font-family:var(--font-mono);color:#34d399;">${item.n}${item.t ? ` [${item.t}]` : ''}</strong>
        <div style="display:flex;align-items:center;gap:5px;">
          <span style="font-family:var(--font-mono);color:var(--text-muted);font-size:10px;">${item.d ? item.d + 'km' : ''}${item.m ? ' · MSA ' + item.m + 'm' : ''}</span>
          <button type="button" class="btn-use-official" style="padding:1px 6px;border-radius:4px;border:1px solid #10b981;background:#059669;color:#fff;font-size:10px;cursor:pointer;">选用算油</button>
        </div>
      </div>
      <div style="font-family:var(--font-mono);font-size:10px;color:#cbd5e1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${fullStr}">${item.r}</div>
    `;
    card.addEventListener('click', () => {
      state.selectedOfficialIdx = idx;
      if (!state.showOfficialRoutes) {
        state.showOfficialRoutes = true;
        document.getElementById('btnShowOfficialRoutes')?.classList.add('active');
      }
      renderOfficialRoutes(depIcao, arrIcao);
      showStatus(`已在图上高亮局方班机航路 ${item.n}（绿虚线）`);
    });
    card.querySelector('.btn-use-official')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      state.selectedOfficialIdx = idx;
      state.routeSourceMode = 'official';
      syncRouteSourceButtons();
      inpRouteString.value = fullStr;
      applyRouteStringInput();
      showStatus(`已选用局方班机航路 ${item.n} 计算油耗与签派`);
    });
    listEl.appendChild(card);
  });

  if (state.depAp && state.arrAp) {
    drawOfficialRoutesOnMap(state.depAp, state.arrAp, items);
  }
}

const btnModeOfficial = document.getElementById('btnModeOfficial');
const btnModeAuto = document.getElementById('btnModeAuto');
const btnModeCustom = document.getElementById('btnModeCustom');
const autoRoutesSection = document.getElementById('autoRoutesSection');
const customPickGuide = document.getElementById('customPickGuide');
const officialRoutesWrapEl = document.getElementById('officialRoutesWrap');

function syncRouteSourceButtons() {
  const mode = state.routeSourceMode; // 'official' | 'auto' | 'custom'
  const setStyle = (btn, active, bg, border) => {
    if (!btn) return;
    btn.className = active ? 'btn btn-primary btn-xs' : 'btn btn-secondary btn-xs';
    btn.style.background = active ? bg : '';
    btn.style.borderColor = active ? border : '';
    btn.style.padding = '6px 4px';
    btn.style.whiteSpace = 'nowrap';
  };
  setStyle(btnModeOfficial, mode === 'official', '#059669', '#10b981');
  setStyle(btnModeAuto, mode === 'auto', '#d97706', '#f59e0b');
  setStyle(btnModeCustom, mode === 'custom', '#0284c7', '#38bdf8');

  if (autoRoutesSection) autoRoutesSection.classList.toggle('hidden', mode !== 'auto');
  if (customPickGuide) customPickGuide.classList.toggle('hidden', mode !== 'custom');
  if (officialRoutesWrapEl) {
    const dep = state.depAp?.icao;
    const arr = state.arrAp?.icao;
    const hasOff = dep && arr && (data.officialAirlines?.byPair?.[`${dep}-${arr}`] || []).length > 0;
    officialRoutesWrapEl.classList.toggle('hidden', mode !== 'official' || !hasOff);
  }
}

if (btnModeOfficial) {
  btnModeOfficial.addEventListener('click', () => {
    state.routeSourceMode = 'official';
    if (state.customRouteMode) setCustomRouteMode(false);
    syncRouteSourceButtons();
    const dep = state.depAp?.icao;
    const arr = state.arrAp?.icao;
    const items = dep && arr ? (data.officialAirlines?.byPair?.[`${dep}-${arr}`] || []) : [];
    if (items.length) {
      const idx = Math.min(state.selectedOfficialIdx || 0, items.length - 1);
      inpRouteString.value = `${dep} ${items[idx].r} ${arr}`;
      applyRouteStringInput();
      showStatus(`已切换为局方班机航路：${items[idx].n}（选中下方任意一条即可查看各点航向与距离）`);
    } else {
      showStatus('当前起降机场暂无局方公布班机航路，可切到「🧭 自动规划」或「✎ 图上自选」', true);
    }
  });
}

if (btnModeAuto) {
  btnModeAuto.addEventListener('click', () => {
    state.routeSourceMode = 'auto';
    if (state.customRouteMode) setCustomRouteMode(false);
    syncRouteSourceButtons();
    if (state.depAp && state.arrAp) {
      recomputePlansWithSelectedAlt(false);
      showStatus('已切换为自动规划模式（按高空风、距离、CI 与限制区自动生成多条方案，点击任意方案查看各点航向/距离）');
    }
  });
}

if (btnModeCustom) {
  btnModeCustom.addEventListener('click', () => {
    state.routeSourceMode = 'custom';
    syncRouteSourceButtons();
    setCustomRouteMode(true);
    showStatus('已开启图上选点自选航路模式：请在右侧地图依次点击航路点或航段');
  });
}
syncRouteSourceButtons();

// Toolbar toggles for Official vs Custom/Planned routes
const btnShowOfficialRoutes = document.getElementById('btnShowOfficialRoutes');
const btnShowCustomRoutes = document.getElementById('btnShowCustomRoutes');
if (btnShowOfficialRoutes) {
  btnShowOfficialRoutes.addEventListener('click', () => {
    state.showOfficialRoutes = !state.showOfficialRoutes;
    btnShowOfficialRoutes.classList.toggle('active', state.showOfficialRoutes);
    if (state.showOfficialRoutes) {
      if (!map.hasLayer(officialRouteLayer)) officialRouteLayer.addTo(map);
      if (state.depAp && state.arrAp) renderOfficialRoutes(state.depAp.icao, state.arrAp.icao);
    } else {
      map.removeLayer(officialRouteLayer);
    }
  });
}
if (btnShowCustomRoutes) {
  btnShowCustomRoutes.addEventListener('click', () => {
    state.showCustomRoutes = !state.showCustomRoutes;
    btnShowCustomRoutes.classList.toggle('active', state.showCustomRoutes);
    if (state.showCustomRoutes) {
      if (!map.hasLayer(routesLayer)) routesLayer.addTo(map);
      if (!map.hasLayer(customDraftLayer)) customDraftLayer.addTo(map);
    } else {
      map.removeLayer(routesLayer);
      map.removeLayer(customDraftLayer);
    }
  });
}

// Boot: load all required datasets
async function boot() {
  try {
    const [apRes, awRes, wpRes, asRes, secRes, fcomRes, faRes] = await Promise.all([
      fetch('./data/china_airports.json').then((r) => r.json()),
      fetch('./data/china_airways.json').then((r) => r.json()),
      fetch('./data/china_waypoints.json').then((r) => r.json()),
      fetch('./data/china_airspace.json').then((r) => r.json()),
      fetch('./data/china_sectors.json').then((r) => r.json()),
      fetch('./data/c919_fcom_perf.json').then((r) => r.json()),
      fetch('./data/china_flight_airlines.json').then((r) => r.ok ? r.json() : null).catch(() => null),
    ]);
    data.airports = apRes.airports || [];
    data.airways = awRes;
    data.waypoints = wpRes.waypoints || [];
    data.airspace = asRes.zones || [];
    data.sectors = secRes.sectors || [];
    data.c919Fcom = fcomRes;
    data.officialAirlines = faRes;

    airportOptions.innerHTML = data.airports
      .map((a) => `<option value="${a.icao}">${a.icao} ${a.name}</option>`)
      .join('');

    renderAirspace();
    renderSectors();
    runPlanning(); // Auto-run default ZSPD -> ZBAA C919 flight plan on load!
  } catch (err) {
    console.error('Planner boot failed:', err);
    showStatus(`数据加载失败: ${err.message}`, true);
  }
}

initLiveTracker(map, 'btnLiveTrack');
boot();
