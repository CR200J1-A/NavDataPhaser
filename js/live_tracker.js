/**
 * Live Ownship GPS + External ADS-B / GPS Bridge Moving Map Module
 * Works on both Web (GitHub Pages) and Android APK (Capacitor WebView).
 *
 * Supported sources:
 *  1) Native GPS (`navigator.geolocation.watchPosition`) — WGS-84
 *  2) External HTTP JSON polling:
 *     - dump1090 / readsb `aircraft.json` (renders all nearby traffic + trails)
 *     - Single ownship JSON `{ lat, lon, hdg/heading/track, gs/speed, alt/alt_baro }`
 *       (for phone-to-tablet GPS sharing, e.g. Huawei MatePad 2023 Wi-Fi edition)
 *  3) Built-in Demo Simulation (test ownship + ADS-B traffic indoors)
 */

const LS_KEY = 'ndp_live_tracker_cfg_v1';
const LS_TRACK_KEY = 'ndp_live_recorded_track_v1';
const MAX_RECORD_POINTS = 20000;

// Standard WGS-84 <-> GCJ-02 transform (for mainland China Bing / Google Terrain alignment)
const PI = Math.PI;
const A = 6378245.0;
const EE = 0.00669342162296594323;

function outOfChina(lat, lon) {
  return lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271;
}

function transformLat(x, y) {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * PI) + 320.0 * Math.sin((y * PI) / 30.0)) * 2.0) / 3.0;
  return ret;
}

function transformLon(x, y) {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) / 3.0;
  return ret;
}

function wgsToGcj(lat, lon) {
  if (outOfChina(lat, lon)) return [lat, lon];
  let dLat = transformLat(lon - 105.0, lat - 35.0);
  let dLon = transformLon(lon - 105.0, lat - 35.0);
  const radLat = (lat / 180.0) * PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((A * (1 - EE)) / (magic * sqrtMagic)) * PI);
  dLon = (dLon * 180.0) / ((A / sqrtMagic) * Math.cos(radLat) * PI);
  return [lat + dLat, lon + dLon];
}

function calcBearing(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * PI) / 180;
  const φ1 = toRad(lat1);
  const φ2 = toRad(lat2);
  const Δλ = toRad(lon2 - lon1);
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return ((Math.atan2(y, x) * 180) / PI + 360) % 360;
}

function planeSvg(color, stroke, size = 28) {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" style="filter:drop-shadow(0 1px 2px rgba(0,0,0,0.6));display:block;">
    <path d="M12 2L14.2 8.8L21 12.2V14L14.2 12.4L13.6 18.2L16.5 20.3V21.8L12 20.4L7.5 21.8V20.3L10.4 18.2L9.8 12.4L3 14V12.2L9.8 8.8L12 2Z"
          fill="${color}" stroke="${stroke}" stroke-width="1.1" stroke-linejoin="round"/>
  </svg>`;
}

function injectStyles() {
  if (document.getElementById('ndpLiveStyles')) return;
  const st = document.createElement('style');
  st.id = 'ndpLiveStyles';
  st.textContent = `
    #ndpLivePanel {
      position: fixed; top: 56px; right: 12px; z-index: 2500;
      width: 288px; max-width: calc(100vw - 24px);
      background: rgba(15, 23, 42, 0.94); backdrop-filter: blur(12px);
      border: 1px solid rgba(96, 165, 250, 0.38); border-radius: 10px;
      padding: 12px; color: #e2e8f0; font: 12px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      box-shadow: 0 12px 32px rgba(0,0,0,0.5);
    }
    #ndpLivePanel.hidden, #ndpLiveHud.hidden { display: none !important; }
    .ndp-lt-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
    .ndp-lt-title { font-weight: 700; font-size: 13px; color: #93c5fd; }
    .ndp-lt-close { background: transparent; border: none; color: #94a3b8; font-size: 18px; cursor: pointer; padding: 0 4px; }
    .ndp-lt-row { display: flex; gap: 6px; margin-bottom: 8px; align-items: center; }
    .ndp-lt-btn {
      flex: 1; padding: 6px 8px; border-radius: 6px; font-size: 11.5px; font-weight: 600;
      border: 1px solid rgba(148,163,184,0.3); background: rgba(30,41,59,0.9); color: #e2e8f0; cursor: pointer;
    }
    .ndp-lt-btn.active { background: #2563eb; border-color: #60a5fa; color: #fff; }
    .ndp-lt-btn.danger { background: rgba(185,28,28,0.85); border-color: #f87171; color: #fff; }
    .ndp-lt-btn.warn { background: rgba(180,83,9,0.85); border-color: #fbbf24; color: #fff; }
    .ndp-lt-input {
      width: 100%; box-sizing: border-box; padding: 6px 8px; border-radius: 6px;
      border: 1px solid rgba(148,163,184,0.32); background: rgba(15,23,42,0.85); color: #f8fafc;
      font-size: 11.5px; margin-bottom: 6px;
    }
    .ndp-lt-label { font-size: 10.5px; color: #94a3b8; margin-bottom: 3px; display: block; }
    .ndp-lt-chk { display: flex; align-items: center; gap: 6px; font-size: 11px; color: #cbd5e1; cursor: pointer; margin: 4px 0; }
    .ndp-lt-status {
      font-size: 11px; padding: 6px 8px; border-radius: 6px; margin-top: 6px;
      background: rgba(30,41,59,0.8); color: #cbd5e1; border: 1px solid rgba(148,163,184,0.2);
      word-break: break-word;
    }
    .ndp-lt-status.ok { color: #86efac; border-color: rgba(52,211,153,0.35); background: rgba(6,78,59,0.35); }
    .ndp-lt-status.err { color: #fca5a5; border-color: rgba(248,113,113,0.4); background: rgba(127,29,29,0.35); }
    #ndpLiveHud {
      position: fixed; right: 12px; bottom: 64px; z-index: 2200;
      display: flex; flex-wrap: wrap; align-items: center; gap: 10px;
      padding: 6px 11px; border-radius: 8px;
      background: rgba(15, 23, 42, 0.9); backdrop-filter: blur(8px);
      border: 1px solid rgba(96,165,250,0.4); color: #f1f5f9;
      font: 11.5px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace;
      box-shadow: 0 6px 20px rgba(0,0,0,0.4);
    }
    #ndpLiveHud b { color: #60a5fa; }
    .ndp-ac-label {
      background: rgba(15,23,42,0.88); color: #fde68a; border: 1px solid rgba(251,191,36,0.45);
      border-radius: 4px; padding: 1px 4px; font: 10px/1.25 ui-monospace, monospace; white-space: nowrap;
      box-shadow: 0 2px 6px rgba(0,0,0,0.4);
    }
    .ndp-own-label {
      background: rgba(30,58,138,0.92); color: #dbeafe; border: 1px solid rgba(96,165,250,0.7);
      border-radius: 4px; padding: 1px 5px; font: 10px/1.25 ui-monospace, monospace; white-space: nowrap;
    }
  `;
  document.head.appendChild(st);
}

export function initLiveTracker(map, triggerBtnId = 'btnLiveTrack') {
  if (!map) return;
  const triggerBtn = document.getElementById(triggerBtnId);
  if (!triggerBtn) return;

  injectStyles();

  let cfg = { url: '', intervalMs: 2000, follow: true, gcjShift: false };
  try {
    const saved = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
    cfg = { ...cfg, ...saved };
  } catch {}
  const saveCfg = () => {
    try { localStorage.setItem(LS_KEY, JSON.stringify(cfg)); } catch {}
  };

  // Build Panel & HUD DOM
  const panel = document.createElement('div');
  panel.id = 'ndpLivePanel';
  panel.className = 'hidden';
  panel.innerHTML = `
    <div class="ndp-lt-head">
      <span class="ndp-lt-title">📡 实时定位 / ADS-B</span>
      <button type="button" class="ndp-lt-close" id="ndpLtClose" title="关闭">×</button>
    </div>
    <div class="ndp-lt-row">
      <button type="button" class="ndp-lt-btn" id="ndpLtGps">📍 本机 GPS</button>
      <button type="button" class="ndp-lt-btn" id="ndpLtDemo">🧪 模拟演示</button>
    </div>
    <label class="ndp-lt-label" for="ndpLtUrl">ADS-B (dump1090 aircraft.json) 或手机 GPS 桥接 URL：</label>
    <input type="text" class="ndp-lt-input" id="ndpLtUrl" placeholder="http://192.168.1.100:8080/data/aircraft.json" />
    <div class="ndp-lt-row">
      <select id="ndpLtInterval" class="ndp-lt-input" style="margin:0;width:82px;flex:none;">
        <option value="1000">1 秒</option>
        <option value="2000">2 秒</option>
        <option value="5000">5 秒</option>
      </select>
      <button type="button" class="ndp-lt-btn" id="ndpLtFeed">📡 连接数据源</button>
      <button type="button" class="ndp-lt-btn danger" id="ndpLtStop" style="flex:none;padding:6px 10px;">停止</button>
    </div>
    <label class="ndp-lt-chk"><input type="checkbox" id="ndpLtFollow" /> 自动跟随本机位置（Moving Map）</label>
    <label class="ndp-lt-chk"><input type="checkbox" id="ndpLtGcj" /> WGS-84 → GCJ-02 偏移纠偏（国内 Bing/Google 地形图）</label>
    <div class="ndp-lt-row" style="margin-top:6px;">
      <button type="button" class="ndp-lt-btn" id="ndpLtRec">⏺ 开始记录轨迹</button>
      <button type="button" class="ndp-lt-btn" id="ndpLtClear" style="flex:none;padding:6px 10px;">清除</button>
    </div>
    <div class="ndp-lt-row" style="margin-bottom:0;">
      <button type="button" class="ndp-lt-btn" id="ndpLtExpGpx" title="导出 GPX 轨迹文件">导出 GPX</button>
      <button type="button" class="ndp-lt-btn" id="ndpLtExpKml" title="导出 KML 轨迹文件（Google Earth / 航路拟合）">导出 KML</button>
      <button type="button" class="ndp-lt-btn" id="ndpLtExpGeo" title="导出 GeoJSON 轨迹文件">GeoJSON</button>
    </div>
    <div id="ndpLtRecInfo" style="font-size:10.5px;color:#94a3b8;margin-top:5px;">已保存轨迹：0 点</div>
    <div id="ndpLtStatus" class="ndp-lt-status">未启动。手机可直接点「本机 GPS」；华为平板无内置 GPS，可用手机桥接 URL 或 ADS-B 数据源。</div>
  `;
  document.body.appendChild(panel);

  const hud = document.createElement('div');
  hud.id = 'ndpLiveHud';
  hud.className = 'hidden';
  document.body.appendChild(hud);

  const elClose = panel.querySelector('#ndpLtClose');
  const elGps = panel.querySelector('#ndpLtGps');
  const elDemo = panel.querySelector('#ndpLtDemo');
  const elUrl = panel.querySelector('#ndpLtUrl');
  const elInterval = panel.querySelector('#ndpLtInterval');
  const elFeed = panel.querySelector('#ndpLtFeed');
  const elStop = panel.querySelector('#ndpLtStop');
  const elFollow = panel.querySelector('#ndpLtFollow');
  const elGcj = panel.querySelector('#ndpLtGcj');
  const elRec = panel.querySelector('#ndpLtRec');
  const elExpGpx = panel.querySelector('#ndpLtExpGpx');
  const elExpKml = panel.querySelector('#ndpLtExpKml');
  const elExpGeo = panel.querySelector('#ndpLtExpGeo');
  const elRecInfo = panel.querySelector('#ndpLtRecInfo');
  const elClear = panel.querySelector('#ndpLtClear');
  const elStatus = panel.querySelector('#ndpLtStatus');

  elUrl.value = cfg.url;
  elInterval.value = String(cfg.intervalMs);
  elFollow.checked = Boolean(cfg.follow);
  elGcj.checked = Boolean(cfg.gcjShift);

  // Leaflet layers
  const liveLayer = L.layerGroup().addTo(map);
  const trailLayer = L.layerGroup().addTo(liveLayer);
  const trafficLayer = L.layerGroup().addTo(liveLayer);

  let ownMarker = null;
  let ownAccCircle = null;
  let ownTrailLine = null;
  let ownTrail = []; // raw WGS-84 [lat, lon]
  let recordedTrack = []; // [{ t, lat, lon, altM, gsKt, hdg, accM }]
  let isRecording = false;
  let lastSavedTs = 0;
  let wakeLock = null;
  let lastOwnPos = null;
  let trafficMap = new Map(); // hex -> { marker, trail, pts }

  // Restore saved track on load
  try {
    const savedTrack = JSON.parse(localStorage.getItem(LS_TRACK_KEY) || '[]');
    if (Array.isArray(savedTrack) && savedTrack.length) {
      recordedTrack = savedTrack.slice(-MAX_RECORD_POINTS);
      ownTrail = recordedTrack.map((p) => [p.lat, p.lon]);
    }
  } catch {}

  const persistTrack = (force = false) => {
    const now = Date.now();
    if (!force && now - lastSavedTs < 2500) return;
    lastSavedTs = now;
    try {
      localStorage.setItem(LS_TRACK_KEY, JSON.stringify(recordedTrack));
    } catch {
      // storage full fallback: trim oldest 20%
      if (recordedTrack.length > 500) {
        recordedTrack = recordedTrack.slice(Math.floor(recordedTrack.length * 0.2));
        try { localStorage.setItem(LS_TRACK_KEY, JSON.stringify(recordedTrack)); } catch {}
      }
    }
  };

  const updateRecInfo = () => {
    if (!recordedTrack.length) {
      elRecInfo.textContent = '已保存轨迹：0 点';
      return;
    }
    const t0 = recordedTrack[0].t;
    const t1 = recordedTrack[recordedTrack.length - 1].t;
    const mins = Math.max(0, Math.round((t1 - t0) / 60000));
    elRecInfo.textContent = `${isRecording ? '🔴 正在记录' : '已保存轨迹'}：${recordedTrack.length} 点 · 时长 ${mins} 分钟`;
  };

  const acquireWakeLock = async () => {
    try {
      if ('wakeLock' in navigator && !wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      }
    } catch {}
  };
  const releaseWakeLock = () => {
    try { if (wakeLock) { wakeLock.release(); wakeLock = null; } } catch {}
  };

  const triggerDownload = (filename, mime, content) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1000);
  };

  const exportTrack = (fmt) => {
    if (!recordedTrack.length) {
      setStatus('当前没有已记录的轨迹点，请先点「⏺ 开始记录轨迹」。', 'err');
      return;
    }
    persistTrack(true);
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
    if (fmt === 'gpx') {
      const trkpts = recordedTrack.map((p) => {
        const ele = Number.isFinite(p.altM) ? `<ele>${p.altM.toFixed(1)}</ele>` : '';
        return `      <trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}">${ele}<time>${new Date(p.t).toISOString()}</time></trkpt>`;
      }).join('\n');
      const gpx = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="NavDataPhaser">\n  <trk>\n    <name>NavDataPhaser Track ${stamp}</name>\n    <trkseg>\n${trkpts}\n    </trkseg>\n  </trk>\n</gpx>`;
      triggerDownload(`track_${stamp}.gpx`, 'application/gpx+xml', gpx);
      setStatus(`已导出 GPX（${recordedTrack.length} 点）`, 'ok');
    } else if (fmt === 'kml') {
      const coords = recordedTrack.map((p) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)},${Number.isFinite(p.altM) ? p.altM.toFixed(1) : 0}`).join(' ');
      const kml = `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n  <Document>\n    <name>NavDataPhaser Track ${stamp}</name>\n    <Placemark>\n      <name>Flight Track ${stamp}</name>\n      <Style><LineStyle><color>ffffbd38</color><width>3</width></LineStyle></Style>\n      <LineString><altitudeMode>absolute</altitudeMode><coordinates>${coords}</coordinates></LineString>\n    </Placemark>\n  </Document>\n</kml>`;
      triggerDownload(`track_${stamp}.kml`, 'application/vnd.google-earth.kml+xml', kml);
      setStatus(`已导出 KML（${recordedTrack.length} 点）`, 'ok');
    } else {
      const geo = {
        type: 'FeatureCollection',
        features: [{
          type: 'Feature',
          properties: { name: `NavDataPhaser Track ${stamp}`, points: recordedTrack.length },
          geometry: {
            type: 'LineString',
            coordinates: recordedTrack.map((p) => [p.lon, p.lat, Number.isFinite(p.altM) ? p.altM : 0]),
          },
        }],
      };
      triggerDownload(`track_${stamp}.geojson`, 'application/geo+json', JSON.stringify(geo));
      setStatus(`已导出 GeoJSON（${recordedTrack.length} 点）`, 'ok');
    }
  };

  let gpsWatchId = null;
  let pollTimer = null;
  let demoTimer = null;
  let mode = 'idle'; // idle | gps | feed | demo

  const mapPt = (lat, lon) => (cfg.gcjShift ? wgsToGcj(lat, lon) : [lat, lon]);

  function setStatus(msg, cls = '') {
    elStatus.textContent = msg;
    elStatus.className = `ndp-lt-status ${cls}`.trim();
  }

  function syncBtnStates() {
    triggerBtn.classList.toggle('active', mode !== 'idle');
    elGps.classList.toggle('active', mode === 'gps');
    elFeed.classList.toggle('active', mode === 'feed');
    elDemo.classList.toggle('active', mode === 'demo');
  }

  function updateHud(text) {
    if (!text) {
      hud.classList.add('hidden');
      return;
    }
    hud.innerHTML = text;
    hud.classList.remove('hidden');
  }

  function renderOwnship(rawLat, rawLon, headingDeg, gsKt, altM, accM, label = 'OWN') {
    const [lat, lon] = mapPt(rawLat, rawLon);
    let hdg = Number.isFinite(headingDeg) ? headingDeg : null;
    if (hdg == null && lastOwnPos) {
      const moved = Math.hypot((rawLat - lastOwnPos.lat) * 111320, (rawLon - lastOwnPos.lon) * 111320 * Math.cos((rawLat * PI) / 180));
      if (moved > 5) hdg = calcBearing(lastOwnPos.lat, lastOwnPos.lon, rawLat, rawLon);
    }
    if (hdg == null) hdg = 0;
    lastOwnPos = { lat: rawLat, lon: rawLon };

    const icon = L.divIcon({
      className: 'ndp-own-icon',
      html: `<div style="transform:rotate(${Math.round(hdg)}deg);width:28px;height:28px;">${planeSvg('#38bdf8', '#0c4a6e', 28)}</div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14],
    });

    if (!ownMarker) {
      ownMarker = L.marker([lat, lon], { icon, zIndexOffset: 1000 })
        .bindTooltip(label, { permanent: true, direction: 'bottom', offset: [0, 12], className: 'ndp-own-label' })
        .addTo(liveLayer);
    } else {
      ownMarker.setLatLng([lat, lon]).setIcon(icon);
    }

    if (Number.isFinite(accM) && accM > 0) {
      if (!ownAccCircle) {
        ownAccCircle = L.circle([lat, lon], {
          radius: Math.min(accM, 2000),
          color: '#38bdf8', weight: 1, fillColor: '#38bdf8', fillOpacity: 0.12,
        }).addTo(trailLayer);
      } else {
        ownAccCircle.setLatLng([lat, lon]).setRadius(Math.min(accM, 2000));
      }
    }

    ownTrail.push([rawLat, rawLon]);
    if (ownTrail.length > MAX_RECORD_POINTS) ownTrail.shift();
    const mappedTrail = ownTrail.map(([la, lo]) => mapPt(la, lo));
    if (!ownTrailLine) {
      ownTrailLine = L.polyline(mappedTrail, {
        color: '#38bdf8', weight: 2.5, opacity: 0.85, dashArray: '5 4',
      }).addTo(trailLayer);
    } else {
      ownTrailLine.setLatLngs(mappedTrail);
    }

    if (isRecording && label !== 'DEMO') {
      const prevRec = recordedTrack[recordedTrack.length - 1];
      const movedM = prevRec
        ? Math.hypot((rawLat - prevRec.lat) * 111320, (rawLon - prevRec.lon) * 111320 * Math.cos((rawLat * PI) / 180))
        : Infinity;
      const dtMs = prevRec ? Date.now() - prevRec.t : Infinity;
      if (movedM >= 20 || dtMs >= 3000) {
        recordedTrack.push({
          t: Date.now(),
          lat: Number(rawLat.toFixed(6)),
          lon: Number(rawLon.toFixed(6)),
          altM: Number.isFinite(altM) ? Number(altM.toFixed(1)) : null,
          gsKt: Number.isFinite(gsKt) ? Number(gsKt.toFixed(1)) : null,
          hdg: Number.isFinite(hdg) ? Math.round(hdg) : null,
          accM: Number.isFinite(accM) ? Math.round(accM) : null,
        });
        if (recordedTrack.length > MAX_RECORD_POINTS) recordedTrack.shift();
        persistTrack(false);
        updateRecInfo();
      }
    }

    if (cfg.follow) {
      map.panTo([lat, lon], { animate: true, duration: 0.4 });
    }

    const parts = [
      `<span><b>${label}</b> ${rawLat.toFixed(4)}, ${rawLon.toFixed(4)}</span>`,
      `<span>HDG <b>${String(Math.round(hdg)).padStart(3, '0')}°</b></span>`,
    ];
    if (Number.isFinite(gsKt)) parts.push(`<span>GS <b>${Math.round(gsKt)}kt</b></span>`);
    if (Number.isFinite(altM)) parts.push(`<span>ALT <b>${Math.round(altM)}m</b>/${Math.round(altM * 3.28084)}ft</span>`);
    if (Number.isFinite(accM)) parts.push(`<span>±${Math.round(accM)}m</span>`);
    updateHud(parts.join(''));
  }

  function renderTraffic(list) {
    const alive = new Set();
    for (const ac of list) {
      if (!Number.isFinite(ac.lat) || !Number.isFinite(ac.lon)) continue;
      const id = String(ac.hex || ac.flight || `${ac.lat},${ac.lon}`).trim();
      alive.add(id);
      const [lat, lon] = mapPt(ac.lat, ac.lon);
      const hdg = Number.isFinite(ac.track) ? ac.track : 0;
      const callsign = String(ac.flight || ac.hex || 'TFC').trim();
      const altFt = Number.isFinite(ac.altFt) ? Math.round(ac.altFt) : null;
      const gsKt = Number.isFinite(ac.gsKt) ? Math.round(ac.gsKt) : null;
      const lbl = `${callsign}${altFt != null ? ` ${altFt >= 10000 ? 'FL' + Math.round(altFt / 100) : altFt + 'ft'}` : ''}${gsKt != null ? ` ${gsKt}kt` : ''}`;

      const icon = L.divIcon({
        className: 'ndp-ac-icon',
        html: `<div style="transform:rotate(${Math.round(hdg)}deg);width:22px;height:22px;">${planeSvg('#fbbf24', '#78350f', 22)}</div>`,
        iconSize: [22, 22],
        iconAnchor: [11, 11],
      });

      let rec = trafficMap.get(id);
      if (!rec) {
        const marker = L.marker([lat, lon], { icon, zIndexOffset: 800 })
          .bindTooltip(lbl, { permanent: true, direction: 'right', offset: [10, 0], className: 'ndp-ac-label' })
          .addTo(trafficLayer);
        const trail = L.polyline([[lat, lon]], { color: '#fbbf24', weight: 1.8, opacity: 0.65 }).addTo(trafficLayer);
        rec = { marker, trail, pts: [[ac.lat, ac.lon]] };
        trafficMap.set(id, rec);
      } else {
        rec.marker.setLatLng([lat, lon]).setIcon(icon).setTooltipContent(lbl);
        const prev = rec.pts[rec.pts.length - 1];
        if (!prev || Math.abs(prev[0] - ac.lat) > 0.0001 || Math.abs(prev[1] - ac.lon) > 0.0001) {
          rec.pts.push([ac.lat, ac.lon]);
          if (rec.pts.length > 60) rec.pts.shift();
        }
        rec.trail.setLatLngs(rec.pts.map(([la, lo]) => mapPt(la, lo)));
      }
    }

    for (const [id, rec] of trafficMap.entries()) {
      if (!alive.has(id)) {
        trafficLayer.removeLayer(rec.marker);
        trafficLayer.removeLayer(rec.trail);
        trafficMap.delete(id);
      }
    }
  }

  function stopAll() {
    if (gpsWatchId != null && navigator.geolocation) {
      navigator.geolocation.clearWatch(gpsWatchId);
      gpsWatchId = null;
    }
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (demoTimer) { clearInterval(demoTimer); demoTimer = null; }
    mode = 'idle';
    syncBtnStates();
    setStatus('已停止实时定位。');
  }

  function clearTrails() {
    if (recordedTrack.length > 0 && !confirm(`确定要清除已保存的 ${recordedTrack.length} 个轨迹点吗？`)) return;
    ownTrail = [];
    recordedTrack = [];
    try { localStorage.removeItem(LS_TRACK_KEY); } catch {}
    lastOwnPos = null;
    if (ownTrailLine) { trailLayer.removeLayer(ownTrailLine); ownTrailLine = null; }
    if (ownAccCircle) { trailLayer.removeLayer(ownAccCircle); ownAccCircle = null; }
    if (ownMarker) { liveLayer.removeLayer(ownMarker); ownMarker = null; }
    trafficLayer.clearLayers();
    trafficMap.clear();
    updateRecInfo();
    updateHud('');
  }

  function startGps() {
    stopAll();
    if (!navigator.geolocation) {
      setStatus('当前环境不支持 Geolocation 定位。', 'err');
      return;
    }
    mode = 'gps';
    syncBtnStates();
    setStatus('正在请求 GPS 定位权限并搜星…');
    gpsWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        const c = pos.coords;
        const gsKt = Number.isFinite(c.speed) && c.speed >= 0 ? c.speed * 1.94384 : null;
        renderOwnship(c.latitude, c.longitude, c.heading, gsKt, c.altitude, c.accuracy, 'GPS');
        setStatus(`GPS 已锁定（精度 ±${Math.round(c.accuracy || 0)}m）`, 'ok');
      },
      (err) => {
        const hint = err.code === 1
          ? '定位权限被拒绝，请在系统/浏览器设置中允许定位。'
          : 'GPS 信号超时/不可用（华为 MatePad 2023 Wi-Fi 版无内置 GPS 芯片，可改用手机桥接 URL 或 ADS-B 数据源）。';
        setStatus(hint, 'err');
      },
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 12000 }
    );
  }

  async function pollFeedOnce(url) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      // Case 1: dump1090 / readsb aircraft.json
      if (Array.isArray(data?.aircraft)) {
        const mapped = data.aircraft
          .filter((a) => Number.isFinite(Number(a.lat)) && Number.isFinite(Number(a.lon)))
          .map((a) => ({
            hex: a.hex || a.icao,
            flight: a.flight || a.callsign || a.r || a.hex,
            lat: Number(a.lat),
            lon: Number(a.lon),
            track: Number.isFinite(Number(a.track)) ? Number(a.track) : Number(a.heading),
            gsKt: Number.isFinite(Number(a.gs)) ? Number(a.gs) : Number(a.speed),
            altFt: Number.isFinite(Number(a.alt_baro)) ? Number(a.alt_baro) : (Number.isFinite(Number(a.alt_geom)) ? Number(a.alt_geom) : Number(a.altitude)),
          }));
        renderTraffic(mapped);
        setStatus(`ADS-B 已连接：当前收到 ${mapped.length} 架航空器`, 'ok');
        updateHud(`<span><b>ADS-B</b> 在线 <b>${mapped.length}</b> 架</span><span>${new Date().toLocaleTimeString()}</span>`);
        return;
      }

      // Case 2: single ownship GPS bridge JSON
      const lat = Number(data?.lat ?? data?.latitude);
      const lon = Number(data?.lon ?? data?.lng ?? data?.longitude);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        const hdg = Number(data?.hdg ?? data?.heading ?? data?.track ?? data?.course);
        const gsKt = Number(data?.gs ?? data?.speedKt ?? (Number.isFinite(Number(data?.speed)) ? Number(data.speed) * 1.94384 : NaN));
        const altM = Number(data?.altM ?? data?.alt ?? data?.altitude);
        const accM = Number(data?.acc ?? data?.accuracy);
        renderOwnship(
          lat, lon,
          Number.isFinite(hdg) ? hdg : null,
          Number.isFinite(gsKt) ? gsKt : null,
          Number.isFinite(altM) ? altM : null,
          Number.isFinite(accM) ? accM : null,
          data?.label || 'GPS'
        );
        setStatus(`桥接 GPS 已连接（${new Date().toLocaleTimeString()}）`, 'ok');
        return;
      }

      throw new Error('未识别的 JSON 格式（需含 aircraft[] 或 lat/lon）');
    } catch (e) {
      setStatus(`数据源连接失败：${e.message}`, 'err');
    }
  }

  function startFeed() {
    const url = elUrl.value.trim();
    if (!url) {
      setStatus('请先输入 dump1090 aircraft.json 或 GPS 桥接地址。', 'err');
      return;
    }
    stopAll();
    cfg.url = url;
    cfg.intervalMs = Number(elInterval.value) || 2000;
    saveCfg();
    mode = 'feed';
    syncBtnStates();
    setStatus('正在连接外部数据源…');
    pollFeedOnce(url);
    pollTimer = setInterval(() => pollFeedOnce(url), cfg.intervalMs);
  }

  function startDemo() {
    stopAll();
    mode = 'demo';
    syncBtnStates();
    const c = map.getCenter();
    let tick = 0;
    const step = () => {
      tick++;
      const t = tick * 0.04;
      const ownLat = c.lat + Math.sin(t) * 0.08;
      const ownLon = c.lng + Math.cos(t) * 0.11;
      const ownHdg = ((Math.atan2(-Math.sin(t) * 0.11, Math.cos(t) * 0.08) * 180) / PI + 360) % 360;
      renderOwnship(ownLat, ownLon, ownHdg, 245, 3200 + Math.round(Math.sin(t) * 200), 12, 'DEMO');
      renderTraffic([
        { hex: '780A11', flight: 'CES5101', lat: c.lat + 0.12 + Math.sin(t * 0.7) * 0.06, lon: c.lng - 0.15 + t * 0.015, track: 82, gsKt: 430, altFt: 33100 },
        { hex: '780B22', flight: 'CCA1502', lat: c.lat - 0.1 + t * 0.012, lon: c.lng + 0.16 - t * 0.008, track: 326, gsKt: 390, altFt: 29100 },
        { hex: '780C33', flight: 'CSN3109', lat: c.lat + 0.05 - t * 0.01, lon: c.lng + 0.09 + Math.cos(t) * 0.05, track: 185, gsKt: 265, altFt: 8400 },
      ]);
      setStatus('模拟演示运行中（本机 + 3 架 ADS-B 模拟目标）', 'ok');
    };
    step();
    demoTimer = setInterval(step, 1200);
  }

  // Event wiring
  triggerBtn.addEventListener('click', () => panel.classList.toggle('hidden'));
  elClose.addEventListener('click', () => panel.classList.add('hidden'));
  elGps.addEventListener('click', startGps);
  elFeed.addEventListener('click', startFeed);
  elDemo.addEventListener('click', startDemo);
  elStop.addEventListener('click', stopAll);
  elClear.addEventListener('click', clearTrails);
  elRec.addEventListener('click', () => {
    isRecording = !isRecording;
    elRec.classList.toggle('danger', isRecording);
    elRec.textContent = isRecording ? '⏹ 停止记录轨迹' : '⏺ 开始记录轨迹';
    if (isRecording) {
      acquireWakeLock();
      if (mode === 'idle') startGps();
      setStatus('已开启轨迹记录，自动本地保存（保持 App 在前台防断录）。', 'ok');
    } else {
      releaseWakeLock();
      persistTrack(true);
      setStatus(`已暂停记录，共保存 ${recordedTrack.length} 个点。`, 'ok');
    }
    updateRecInfo();
  });
  elExpGpx.addEventListener('click', () => exportTrack('gpx'));
  elExpKml.addEventListener('click', () => exportTrack('kml'));
  elExpGeo.addEventListener('click', () => exportTrack('geojson'));

  // Draw restored saved trail immediately if present
  if (ownTrail.length >= 2) {
    ownTrailLine = L.polyline(ownTrail.map(([la, lo]) => mapPt(la, lo)), {
      color: '#38bdf8', weight: 2.5, opacity: 0.85, dashArray: '5 4',
    }).addTo(trailLayer);
  }
  updateRecInfo();
  elFollow.addEventListener('change', () => {
    cfg.follow = elFollow.checked;
    saveCfg();
  });
  elGcj.addEventListener('change', () => {
    cfg.gcjShift = elGcj.checked;
    saveCfg();
    if (ownTrailLine) ownTrailLine.setLatLngs(ownTrail.map(([la, lo]) => mapPt(la, lo)));
  });
  elInterval.addEventListener('change', () => {
    cfg.intervalMs = Number(elInterval.value) || 2000;
    saveCfg();
  });
}
