/**
 * China NAIP Directed Airway Routing & C919 FCOM Flight Planning Engine
 */

const R_EARTH_NM = 3440.065;

export function distNm(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R_EARTH_NM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function trueBearing(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const f1 = toRad(lat1), f2 = toRad(lat2), dl = toRad(lon2 - lon1);
  const y = Math.sin(dl) * Math.cos(f2);
  const x = Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export function pointInPolygon(lat, lon, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const yi = ring[i][0], xi = ring[i][1];
    const yj = ring[j][0], xj = ring[j][1];
    const hit = (yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

// China Metric RVSM Cruise Levels
const RVSM_EAST = [
  { m: 8900, fl: 291 },
  { m: 9500, fl: 311 },
  { m: 10100, fl: 331 },
  { m: 10700, fl: 351 },
  { m: 11300, fl: 371 },
  { m: 11900, fl: 391 },
];
const RVSM_WEST = [
  { m: 8400, fl: 276 },
  { m: 9200, fl: 301 },
  { m: 9800, fl: 321 },
  { m: 10400, fl: 341 },
  { m: 11000, fl: 361 },
  { m: 11600, fl: 381 },
];

// Built-in Aircraft Profiles (C919 uses exact FCOM tables loaded from c919_fcom_perf.json)
export const AIRCRAFT_PROFILES = {
  C919: {
    name: 'COMAC C919 (东航 FCOM 实测表)',
    isFcom: true,
    mtowKg: 75100,
    mlwKg: 67800,
    mzfwKg: 64600,
    oewKg: 45700,
    maxFuelKg: 19560,
    defaultZfwKg: 58000,
    taxiFuelKg: 200,
    minRunwayM: 2200,
  },
  A320NEO: {
    name: 'Airbus A320neo (参考模型)',
    isFcom: false,
    mtowKg: 79000,
    mlwKg: 67400,
    mzfwKg: 64300,
    oewKg: 44300,
    maxFuelKg: 21000,
    defaultZfwKg: 58000,
    taxiFuelKg: 200,
    minRunwayM: 2100,
    baseFfKgH: 2150,
    baseTasKt: 452,
    holdFfKgH: 1850,
  },
  B738: {
    name: 'Boeing 737-800 (参考模型)',
    isFcom: false,
    mtowKg: 79015,
    mlwKg: 66360,
    mzfwKg: 62730,
    oewKg: 41413,
    maxFuelKg: 20890,
    defaultZfwKg: 56000,
    taxiFuelKg: 200,
    minRunwayM: 2200,
    baseFfKgH: 2420,
    baseTasKt: 455,
    holdFfKgH: 2050,
  },
  A333: {
    name: 'Airbus A330-300 (参考模型)',
    isFcom: false,
    mtowKg: 242000,
    mlwKg: 187000,
    mzfwKg: 175000,
    oewKg: 124500,
    maxFuelKg: 109000,
    defaultZfwKg: 158000,
    taxiFuelKg: 450,
    minRunwayM: 2800,
    baseFfKgH: 5600,
    baseTasKt: 472,
    holdFfKgH: 4600,
  },
};

// 1D / 2D Linear Interpolation Helper
function interp1D(sortedKeys, getVal, x) {
  if (!sortedKeys.length) return null;
  if (x <= sortedKeys[0]) return getVal(sortedKeys[0]);
  if (x >= sortedKeys[sortedKeys.length - 1]) return getVal(sortedKeys[sortedKeys.length - 1]);
  for (let i = 0; i < sortedKeys.length - 1; i++) {
    const k1 = sortedKeys[i], k2 = sortedKeys[i + 1];
    if (x >= k1 && x <= k2) {
      const t = (x - k1) / (k2 - k1);
      const v1 = getVal(k1), v2 = getVal(k2);
      if (typeof v1 === 'number') return v1 + (v2 - v1) * t;
      const out = {};
      for (const prop of Object.keys(v1)) {
        out[prop] = typeof v1[prop] === 'number' ? v1[prop] + (v2[prop] - v1[prop]) * t : v1[prop];
      }
      return out;
    }
  }
  return getVal(sortedKeys[0]);
}

function interp2DTable(table, fl, weightT) {
  const flKeys = Object.keys(table).map(Number).sort((a, b) => a - b);
  if (!flKeys.length) return null;
  const evalAtFl = (flKey) => {
    const sub = table[flKey];
    const wKeys = Object.keys(sub).map(Number).sort((a, b) => a - b);
    return interp1D(wKeys, (w) => sub[w], weightT);
  };
  return interp1D(flKeys, evalAtFl, fl);
}

/**
 * Evaluate aircraft performance (Climb, Cruise FF & TAS, Descent, Holding, Alternate)
 * Uses exact C919 FCOM tables when aircraft === 'C919', or parametric model for others.
 */
export function getPerfForFlight(aircraftId, c919Fcom, fl, weightKg, ci = 30, isaDev = 0) {
  const weightT = weightKg / 1000;
  const isaFactor = 1 + isaDev * 0.003; // ~0.3% fuel per +1°C ISA

  if (aircraftId === 'C919' && c919Fcom) {
    // Map CI (0..100) to Mach schedule between M.74 (CI=0), M.76 (CI=25), M.78 (CI=65+)
    let cruiseVal;
    let machLabel;
    if (ci <= 25) {
      const t = Math.max(0, ci) / 25;
      const c74 = interp2DTable(c919Fcom.cruise.M74, fl, weightT);
      const c76 = interp2DTable(c919Fcom.cruise.M76, fl, weightT);
      cruiseVal = {
        ff2Eng: c74.ff2Eng + (c76.ff2Eng - c74.ff2Eng) * t,
        tas: c74.tas + (c76.tas - c74.tas) * t,
        mach: Number((0.74 + 0.02 * t).toFixed(3)),
      };
      machLabel = `M.${Math.round(cruiseVal.mach * 100)}`;
    } else {
      const t = Math.min(1, (ci - 25) / 55);
      const c76 = interp2DTable(c919Fcom.cruise.M76, fl, weightT);
      const c78 = interp2DTable(c919Fcom.cruise.M78, fl, weightT);
      cruiseVal = {
        ff2Eng: c76.ff2Eng + (c78.ff2Eng - c76.ff2Eng) * t,
        tas: c76.tas + (c78.tas - c76.tas) * t,
        mach: Number((0.76 + 0.02 * t).toFixed(3)),
      };
      machLabel = `M.${Math.round(cruiseVal.mach * 100)}`;
    }

    const clb = interp2DTable(c919Fcom.climb, fl, weightT) || { min: 19, fuelKg: 1180, distNm: 115 };
    const des = interp2DTable(c919Fcom.descent, fl, weightT) || { min: 17.5, fuelKg: 175, distNm: 100 };

    const holdKeys = Object.keys(c919Fcom.holdingFf2EngKgH).map(Number).sort((a, b) => a - b);
    const holdFf = interp1D(holdKeys, (k) => c919Fcom.holdingFf2EngKgH[k], weightT);

    return {
      cruiseFfKgH: Math.round(cruiseVal.ff2Eng * isaFactor),
      cruiseTasKt: Math.round(cruiseVal.tas * (1 + isaDev * 0.0018)),
      mach: cruiseVal.mach,
      machLabel,
      climbMin: Math.round(clb.min),
      climbFuelKg: Math.round(clb.fuelKg * isaFactor),
      climbDistNm: Math.round(clb.distNm),
      descentMin: Math.round(des.min),
      descentFuelKg: Math.round(des.fuelKg),
      descentDistNm: Math.round(des.distNm),
      finalReserve30MinKg: Math.round(holdFf * 0.5),
    };
  }

  // Parametric fallback for A320neo / B738 / A333
  const p = AIRCRAFT_PROFILES[aircraftId] || AIRCRAFT_PROFILES.A320NEO;
  const mach = Number((0.75 + Math.min(100, Math.max(0, ci)) * 0.00045).toFixed(3));
  const flOptFactor = 1 + Math.abs(fl - 350) * 0.0018;
  const wtFactor = weightKg / (p.defaultZfwKg * 1.1);
  const ff = p.baseFfKgH * wtFactor * flOptFactor * (1 + (mach - 0.77) * 2.2) * isaFactor;
  const tas = p.baseTasKt * (mach / 0.78) * (1 + isaDev * 0.0018);

  return {
    cruiseFfKgH: Math.round(ff),
    cruiseTasKt: Math.round(tas),
    mach,
    machLabel: `M.${Math.round(mach * 100)}`,
    climbMin: Math.round((fl / 350) * 20),
    climbFuelKg: Math.round((fl / 350) * (p.baseFfKgH * 0.58) * wtFactor),
    climbDistNm: Math.round((fl / 350) * 115),
    descentMin: Math.round((fl / 350) * 18),
    descentFuelKg: Math.round((fl / 350) * (p.baseFfKgH * 0.085)),
    descentDistNm: Math.round((fl / 350) * 100),
    finalReserve30MinKg: Math.round(p.holdFfKgH * 0.5),
  };
}

export function calcAlternateFuel(aircraftId, c919Fcom, altDistNm, landingWeightKg) {
  if (aircraftId === 'C919' && c919Fcom?.alternateTable60t) {
    const tbl = c919Fcom.alternateTable60t;
    const d = Math.max(60, altDistNm);
    let base;
    if (d <= tbl[0].distNm) {
      const ratio = d / tbl[0].distNm;
      base = { fuelKg: 260 + (tbl[0].fuelKg - 260) * ratio, min: 6 + (tbl[0].min - 6) * ratio };
    } else if (d >= tbl[tbl.length - 1].distNm) {
      const last = tbl[tbl.length - 1];
      const extraNm = d - last.distNm;
      base = { fuelKg: last.fuelKg + extraNm * 6.0, min: last.min + (extraNm / 380) * 60 };
    } else {
      base = interp1D(
        tbl.map((r) => r.distNm),
        (k) => tbl.find((r) => r.distNm === k),
        d
      );
    }
    // Weight correction (~6.5 kg per 1000kg above/below 60t per FCOM PER.IFT.81)
    const wtDeltaT = (landingWeightKg - 60000) / 1000;
    return {
      fuelKg: Math.round(base.fuelKg + wtDeltaT * 6.5),
      min: Math.round(base.min),
    };
  }
  const p = AIRCRAFT_PROFILES[aircraftId] || AIRCRAFT_PROFILES.A320NEO;
  const hrs = altDistNm / 360 + 0.12;
  return {
    fuelKg: Math.round(hrs * p.baseFfKgH * 1.05),
    min: Math.round(hrs * 60),
  };
}

/**
 * Build Directed China Airway Graph from china_airways.json
 */
export function buildAirwayGraph(airwaysData, airspaceZones = [], avoidRestricted = false) {
  const nodes = new Map(); // key -> { key, id, lat, lon, edges: [] }

  const getNodeKey = (id, lat, lon) => `${id}@${Math.round(lat * 20)},${Math.round(lon * 20)}`;

  const ensureNode = (id, lat, lon) => {
    const key = getNodeKey(id, lat, lon);
    let node = nodes.get(key);
    if (!node) {
      node = { key, id, lat, lon, edges: [] };
      nodes.set(key, node);
    }
    return node;
  };

  const blockedZones = avoidRestricted
    ? airspaceZones.filter((z) => z.shape === 'polygon' && (z.kind === 'P' || z.kind === 'R'))
    : [];

  const isPointBlocked = (lat, lon) =>
    blockedZones.some((z) => pointInPolygon(lat, lon, z.points));

  for (const aw of airwaysData.airways || []) {
    const pts = aw.p || [];
    const segs = aw.g || [];
    for (let i = 0; i < pts.length - 1; i++) {
      const p1 = pts[i], p2 = pts[i + 1];
      const u = ensureNode(p1[0], p1[1], p1[2]);
      const v = ensureNode(p2[0], p2[1], p2[2]);
      if (u.key === v.key) continue;

      const sg = segs[i] || ['', null, null, '', ''];
      const dir = sg[0] || '↓↑';
      const segNm = sg[2] != null ? sg[2] : distNm(u.lat, u.lon, v.lat, v.lon);
      const meaM = sg[3] ? parseInt(String(sg[3]).replace(/\D/g, ''), 10) || 0 : 0;

      // Optional airspace avoidance penalty
      let penalty = 1.0;
      if (blockedZones.length > 0) {
        const midLat = (u.lat + v.lat) / 2;
        const midLon = (u.lon + v.lon) / 2;
        if (isPointBlocked(midLat, midLon)) penalty = 4.0;
      }

      if (dir !== '↑') {
        u.edges.push({ to: v.key, airway: aw.c, series: aw.s, distNm: segNm, meaM, dir, penalty });
      }
      if (dir !== '↓') {
        v.edges.push({ to: u.key, airway: aw.c, series: aw.s, distNm: segNm, meaM, dir, penalty });
      }
    }
  }

  return nodes;
}

/**
 * Extract real SID exit fixes and STAR entry fixes from parsed airport detail JSON.
 */
function procedureMatchesRunway(procRwy, selectedRwy) {
  if (!selectedRwy || selectedRwy === 'AUTO') return true;
  if (!procRwy) return false;
  const raw = String(procRwy).toUpperCase().trim();
  if (raw === 'ALL' || raw === 'BOTH') return true;
  const target = String(selectedRwy).toUpperCase().replace(/^RWY\s*/i, '').trim();
  const tokens = raw
    .replace(/RWY/g, '')
    .split(/[\/,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return tokens.includes(target);
}

/**
 * List available SID or STAR procedures for a given airport & runway (for UI dropdowns)
 */
export function listTerminalProcedures(airportDetail, type, selectedRunway = 'AUTO') {
  if (!airportDetail?.procedures) return [];
  const list = [];
  const seen = new Set();

  for (const p of airportDetail.procedures) {
    if (p.type !== type) continue;
    if (/^等待|HOLD/i.test(p.name || '')) continue;
    if (!procedureMatchesRunway(p.runway, selectedRunway)) continue;
    const fixes = (p.legs || []).map((l) => (l.fix || '').toUpperCase()).filter(Boolean);
    if (!fixes.length) continue;

    const fix = type === 'SID' ? fixes[fixes.length - 1] : fixes[0];
    const shortName = (p.name || '').split(/\s+/)[0].slice(0, 12) || type;
    const isByAtc = /by\s*atc/i.test(p.name || '');
    const key = `${shortName}|${fix}`;
    if (seen.has(key)) continue;
    seen.add(key);

    list.push({
      key,
      procName: shortName,
      fix,
      runway: p.runway || '',
      byAtc: isByAtc,
      label: `${type}:${shortName}`,
      display: `${shortName} (${type === 'SID' ? '→ ' : '← '}${fix}${p.runway && selectedRunway === 'AUTO' ? ' · RWY ' + p.runway : ''}${isByAtc ? ' · ATC' : ''})`,
    });
  }

  return list.sort((a, b) => Number(a.byAtc) - Number(b.byAtc) || a.procName.localeCompare(b.procName));
}

/**
 * Extract SID exit fixes & STAR entry fixes from an airport's parsed JSON.
 * Supports filtering by runway and forcing a specific user-chosen SID/STAR key (`procName|fix`).
 */
export function extractTerminalTransitions(
  airportDetail,
  selectedRunway = 'AUTO',
  forcedSidKey = 'AUTO',
  forcedStarKey = 'AUTO'
) {
  const sidExits = new Map(); // fixId -> { fix, procName, runway, label, byAtc }
  const starEntries = new Map(); // fixId -> { fix, procName, runway, label, byAtc }
  let strictDepSid = false;
  let strictArrStar = false;

  if (!airportDetail?.procedures) return { sidExits, starEntries, strictDepSid, strictArrStar };

  const allSids = listTerminalProcedures(airportDetail, 'SID', selectedRunway);
  const allStars = listTerminalProcedures(airportDetail, 'STAR', selectedRunway);

  if (forcedSidKey && forcedSidKey !== 'AUTO') {
    const picked = allSids.find((s) => s.key === forcedSidKey);
    if (picked) {
      sidExits.set(picked.fix, picked);
      strictDepSid = true;
    }
  }
  if (!strictDepSid) {
    for (const s of allSids) {
      const existing = sidExits.get(s.fix);
      if (!existing || (existing.byAtc && !s.byAtc)) sidExits.set(s.fix, s);
    }
  }

  if (forcedStarKey && forcedStarKey !== 'AUTO') {
    const picked = allStars.find((s) => s.key === forcedStarKey);
    if (picked) {
      starEntries.set(picked.fix, picked);
      strictArrStar = true;
    }
  }
  if (!strictArrStar) {
    for (const s of allStars) {
      const existing = starEntries.get(s.fix);
      if (!existing || (existing.byAtc && !s.byAtc)) starEntries.set(s.fix, s);
    }
  }

  return { sidExits, starEntries, strictDepSid, strictArrStar };
}

/**
 * Find up to K distinct feasible routes between depAirport and arrAirport
 * using Dijkstra with iterative edge penalization (respecting one-way airways
 * and linking to actual airport SID exit fixes & STAR entry fixes!).
 */
export function findFeasibleRoutes(graph, depAp, arrAp, k = 3, transitions = {}) {
  const START = '__DEP__';
  const END = '__ARR__';
  const {
    depSidExits = new Map(),
    arrStarEntries = new Map(),
    strictDepSid = false,
    strictArrStar = false,
  } = transitions;

  const allNodes = [...graph.values()];

  // 1. Prefer real SID exit fixes within 200 NM of departure airport
  let depEntries = [];
  if (depSidExits.size > 0) {
    depEntries = allNodes
      .filter((n) => depSidExits.has(n.id.toUpperCase()))
      .map((n) => ({
        n,
        d: distNm(depAp.lat, depAp.lon, n.lat, n.lon),
        label: depSidExits.get(n.id.toUpperCase()).label,
        isTerminalProc: true,
      }))
      .filter((x) => x.d <= 220)
      .sort((a, b) => a.d - b.d);
  }
  if ((!strictDepSid && depEntries.length < 2) || depEntries.length === 0) {
    const fallback = allNodes
      .map((n) => ({ n, d: distNm(depAp.lat, depAp.lon, n.lat, n.lon), label: 'SID/DCT', isTerminalProc: false }))
      .filter((x) => x.d <= 130)
      .sort((a, b) => a.d - b.d)
      .slice(0, 10);
    depEntries = [...depEntries, ...fallback];
  }

  // 2. Prefer real STAR entry fixes within 200 NM of arrival airport
  let arrExits = [];
  if (arrStarEntries.size > 0) {
    arrExits = allNodes
      .filter((n) => arrStarEntries.has(n.id.toUpperCase()))
      .map((n) => ({
        n,
        d: distNm(arrAp.lat, arrAp.lon, n.lat, n.lon),
        label: arrStarEntries.get(n.id.toUpperCase()).label,
        isTerminalProc: true,
      }))
      .filter((x) => x.d <= 220)
      .sort((a, b) => a.d - b.d);
  }
  if ((!strictArrStar && arrExits.length < 2) || arrExits.length === 0) {
    const fallback = allNodes
      .map((n) => ({ n, d: distNm(arrAp.lat, arrAp.lon, n.lat, n.lon), label: 'STAR/DCT', isTerminalProc: false }))
      .filter((x) => x.d <= 130)
      .sort((a, b) => a.d - b.d)
      .slice(0, 10);
    arrExits = [...arrExits, ...fallback];
  }

  if (!depEntries.length || !arrExits.length) return [];

  const arrEdgeMap = new Map(arrExits.map((x) => [x.n.key, x]));
  const edgePenaltyMap = new Map();
  const routes = [];
  const seenSignatures = new Set();

  function runDijkstra() {
    const dist = new Map([[START, 0]]);
    const prev = new Map();
    const visited = new Set();
    const pq = [[0, START]];

    const push = (item) => {
      pq.push(item);
      let idx = pq.length - 1;
      while (idx > 0) {
        const parent = (idx - 1) >> 1;
        if (pq[parent][0] <= pq[idx][0]) break;
        [pq[parent], pq[idx]] = [pq[idx], pq[parent]];
        idx = parent;
      }
    };
    const pop = () => {
      const top = pq[0];
      const last = pq.pop();
      if (pq.length) {
        pq[0] = last;
        let idx = 0;
        while (true) {
          let s = idx, l = idx * 2 + 1, r = idx * 2 + 2;
          if (l < pq.length && pq[l][0] < pq[s][0]) s = l;
          if (r < pq.length && pq[r][0] < pq[s][0]) s = r;
          if (s === idx) break;
          [pq[idx], pq[s]] = [pq[s], pq[idx]];
          idx = s;
        }
      }
      return top;
    };

    while (pq.length) {
      const [curD, uKey] = pop();
      if (visited.has(uKey)) continue;
      visited.add(uKey);
      if (uKey === END) break;

      if (uKey === START) {
        for (const entry of depEntries) {
          // Strongly prefer real SID transitions over generic DCT
          const weightMult = entry.isTerminalProc ? 1.0 : 1.45;
          const w = entry.d * weightMult;
          if (w < (dist.get(entry.n.key) ?? Infinity)) {
            dist.set(entry.n.key, w);
            prev.set(entry.n.key, { from: START, airway: entry.label, distNm: entry.d, meaM: 0 });
            push([w, entry.n.key]);
          }
        }
        continue;
      }

      const node = graph.get(uKey);
      if (!node) continue;

      if (arrEdgeMap.has(uKey)) {
        const exitInfo = arrEdgeMap.get(uKey);
        const weightMult = exitInfo.isTerminalProc ? 1.0 : 1.45;
        const w = curD + exitInfo.d * weightMult;
        if (w < (dist.get(END) ?? Infinity)) {
          dist.set(END, w);
          prev.set(END, { from: uKey, airway: exitInfo.label, distNm: exitInfo.d, meaM: 0 });
          push([w, END]);
        }
      }

      for (const e of node.edges) {
        if (visited.has(e.to)) continue;
        const ek = `${uKey}->${e.to}`;
        const mult = (edgePenaltyMap.get(ek) || 1.0) * (e.penalty || 1.0);
        const w = curD + e.distNm * mult;
        if (w < (dist.get(e.to) ?? Infinity)) {
          dist.set(e.to, w);
          prev.set(e.to, { from: uKey, airway: e.airway, distNm: e.distNm, meaM: e.meaM });
          push([w, e.to]);
        }
      }
    }

    if (!prev.has(END)) return null;

    const legs = [];
    let cur = END;
    while (cur !== START) {
      const p = prev.get(cur);
      const toObj = cur === END ? { id: arrAp.icao, lat: arrAp.lat, lon: arrAp.lon, key: END } : graph.get(cur);
      const fromObj = p.from === START ? { id: depAp.icao, lat: depAp.lat, lon: depAp.lon, key: START } : graph.get(p.from);
      legs.push({
        from: fromObj,
        to: toObj,
        airway: p.airway,
        distNm: Number(p.distNm.toFixed(1)),
        meaM: p.meaM || 0,
      });
      cur = p.from;
    }
    legs.reverse();
    return legs;
  }

  for (let attempt = 0; attempt < k * 3 && routes.length < k; attempt++) {
    const legs = runDijkstra();
    if (!legs) break;

    const sig = legs.map((l) => l.to.id).join('-');
    if (!seenSignatures.has(sig)) {
      seenSignatures.add(sig);
      routes.push(legs);
    }

    for (let i = 1; i < legs.length - 1; i++) {
      const ek = `${legs[i].from.key}->${legs[i].to.key}`;
      edgePenaltyMap.set(ek, (edgePenaltyMap.get(ek) || 1.0) * 1.45);
    }
  }

  return routes;
}

/**
 * Compress legs into standard ICAO ATC route string (e.g. ZSPD SID/DCT PIKAS G204 ... ZBAA)
 */
export function buildAtcRouteString(legs, depRwy = 'AUTO', arrRwy = 'AUTO') {
  if (!legs.length) return '';
  const depTag = depRwy && depRwy !== 'AUTO' ? `${legs[0].from.id}/${depRwy}` : legs[0].from.id;
  const arrTag = arrRwy && arrRwy !== 'AUTO' ? `${legs[legs.length - 1].to.id}/${arrRwy}` : legs[legs.length - 1].to.id;
  const tokens = [depTag];
  let prevAw = '';
  for (let i = 0; i < legs.length; i++) {
    const l = legs[i];
    if (l.airway !== prevAw) {
      if (i > 0) tokens.push(legs[i - 1].to.id);
      tokens.push(l.airway);
      prevAw = l.airway;
    }
  }
  tokens.push(arrTag);
  return tokens.join(' ');
}

/**
 * Sample 3D Wind & Temperature Field (lat, lon, fl) using:
 *  - Vertical linear interpolation across pressure levels (300/250/200 hPa)
 *  - Horizontal inverse-distance weighting on U/V wind components (wrap-safe across 0°/360°)
 */
export function sampleWindTemp3D(windField3D, lat, lon, fl) {
  if (!windField3D?.samples?.length) return null;

  const evalSampleAtFl = (sample) => {
    const lvls = sample.levels;
    if (!lvls?.length) return null;
    const toUV = (l) => {
      const rad = (l.windDir * Math.PI) / 180;
      return {
        u: -l.windSpdKt * Math.sin(rad),
        v: -l.windSpdKt * Math.cos(rad),
        tempC: l.tempC,
      };
    };
    if (fl <= lvls[0].fl) return toUV(lvls[0]);
    if (fl >= lvls[lvls.length - 1].fl) return toUV(lvls[lvls.length - 1]);
    for (let i = 0; i < lvls.length - 1; i++) {
      const a = lvls[i], b = lvls[i + 1];
      if (fl >= a.fl && fl <= b.fl) {
        const t = (fl - a.fl) / Math.max(1, b.fl - a.fl);
        const ua = toUV(a), ub = toUV(b);
        return {
          u: ua.u + (ub.u - ua.u) * t,
          v: ua.v + (ub.v - ua.v) * t,
          tempC: ua.tempC + (ub.tempC - ua.tempC) * t,
        };
      }
    }
    return toUV(lvls[0]);
  };

  let sumW = 0, sumU = 0, sumV = 0, sumT = 0;
  for (const s of windField3D.samples) {
    const val = evalSampleAtFl(s);
    if (!val) continue;
    const d = distNm(lat, lon, s.lat, s.lon);
    const w = 1 / (d * d + 4);
    sumW += w;
    sumU += val.u * w;
    sumV += val.v * w;
    sumT += val.tempC * w;
  }
  if (!sumW) return null;

  const u = sumU / sumW;
  const v = sumV / sumW;
  const tempC = Math.round((sumT / sumW) * 10) / 10;
  const windSpdKt = Math.round(Math.hypot(u, v));
  const windDir = Math.round(((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360);
  const isaTempC = Math.max(-56.5, 15 - (fl / 10) * 1.98);
  const isaDevC = Math.round((tempC - isaTempC) * 10) / 10;

  return { windDir, windSpdKt, tempC, isaDevC };
}

/**
 * Build a complete leg sequence from user-picked waypoints / airway segments on the map.
 * Automatically detects published airways between consecutive picks (or bridges short airway chains),
 * and links DEP/ARR via real SID/STAR when the first/last picked fix matches a terminal transition!
 */
export function buildCustomRouteLegs({
  customItems,
  graph,
  depAp,
  arrAp,
  depSidExits = new Map(),
  arrStarEntries = new Map(),
}) {
  if (!customItems || !customItems.length || !depAp || !arrAp) return [];

  const nodesById = new Map();
  if (graph) {
    for (const n of graph.values()) {
      const k = n.id.toUpperCase();
      if (!nodesById.has(k)) nodesById.set(k, []);
      nodesById.get(k).push(n);
    }
  }

  const findNearestGraphNode = (pt) => {
    const cands = nodesById.get(pt.id.toUpperCase()) || [];
    let best = null, bestD = Infinity;
    for (const c of cands) {
      const d = distNm(pt.lat, pt.lon, c.lat, c.lon);
      if (d < bestD && d < 5) { bestD = d; best = c; }
    }
    return best;
  };

  // Helper: find short published airway path between two graph nodes (max 1.28x direct distance)
  const findAirwayBridge = (nA, nB) => {
    if (!nA || !nB || !graph) return null;
    // 1. Direct edge check first
    const directEdge = (nA.edges || []).find((e) => e.toKey === nB.key);
    if (directEdge) {
      return [{ from: nA, to: nB, airway: directEdge.airway, distNm: Math.round(directEdge.distNm * 10) / 10, meaM: directEdge.meaM || 0 }];
    }
    // 2. Bounded Dijkstra (only explore within 1.28x direct distance)
    const directDist = distNm(nA.lat, nA.lon, nB.lat, nB.lon);
    const maxDist = Math.max(directDist * 1.28, directDist + 25);
    const dist = new Map([[nA.key, 0]]);
    const prev = new Map();
    const visited = new Set();
    const pq = [[0, nA.key]];

    while (pq.length) {
      pq.sort((x, y) => x[0] - y[0]);
      const [d, u] = pq.shift();
      if (visited.has(u)) continue;
      visited.add(u);
      if (d > maxDist) break;
      if (u === nB.key) {
        const pathLegs = [];
        let cur = u;
        while (prev.has(cur)) {
          const step = prev.get(cur);
          pathLegs.push({
            from: graph.get(step.from),
            to: graph.get(cur),
            airway: step.edge.airway,
            distNm: Math.round(step.edge.distNm * 10) / 10,
            meaM: step.edge.meaM || 0,
          });
          cur = step.from;
        }
        return pathLegs.reverse();
      }
      const node = graph.get(u);
      if (!node) continue;
      for (const e of node.edges || []) {
        if (visited.has(e.toKey)) continue;
        const nd = d + e.distNm;
        if (nd <= maxDist && nd < (dist.get(e.toKey) ?? Infinity)) {
          dist.set(e.toKey, nd);
          prev.set(e.toKey, { from: u, edge: e });
          pq.push([nd, e.toKey]);
        }
      }
    }
    return null;
  };

  const legs = [];
  const first = customItems[0];
  const sidMatch = depSidExits.get(first.id.toUpperCase());
  legs.push({
    from: { id: depAp.icao, lat: depAp.lat, lon: depAp.lon },
    to: { id: first.id, lat: first.lat, lon: first.lon },
    airway: sidMatch ? sidMatch.label : 'SID/DCT',
    distNm: Math.round(distNm(depAp.lat, depAp.lon, first.lat, first.lon) * 10) / 10,
    meaM: 0,
  });

  for (let i = 0; i < customItems.length - 1; i++) {
    const a = customItems[i];
    const b = customItems[i + 1];
    if (a.id === b.id && distNm(a.lat, a.lon, b.lat, b.lon) < 0.5) continue;

    if (b.viaAirway) {
      legs.push({
        from: { id: a.id, lat: a.lat, lon: a.lon },
        to: { id: b.id, lat: b.lat, lon: b.lon },
        airway: b.viaAirway,
        distNm: Math.round(distNm(a.lat, a.lon, b.lat, b.lon) * 10) / 10,
        meaM: b.meaM || 0,
      });
      continue;
    }

    const nA = findNearestGraphNode(a);
    const nB = findNearestGraphNode(b);
    const bridge = findAirwayBridge(nA, nB);
    if (bridge && bridge.length) {
      for (const bl of bridge) {
        legs.push({
          from: { id: bl.from.id, lat: bl.from.lat, lon: bl.from.lon },
          to: { id: bl.to.id, lat: bl.to.lat, lon: bl.to.lon },
          airway: bl.airway,
          distNm: bl.distNm,
          meaM: bl.meaM,
        });
      }
    } else {
      legs.push({
        from: { id: a.id, lat: a.lat, lon: a.lon },
        to: { id: b.id, lat: b.lat, lon: b.lon },
        airway: 'DCT',
        distNm: Math.round(distNm(a.lat, a.lon, b.lat, b.lon) * 10) / 10,
        meaM: 0,
      });
    }
  }

  const last = customItems[customItems.length - 1];
  const starMatch = arrStarEntries.get(last.id.toUpperCase());
  legs.push({
    from: { id: last.id, lat: last.lat, lon: last.lon },
    to: { id: arrAp.icao, lat: arrAp.lat, lon: arrAp.lon },
    airway: starMatch ? starMatch.label : 'STAR/DCT',
    distNm: Math.round(distNm(last.lat, last.lon, arrAp.lat, arrAp.lon) * 10) / 10,
    meaM: 0,
  });

  return legs;
}

/**
 * Parse a free-form ATC / ICAO route string into full leg-by-leg route geometry,
 * automatically expanding `FIX AIRWAY FIX` spans (e.g. `DRZ J166 WFG` -> `DRZ -> P54 -> P116 -> WFG`)
 * and resolving duplicate waypoint IDs by spatial proximity!
 */
export function parseAtcRouteString({
  routeStr,
  airwaysData,
  allAirports = [],
  depAp = null,
  arrAp = null,
  depSidExits = new Map(),
  arrStarEntries = new Map(),
  extraWaypoints = [],
}) {
  if (!routeStr || !routeStr.trim()) return { error: '请输入航路字符串' };

  const apByIcao = new Map(allAirports.map((a) => [a.icao.toUpperCase(), a]));

  // Build airway lookup: code -> array of airway definitions
  const airwaysByCode = new Map();
  const wpLookup = new Map(); // id -> [{ id, lat, lon }]
  const addWp = (id, lat, lon) => {
    const k = String(id || '').toUpperCase().trim();
    if (!k || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
    if (!wpLookup.has(k)) wpLookup.set(k, []);
    const list = wpLookup.get(k);
    if (!list.some((p) => Math.abs(p.lat - lat) < 0.01 && Math.abs(p.lon - lon) < 0.01)) {
      list.push({ id: k, lat, lon });
    }
  };

  for (const aw of airwaysData?.airways || []) {
    const code = String(aw.c || '').toUpperCase().trim();
    if (!code) continue;
    if (!airwaysByCode.has(code)) airwaysByCode.set(code, []);
    airwaysByCode.get(code).push(aw);
    for (const p of aw.p || []) {
      if (p && p[0] && Number.isFinite(p[1]) && Number.isFinite(p[2])) {
        addWp(p[0], Number(p[1]), Number(p[2]));
      }
    }
  }
  for (const w of extraWaypoints || []) {
    if (Array.isArray(w)) addWp(w[0], Number(w[1]), Number(w[2]));
    else if (w && w.id) addWp(w.id, Number(w.lat), Number(w.lon));
  }

  // Tokenize & strip ICAO speed/level tags (e.g. K0850S1160, N0450F350, PIKAS/K0840S1160)
  let rawTokens = routeStr
    .toUpperCase()
    .replace(/[,;，；\r\n]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => {
      // Keep SID:xxx, STAR:xxx, ZSPD/16L intact; strip /K0840S1160 or /N0450F350
      return tok.replace(/\/[KNM]\d{3,4}[FSMA]\d{3,4}$/i, '');
    })
    .filter((tok) => !/^[KNM]\d{3,4}[FSMA]\d{3,4}$/i.test(tok));

  if (!rawTokens.length) return { error: '未识别到有效的航路点或航路' };

  // Detect optional DEP airport (e.g. ZSPD or ZSPD/16L) at start and ARR airport at end
  let parsedDepAp = depAp;
  let parsedArrAp = arrAp;
  let parsedDepRwy = null;
  let parsedArrRwy = null;

  const parseApToken = (tok) => {
    const m = tok.match(/^([A-Z]{4})(?:\/(\d{2}[LRC]?))?$/);
    if (m && apByIcao.has(m[1])) return { ap: apByIcao.get(m[1]), rwy: m[2] || null };
    return null;
  };

  const firstAp = parseApToken(rawTokens[0]);
  if (firstAp) {
    parsedDepAp = firstAp.ap;
    parsedDepRwy = firstAp.rwy;
    rawTokens.shift();
  }
  if (rawTokens.length) {
    const lastAp = parseApToken(rawTokens[rawTokens.length - 1]);
    if (lastAp) {
      parsedArrAp = lastAp.ap;
      parsedArrRwy = lastAp.rwy;
      rawTokens.pop();
    }
  }

  // Extract optional explicit SID:... and STAR:... tokens
  let explicitSidLabel = '';
  let explicitStarLabel = '';
  const cleanedTokens = [];
  for (const tok of rawTokens) {
    if (tok === 'SID/DCT' || tok === 'STAR/DCT') continue;
    if (tok.startsWith('SID:')) {
      explicitSidLabel = tok;
      continue;
    }
    if (tok.startsWith('STAR:')) {
      explicitStarLabel = tok;
      continue;
    }
    cleanedTokens.push(tok);
  }

  const resolveWp = (id, refPt) => {
    const cands = wpLookup.get(id);
    if (!cands || !cands.length) {
      const ap = apByIcao.get(id);
      if (ap) return { id: ap.icao, lat: ap.lat, lon: ap.lon };
      return null;
    }
    if (cands.length === 1 || !refPt) return cands[0];
    let best = cands[0], bestD = Infinity;
    for (const c of cands) {
      const d = distNm(refPt.lat, refPt.lon, c.lat, c.lon);
      if (d < bestD) { bestD = d; best = c; }
    }
    return best;
  };

  const expandAirwayBetween = (awCode, fromWp, toId) => {
    const awList = airwaysByCode.get(awCode) || [];
    for (const aw of awList) {
      const pts = aw.p || [];
      const segs = aw.g || [];
      // Find index of fromWp (closest match by id & proximity)
      let iA = -1, bestDA = Infinity;
      let iB = -1, bestDB = Infinity;
      for (let i = 0; i < pts.length; i++) {
        const pid = String(pts[i][0]).toUpperCase();
        if (pid === fromWp.id) {
          const d = distNm(fromWp.lat, fromWp.lon, Number(pts[i][1]), Number(pts[i][2]));
          if (d < bestDA) { bestDA = d; iA = i; }
        }
        if (pid === toId) {
          const d = distNm(fromWp.lat, fromWp.lon, Number(pts[i][1]), Number(pts[i][2]));
          if (d < bestDB) { bestDB = d; iB = i; }
        }
      }
      if (iA >= 0 && iB >= 0 && iA !== iB && bestDA < 10) {
        const step = iA < iB ? 1 : -1;
        const expanded = [];
        for (let k = iA; k !== iB; k += step) {
          const pFrom = pts[k];
          const pTo = pts[k + step];
          const segIdx = step === 1 ? k : k - 1;
          const meaM = Number(segs[segIdx]?.[3]) || 0;
          const fObj = { id: String(pFrom[0]).toUpperCase(), lat: Number(pFrom[1]), lon: Number(pFrom[2]) };
          const tObj = { id: String(pTo[0]).toUpperCase(), lat: Number(pTo[1]), lon: Number(pTo[2]) };
          expanded.push({
            from: fObj,
            to: tObj,
            airway: awCode,
            distNm: Math.round(distNm(fObj.lat, fObj.lon, tObj.lat, tObj.lon) * 10) / 10,
            meaM,
          });
        }
        return expanded;
      }
    }
    return null;
  };

  const enrouteLegs = [];
  const unknownTokens = [];
  let currentWp = null;
  let pendingAirway = '';

  for (let i = 0; i < cleanedTokens.length; i++) {
    const tok = cleanedTokens[i];
    if (tok === 'DCT') {
      pendingAirway = 'DCT';
      continue;
    }

    // Check if token is a published airway code (when we already have a previous waypoint AND next token exists)
    if (currentWp && airwaysByCode.has(tok) && i < cleanedTokens.length - 1) {
      pendingAirway = tok;
      continue;
    }

    const refPt = currentWp || parsedDepAp || parsedArrAp;
    const wp = resolveWp(tok, refPt);
    if (!wp) {
      // Could be a SID/STAR name without prefix (e.g. PIKAS1 or DUMA2G)
      if (!currentWp && i === 0 && /^[A-Z0-9]{4,8}$/.test(tok)) {
        explicitSidLabel = `SID:${tok}`;
      } else if (i === cleanedTokens.length - 1 && /^[A-Z0-9]{4,8}$/.test(tok)) {
        explicitStarLabel = `STAR:${tok}`;
      } else {
        unknownTokens.push(tok);
      }
      continue;
    }

    if (!currentWp) {
      currentWp = wp;
      pendingAirway = '';
      continue;
    }

    if (wp.id === currentWp.id && distNm(wp.lat, wp.lon, currentWp.lat, currentWp.lon) < 0.5) {
      pendingAirway = '';
      continue;
    }

    if (pendingAirway && pendingAirway !== 'DCT') {
      const expanded = expandAirwayBetween(pendingAirway, currentWp, wp.id);
      if (expanded && expanded.length) {
        enrouteLegs.push(...expanded);
        currentWp = expanded[expanded.length - 1].to;
        pendingAirway = '';
        continue;
      }
    }

    // Direct leg (or fallback when airway didn't directly list both endpoints)
    enrouteLegs.push({
      from: currentWp,
      to: wp,
      airway: pendingAirway || 'DCT',
      distNm: Math.round(distNm(currentWp.lat, currentWp.lon, wp.lat, wp.lon) * 10) / 10,
      meaM: 0,
    });
    currentWp = wp;
    pendingAirway = '';
  }

  // Assemble full legs including DEP -> firstWp and lastWp -> ARR
  const legs = [];
  const firstWp = enrouteLegs.length ? enrouteLegs[0].from : currentWp;
  const lastWp = enrouteLegs.length ? enrouteLegs[enrouteLegs.length - 1].to : currentWp;

  if (!firstWp) {
    return { error: `未能解析出任何有效航路点${unknownTokens.length ? ` (未识别: ${unknownTokens.join(', ')})` : ''}` };
  }

  if (parsedDepAp && (parsedDepAp.icao !== firstWp.id)) {
    const sidMatch = depSidExits.get(firstWp.id.toUpperCase());
    legs.push({
      from: { id: parsedDepAp.icao, lat: parsedDepAp.lat, lon: parsedDepAp.lon },
      to: firstWp,
      airway: explicitSidLabel || (sidMatch ? sidMatch.label : 'SID/DCT'),
      distNm: Math.round(distNm(parsedDepAp.lat, parsedDepAp.lon, firstWp.lat, firstWp.lon) * 10) / 10,
      meaM: 0,
    });
  }

  legs.push(...enrouteLegs);

  if (parsedArrAp && (parsedArrAp.icao !== lastWp.id)) {
    const starMatch = arrStarEntries.get(lastWp.id.toUpperCase());
    legs.push({
      from: lastWp,
      to: { id: parsedArrAp.icao, lat: parsedArrAp.lat, lon: parsedArrAp.lon },
      airway: explicitStarLabel || (starMatch ? starMatch.label : 'STAR/DCT'),
      distNm: Math.round(distNm(lastWp.lat, lastWp.lon, parsedArrAp.lat, parsedArrAp.lon) * 10) / 10,
      meaM: 0,
    });
  }

  return {
    legs,
    parsedDepAp,
    parsedArrAp,
    parsedDepRwy,
    parsedArrRwy,
    unknownTokens,
  };
}

/**
 * Full Flight Plan & OFP Evaluator for one route
 */
export function evaluateFlightPlan({
  legs,
  depAp,
  arrAp,
  aircraftId,
  c919Fcom,
  zfwKg,
  ci,
  windDir,
  windSpdKt,
  isaDev,
  altAirport,
  sectors = [],
  manualCruiseM = null,
  depRwy = 'AUTO',
  arrRwy = 'AUTO',
  windField3D = null,
}) {
  const profile = AIRCRAFT_PROFILES[aircraftId] || AIRCRAFT_PROFILES.C919;
  const totalDistNm = legs.reduce((s, l) => s + l.distNm, 0);
  const maxMeaM = Math.max(0, ...legs.map((l) => l.meaM || 0));
  const overallBrg = trueBearing(depAp.lat, depAp.lon, arrAp.lat, arrAp.lon);
  const isEast = overallBrg >= 0 && overallBrg < 180;
  const rvsmLevels = isEast ? RVSM_EAST : RVSM_WEST;

  const METRIC_FL_MAP = {
    6000: 197, 6300: 207, 6600: 217, 6900: 226, 7200: 236, 7500: 246,
    7800: 256, 8100: 266, 8400: 276, 8900: 291, 9200: 301, 9500: 311,
    9800: 321, 10100: 331, 10400: 341, 10700: 351, 11000: 361,
    11300: 371, 11600: 381, 11900: 391, 12200: 401, 12500: 411,
  };

  // Evaluate candidate RVSM cruise levels (or forced manual altitude)
  let bestPlan = null;
  let bestCost = Infinity;
  const manualWarnings = [];

  const estMidWeightKg = zfwKg + Math.min(profile.maxFuelKg * 0.5, totalDistNm * 4.5 + 2500);
  const isManual = Number(manualCruiseM) > 0;
  const candidateLevels = isManual
    ? [{ m: Number(manualCruiseM), fl: METRIC_FL_MAP[Number(manualCruiseM)] || Math.round(Number(manualCruiseM) / 0.3048 / 100) }]
    : rvsmLevels;

  if (isManual) {
    const mVal = Number(manualCruiseM);
    const flVal = candidateLevels[0].fl;
    if (mVal < maxMeaM) {
      manualWarnings.push(`指定巡航高度 (${mVal}m) 低于航路最低安全高度 MEA (${maxMeaM}m)`);
    }
    const oppositeList = isEast ? RVSM_WEST : RVSM_EAST;
    if (oppositeList.some((x) => x.m === mVal)) {
      manualWarnings.push(`指定高度 ${mVal}m 非标准${isEast ? '东行单层' : '西行双层'} RVSM 高度层`);
    }
    if (aircraftId === 'C919' && ((estMidWeightKg > 71000 && flVal > 351) || (estMidWeightKg > 67000 && flVal > 371))) {
      manualWarnings.push(`当前重量 (${(estMidWeightKg / 1000).toFixed(1)}t) 接近或超出 ${mVal}m (FL${flVal}) 巡航升限`);
    }
  }

  for (const lvl of candidateLevels) {
    if (!isManual) {
      if (lvl.m < maxMeaM) continue;
      // Short routes can't climb to FL391
      if (totalDistNm < 220 && lvl.fl > 291) continue;
      if (totalDistNm < 380 && lvl.fl > 331) continue;
      // Heavy C919 ceiling check
      if (aircraftId === 'C919' && estMidWeightKg > 71000 && lvl.fl > 351) continue;
      if (aircraftId === 'C919' && estMidWeightKg > 67000 && lvl.fl > 371) continue;
    }

    // Compute route-averaged local ISA deviation & 3D wind at this candidate FL
    let legWinds = [];
    let isaSum = 0;
    let tempSum = 0;
    let windDistSum = 0;

    for (const l of legs) {
      const midLat = (l.from.lat + l.to.lat) / 2;
      const midLon = (l.from.lon + l.to.lon) / 2;
      const sampled = windField3D ? sampleWindTemp3D(windField3D, midLat, midLon, lvl.fl) : null;
      const wDir = sampled ? sampled.windDir : windDir;
      const wSpd = sampled ? sampled.windSpdKt : windSpdKt;
      const lIsa = sampled ? sampled.isaDevC : isaDev;
      const lTemp = sampled ? sampled.tempC : Math.round((Math.max(-56.5, 15 - (lvl.fl / 10) * 1.98) + isaDev) * 10) / 10;
      legWinds.push({ wDir, wSpd, lIsa, lTemp });
      isaSum += lIsa * l.distNm;
      tempSum += lTemp * l.distNm;
      windDistSum += l.distNm;
    }

    const avgIsaDev = windDistSum ? isaSum / windDistSum : isaDev;
    const avgTempC = windDistSum ? Math.round((tempSum / windDistSum) * 10) / 10 : Math.round(Math.max(-56.5, 15 - (lvl.fl / 10) * 1.98) + isaDev);
    const perf = getPerfForFlight(aircraftId, c919Fcom, lvl.fl, estMidWeightKg, ci, avgIsaDev);
    const cruiseDistNm = Math.max(0, totalDistNm - perf.climbDistNm - perf.descentDistNm);

    // Compute wind-adjusted ground speed leg-by-leg using each leg's local 3D wind
    let totalHeadwindKt = 0;
    for (let i = 0; i < legs.length; i++) {
      const l = legs[i];
      const brg = trueBearing(l.from.lat, l.from.lon, l.to.lat, l.to.lon);
      const { wDir, wSpd } = legWinds[i];
      // Wind blows FROM wDir: tailwind = -wSpd * cos(wDir - track)
      const angleRad = ((wDir - brg) * Math.PI) / 180;
      const tailwind = -wSpd * Math.cos(angleRad);
      totalHeadwindKt += -tailwind * l.distNm;
    }

    const avgHeadwindKt = windDistSum ? totalHeadwindKt / windDistSum : 0;
    const avgGs = Math.max(220, perf.cruiseTasKt - avgHeadwindKt);
    const cruiseMin = (cruiseDistNm / avgGs) * 60;
    const cruiseFuelKg = (cruiseMin / 60) * perf.cruiseFfKgH;

    const scaleShort = totalDistNm < perf.climbDistNm + perf.descentDistNm
      ? totalDistNm / Math.max(1, perf.climbDistNm + perf.descentDistNm)
      : 1;

    const tripMin = Math.round((perf.climbMin + perf.descentMin) * scaleShort + cruiseMin);
    const tripFuelKg = Math.round((perf.climbFuelKg + perf.descentFuelKg) * scaleShort + cruiseFuelKg);

    // Cost objective: Fuel (kg) + CI * Time (min) * 0.9
    const cost = tripFuelKg + ci * tripMin * 0.9;
    if (cost < bestCost) {
      bestCost = cost;
      bestPlan = {
        cruiseLevel: lvl,
        perf,
        tripMin,
        tripFuelKg,
        avgHeadwindKt: Math.round(avgHeadwindKt),
        avgGsKt: Math.round(avgGs),
        avgIsaDevC: Math.round(avgIsaDev * 10) / 10,
        avgTempC,
        legWinds,
        cost: Math.round(cost),
      };
    }
  }

  // Fallback if all RVSM levels filtered out (very short hop)
  if (!bestPlan) {
    const lvl = rvsmLevels[0];
    const perf = getPerfForFlight(aircraftId, c919Fcom, lvl.fl, estMidWeightKg, ci, isaDev);
    const tripMin = Math.max(20, Math.round((totalDistNm / 340) * 60));
    const tripFuelKg = Math.round((tripMin / 60) * perf.cruiseFfKgH);
    bestPlan = {
      cruiseLevel: lvl,
      perf,
      tripMin,
      tripFuelKg,
      avgHeadwindKt: 0,
      avgGsKt: 340,
      cost: tripFuelKg,
    };
  }

  // Fuel breakdown (CAAC CCAR-121 standard)
  const taxiFuelKg = profile.taxiFuelKg;
  const contFuelKg = Math.max(200, Math.round(bestPlan.tripFuelKg * 0.05));
  const finalReserveKg = bestPlan.perf.finalReserve30MinKg;

  const altDist = altAirport ? distNm(arrAp.lat, arrAp.lon, altAirport.lat, altAirport.lon) : 120;
  const estLwKg = zfwKg + finalReserveKg + contFuelKg + 1100;
  const altCalc = calcAlternateFuel(aircraftId, c919Fcom, altDist, estLwKg);
  const altFuelKg = altCalc.fuelKg;

  const takeoffFuelKg = bestPlan.tripFuelKg + contFuelKg + altFuelKg + finalReserveKg;
  const blockFuelKg = takeoffFuelKg + taxiFuelKg;
  const towKg = zfwKg + takeoffFuelKg;
  const lwKg = towKg - bestPlan.tripFuelKg;

  const warnings = [...manualWarnings];
  if (zfwKg > profile.mzfwKg) warnings.push(`零油重量超限 (${zfwKg} > MZFW ${profile.mzfwKg} kg)`);
  if (towKg > profile.mtowKg) warnings.push(`起飞重量超限 (${towKg} > MTOW ${profile.mtowKg} kg)`);
  if (lwKg > profile.mlwKg) warnings.push(`着陆重量超限 (${lwKg} > MLW ${profile.mlwKg} kg)`);
  if (blockFuelKg > profile.maxFuelKg) warnings.push(`总油量超油箱容量 (${blockFuelKg} > ${profile.maxFuelKg} kg)`);

  // Build leg-by-leg OFP navigation log with local 3D wind/temp & ACC sector lookup
  let cumDist = 0;
  let cumMin = 0;
  let remFuel = takeoffFuelKg;
  const ofpRows = [];

  // First pass: compute raw time weights per leg using each leg's local ground speed
  const legRawHrs = legs.map((l, idx) => {
    const brg = trueBearing(l.from.lat, l.from.lon, l.to.lat, l.to.lon);
    const lw = bestPlan.legWinds?.[idx] || { wDir: windDir, wSpd: windSpdKt, lTemp: -50, lIsa: isaDev };
    const angleRad = ((lw.wDir - brg) * Math.PI) / 180;
    const tailwind = -lw.wSpd * Math.cos(angleRad);
    const gs = Math.max(220, bestPlan.perf.cruiseTasKt + tailwind);
    return { brg, gs, lw, rawHr: l.distNm / gs };
  });
  const totalRawHr = legRawHrs.reduce((s, x) => s + x.rawHr, 0) || 1;

  for (let i = 0; i < legs.length; i++) {
    const l = legs[i];
    const { brg, gs, lw, rawHr } = legRawHrs[i];
    const segMin = (rawHr / totalRawHr) * bestPlan.tripMin;
    const segFuel = (rawHr / totalRawHr) * bestPlan.tripFuelKg;

    cumDist += l.distNm;
    cumMin += segMin;
    remFuel = Math.max(0, remFuel - segFuel);

    // Find ACC control sector at segment midpoint
    const midLat = (l.from.lat + l.to.lat) / 2;
    const midLon = (l.from.lon + l.to.lon) / 2;
    const sec = sectors.find((s) => pointInPolygon(midLat, midLon, s.points));

    ofpRows.push({
      to: l.to.id,
      airway: l.airway,
      brg: Math.round(brg),
      distNm: l.distNm,
      cumDistNm: Math.round(cumDist),
      gsKt: Math.round(gs),
      windStr: `${String(lw.wDir).padStart(3, '0')}°/${lw.wSpd}kt`,
      tempStr: `${Math.round(lw.lTemp)}℃`,
      eteMin: Math.round(segMin),
      cumMin: Math.round(cumMin),
      efobKg: Math.round(remFuel),
      meaM: l.meaM || 0,
      sector: sec ? `${sec.name} ${sec.freqs?.[0] || ''}`.trim() : '-',
      handover: null,
    });
  }

  // Determine ACC <-> APP Handover Points (Departure APP->ACC & Arrival ACC->APP)
  const formatAppUnit = (ap) => {
    const cs = ap.appCallsign || `${ap.name}进近`;
    const freq = ap.appFreqs?.length ? ` ${ap.appFreqs.slice(0, 2).join('/')} MHz` : '';
    return `${cs}${freq}`.trim();
  };

  let depHandover = null;
  let arrHandover = null;

  if (legs.length >= 2) {
    // 1. Departure Handover (APP -> ACC)
    let depHoIdx = 0;
    let depSource = '';
    if (legs[0].airway.startsWith('SID:')) {
      depHoIdx = 0;
      depSource = `离场走廊口 (${legs[0].airway})`;
    } else {
      // Skip on-field navaids (<25 NM) when SID chart is absent; pick TMA boundary exit fix
      const foundIdx = legs.findIndex(
        (l, idx) => idx < legs.length - 1 && distNm(depAp.lat, depAp.lon, l.to.lat, l.to.lon) >= 25
      );
      depHoIdx = foundIdx >= 0 ? foundIdx : 0;
      depSource = '离场终端区交接点 (TMA外推)';
    }

    const depFix = legs[depHoIdx].to;
    const depAppStr = formatAppUnit(depAp);
    const firstAccStr = ofpRows[Math.min(depHoIdx + 1, ofpRows.length - 1)]?.sector || ofpRows[depHoIdx]?.sector || '区域管制';

    depHandover = {
      type: 'DEP',
      rowIdx: depHoIdx,
      fixId: depFix.id,
      lat: depFix.lat,
      lon: depFix.lon,
      distFromApNm: Math.round(distNm(depAp.lat, depAp.lon, depFix.lat, depFix.lon)),
      fromUnit: depAppStr,
      toUnit: firstAccStr,
      etoMin: ofpRows[depHoIdx].cumMin,
      efobKg: ofpRows[depHoIdx].efobKg,
      source: depSource,
    };

    // 2. Arrival Handover (ACC -> APP)
    const lastIdx = legs.length - 1;
    let arrHoIdx = Math.max(0, lastIdx - 1);
    let arrSource = '';
    if (legs[lastIdx].airway.startsWith('STAR:')) {
      arrHoIdx = Math.max(0, lastIdx - 1);
      arrSource = `进场走廊口 (${legs[lastIdx].airway})`;
    } else {
      let foundIdx = -1;
      for (let i = lastIdx - 1; i >= 0; i--) {
        if (distNm(arrAp.lat, arrAp.lon, legs[i].to.lat, legs[i].to.lon) >= 25) {
          foundIdx = i;
          break;
        }
      }
      arrHoIdx = foundIdx >= 0 ? foundIdx : Math.max(0, lastIdx - 1);
      arrSource = '进场终端区交接点 (TMA外推)';
    }

    const arrFix = legs[arrHoIdx].to;
    const lastAccStr = ofpRows[arrHoIdx]?.sector || '区域管制';
    const arrAppStr = formatAppUnit(arrAp);

    arrHandover = {
      type: 'ARR',
      rowIdx: arrHoIdx,
      fixId: arrFix.id,
      lat: arrFix.lat,
      lon: arrFix.lon,
      distFromApNm: Math.round(distNm(arrAp.lat, arrAp.lon, arrFix.lat, arrFix.lon)),
      fromUnit: lastAccStr,
      toUnit: arrAppStr,
      etoMin: ofpRows[arrHoIdx].cumMin,
      efobKg: ofpRows[arrHoIdx].efobKg,
      source: arrSource,
    };

    // Tag OFP rows & reflect APP control inside terminal segments
    for (let i = 0; i < depHoIdx; i++) {
      ofpRows[i].sector = depAppStr;
    }
    ofpRows[depHoIdx].handover = 'DEP';
    ofpRows[depHoIdx].sector = `${depAppStr} → ${firstAccStr}`;

    ofpRows[arrHoIdx].handover = ofpRows[arrHoIdx].handover === 'DEP' ? 'BOTH' : 'ARR';
    ofpRows[arrHoIdx].sector = `${lastAccStr} → ${arrAppStr}`;

    for (let i = arrHoIdx + 1; i < ofpRows.length; i++) {
      ofpRows[i].sector = arrAppStr;
    }
  }

  return {
    legs,
    atcRoute: buildAtcRouteString(legs, depRwy, arrRwy),
    handovers: {
      dep: depHandover,
      arr: arrHandover,
    },
    totalDistNm: Math.round(totalDistNm),
    totalDistKm: Math.round(totalDistNm * 1.852),
    cruiseLevel: bestPlan.cruiseLevel,
    machLabel: bestPlan.perf.machLabel,
    cruiseTasKt: bestPlan.perf.cruiseTasKt,
    avgGsKt: bestPlan.avgGsKt,
    avgHeadwindKt: bestPlan.avgHeadwindKt,
    avgTempC: bestPlan.avgTempC ?? -50,
    avgIsaDevC: bestPlan.avgIsaDevC ?? isaDev,
    using3dWind: Boolean(windField3D?.samples?.length),
    tripMin: bestPlan.tripMin,
    tripFuelKg: bestPlan.tripFuelKg,
    taxiFuelKg,
    contFuelKg,
    altFuelKg,
    altMin: altCalc.min,
    altDistNm: Math.round(altDist),
    finalReserveKg,
    blockFuelKg,
    zfwKg,
    towKg,
    lwKg,
    cost: bestPlan.cost,
    warnings,
    ofpRows,
  };
}

/**
 * Filter candidate alternate airports: exclude joint civil-military (if enabled)
 * and enforce aircraft minimum runway length.
 */
function isSuitableAlternate(ap, excludeJointMilitary, minRunwayM) {
  if (excludeJointMilitary && ap.jointMilitary) return false;
  if (ap.maxRunwayM && ap.maxRunwayM > 0 && ap.maxRunwayM < minRunwayM) return false;
  return true;
}

/**
 * Recommend Top 3 Takeoff, Enroute, and Destination Alternates (pure civil by default)
 */
export function recommendAllAlternates({
  allAirports,
  depAp,
  arrAp,
  legs,
  aircraftId,
  c919Fcom,
  lwKg,
  excludeJointMilitary = true,
}) {
  const profile = AIRCRAFT_PROFILES[aircraftId] || AIRCRAFT_PROFILES.C919;
  const minRwy = profile.minRunwayM || 2200;

  const eligible = allAirports.filter(
    (ap) =>
      ap.icao !== depAp.icao &&
      ap.icao !== arrAp.icao &&
      isSuitableAlternate(ap, excludeJointMilitary, minRwy)
  );

  // 1. Takeoff Alternates (within 30..280 NM of departure — CCAR-121 1-hour OEI radius)
  const takeoffAlts = eligible
    .map((ap) => ({ ...ap, distNm: Math.round(distNm(depAp.lat, depAp.lon, ap.lat, ap.lon)) }))
    .filter((ap) => ap.distNm >= 25 && ap.distNm <= 280)
    .sort((a, b) => a.distNm - b.distNm)
    .slice(0, 3)
    .map((ap) => {
      const calc = calcAlternateFuel(aircraftId, c919Fcom, ap.distNm, lwKg);
      return { ...ap, altFuelKg: calc.fuelKg, altMin: calc.min };
    });

  // 2. Enroute Alternates (closest pure-civil airports near the middle 30%-70% of the route)
  const midPts = [];
  if (legs && legs.length >= 2) {
    const startIdx = Math.max(0, Math.floor(legs.length * 0.3));
    const endIdx = Math.min(legs.length - 1, Math.ceil(legs.length * 0.7));
    for (let i = startIdx; i <= endIdx; i++) {
      midPts.push(legs[i].to);
    }
  } else {
    midPts.push({ lat: (depAp.lat + arrAp.lat) / 2, lon: (depAp.lon + arrAp.lon) / 2 });
  }

  const enrouteAlts = eligible
    .map((ap) => {
      let minD = Infinity;
      let nearestPt = midPts[0];
      for (const mp of midPts) {
        const d = distNm(mp.lat, mp.lon, ap.lat, ap.lon);
        if (d < minD) {
          minD = d;
          nearestPt = mp;
        }
      }
      return {
        ...ap,
        distNm: Math.round(minD),
        anchorLat: nearestPt.lat,
        anchorLon: nearestPt.lon,
        anchorId: nearestPt.id || 'MID',
      };
    })
    .filter(
      (ap) =>
        ap.distNm <= 150 &&
        distNm(depAp.lat, depAp.lon, ap.lat, ap.lon) >= 80 &&
        distNm(arrAp.lat, arrAp.lon, ap.lat, ap.lon) >= 80
    )
    .sort((a, b) => a.distNm - b.distNm)
    .slice(0, 3);

  // 3. Destination Alternates (within 30..260 NM of arrival)
  const destAlts = eligible
    .map((ap) => ({ ...ap, distNm: Math.round(distNm(arrAp.lat, arrAp.lon, ap.lat, ap.lon)) }))
    .filter((ap) => ap.distNm >= 25 && ap.distNm <= 260)
    .sort((a, b) => a.distNm - b.distNm)
    .slice(0, 3)
    .map((ap) => {
      const calc = calcAlternateFuel(aircraftId, c919Fcom, ap.distNm, lwKg);
      return { ...ap, altFuelKg: calc.fuelKg, altMin: calc.min };
    });

  return { takeoffAlts, enrouteAlts, destAlts };
}
