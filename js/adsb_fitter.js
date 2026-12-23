/**
 * ADS-B Track Parser & NAIP 2606 Route Fitting Engine
 * Supports:
 *  - ADS-B Exchange KML (<gx:Track> <gx:coord> & <LineString> <coordinates>)
 *  - Flightradar24 CSV / generic lat,lon CSV
 *  - GPX (<trkpt>)
 *  - FlightAware Track Log pasted text
 */

const EARTH_R_NM = 3440.065;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function haversineNm(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * DEG2RAD;
  const dLon = (lon2 - lon1) * DEG2RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * DEG2RAD) * Math.cos(lat2 * DEG2RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R_NM * Math.asin(Math.min(1, Math.sqrt(a)));
}

function bearingDeg(lat1, lon1, lat2, lon2) {
  const f1 = lat1 * DEG2RAD;
  const f2 = lat2 * DEG2RAD;
  const dl = (lon2 - lon1) * DEG2RAD;
  const y = Math.sin(dl) * Math.cos(f2);
  const x = Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl);
  return (Math.atan2(y, x) * RAD2DEG + 360) % 360;
}

function angleDiffDeg(a, b) {
  let d = ((a - b + 540) % 360) - 180;
  return Math.abs(d);
}

/**
 * Perpendicular distance (NM) from point P to segment A-B using local equirectangular projection.
 */
function pointToSegmentDistNm(pLat, pLon, aLat, aLon, bLat, bLon) {
  const cosLat = Math.cos(((aLat + bLat) * 0.5) * DEG2RAD);
  const ax = aLon * cosLat * 60;
  const ay = aLat * 60;
  const bx = bLon * cosLat * 60;
  const by = bLat * 60;
  const px = pLon * cosLat * 60;
  const py = pLat * 60;
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Parse ADS-B Exchange KML (<gx:Track> or <LineString>), GPX, CSV, or FlightAware Track Log.
 * Returns { format, callsign, points: [{ lat, lon, altFt, time }] }
 */
export function parseAdsbTrackText(rawText, fileName = '') {
  const text = String(rawText || '').trim();
  if (!text) throw new Error('轨迹内容为空');

  const lowerName = String(fileName || '').toLowerCase();
  const points = [];
  let format = 'Unknown';
  let callsign = '';

  // Try extract callsign/name from KML <name>
  const nameMatch = text.match(/<name>\s*([^<]{2,40})\s*<\/name>/i);
  if (nameMatch) callsign = nameMatch[1].trim();

  // 1. ADS-B Exchange KML <gx:Track> (<when> + <gx:coord>lon lat altMeters</gx:coord>)
  if (/<gx:coord>/i.test(text)) {
    format = 'ADS-B Exchange KML (gx:Track)';
    const whenMatches = [...text.matchAll(/<when>\s*([^<]+)\s*<\/when>/gi)].map((m) => m[1].trim());
    const coordMatches = [...text.matchAll(/<gx:coord>\s*([^\s<]+)\s+([^\s<]+)(?:\s+([^\s<]+))?\s*<\/gx:coord>/gi)];
    for (let i = 0; i < coordMatches.length; i++) {
      const lon = parseFloat(coordMatches[i][1]);
      const lat = parseFloat(coordMatches[i][2]);
      const altM = coordMatches[i][3] != null ? parseFloat(coordMatches[i][3]) : null;
      if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
        points.push({
          lat,
          lon,
          altFt: Number.isFinite(altM) ? Math.round(altM * 3.28084) : null,
          time: whenMatches[i] || '',
        });
      }
    }
  }

  // 2. Standard KML <coordinates>lon,lat,alt ...</coordinates>
  if (!points.length && /<coordinates>/i.test(text)) {
    format = 'KML (LineString)';
    const blocks = [...text.matchAll(/<coordinates>([\s\S]*?)<\/coordinates>/gi)];
    for (const blk of blocks) {
      const tokens = blk[1].trim().split(/\s+/);
      for (const tok of tokens) {
        const parts = tok.split(',');
        if (parts.length < 2) continue;
        const lon = parseFloat(parts[0]);
        const lat = parseFloat(parts[1]);
        const altM = parts[2] != null ? parseFloat(parts[2]) : null;
        if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
          points.push({
            lat,
            lon,
            altFt: Number.isFinite(altM) ? Math.round(altM * 3.28084) : null,
            time: '',
          });
        }
      }
    }
  }

  // 3. GPX <trkpt lat="..." lon="...">
  if (!points.length && /<trkpt\b/i.test(text)) {
    format = 'GPX Track';
    const trkMatches = [...text.matchAll(/<trkpt\s+[^>]*lat=["']([^"']+)["'][^>]*lon=["']([^"']+)["'][^>]*>([\s\S]*?)<\/trkpt>/gi)];
    for (const m of trkMatches) {
      const lat = parseFloat(m[1]);
      const lon = parseFloat(m[2]);
      const eleM = m[3].match(/<ele>\s*([^<]+)\s*<\/ele>/i);
      const timeM = m[3].match(/<time>\s*([^<]+)\s*<\/time>/i);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        points.push({
          lat,
          lon,
          altFt: eleM && Number.isFinite(parseFloat(eleM[1])) ? Math.round(parseFloat(eleM[1]) * 3.28084) : null,
          time: timeM ? timeM[1].trim() : '',
        });
      }
    }
  }

  // 4. GeoJSON
  if (!points.length && (text.startsWith('{') || text.startsWith('['))) {
    try {
      const j = JSON.parse(text);
      const coords =
        j?.features?.[0]?.geometry?.coordinates ||
        j?.geometry?.coordinates ||
        (Array.isArray(j) ? j : null);
      if (Array.isArray(coords) && coords.length >= 2) {
        format = 'GeoJSON / JSON';
        for (const c of coords) {
          if (Array.isArray(c) && c.length >= 2) {
            const lon = Number(c[0]);
            const lat = Number(c[1]);
            if (Number.isFinite(lat) && Number.isFinite(lon)) {
              points.push({ lat, lon, altFt: Number.isFinite(Number(c[2])) ? Math.round(Number(c[2])) : null, time: '' });
            }
          } else if (c && typeof c === 'object' && Number.isFinite(Number(c.lat)) && Number.isFinite(Number(c.lon ?? c.lng))) {
            points.push({
              lat: Number(c.lat),
              lon: Number(c.lon ?? c.lng),
              altFt: Number.isFinite(Number(c.alt ?? c.altFt)) ? Math.round(Number(c.alt ?? c.altFt)) : null,
              time: String(c.time || ''),
            });
          }
        }
      }
    } catch {
      // Fall through to CSV/text parser
    }
  }

  // 5. FlightAware Track Log / FR24 CSV / Generic CSV
  if (!points.length) {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const header = lines[0]?.toLowerCase() || '';
    const isFr24Csv = header.includes('position') && header.includes('altitude');
    const isFlightAwareLog =
      /latitude/i.test(text) && /longitude/i.test(text) && (/course/i.test(text) || /feet/i.test(text) || /facility/i.test(text) || /\b(?:cst|utc|est|edt|pst|pdt)\b/i.test(text));

    if (isFr24Csv) {
      format = 'Flightradar24 CSV';
      const cols = lines[0].split(',').map((s) => s.trim().replace(/^"|"$/g, '').toLowerCase());
      const posIdx = cols.indexOf('position');
      const altIdx = cols.indexOf('altitude');
      const csIdx = cols.indexOf('callsign');
      for (let i = 1; i < lines.length; i++) {
        // Parse quoted CSV fields
        const fields = lines[i].match(/(?:^|,)("(?:[^"]|"")*"|[^,]*)/g)?.map((f) => f.replace(/^,/, '').replace(/^"|"$/g, '')) || [];
        if (csIdx >= 0 && !callsign && fields[csIdx]) callsign = fields[csIdx].trim();
        const pos = (fields[posIdx] || '').split(',');
        if (pos.length >= 2) {
          const lat = parseFloat(pos[0]);
          const lon = parseFloat(pos[1]);
          const altFt = altIdx >= 0 ? parseFloat(fields[altIdx]) : null;
          if (Number.isFinite(lat) && Number.isFinite(lon)) {
            points.push({ lat, lon, altFt: Number.isFinite(altFt) ? Math.round(altFt) : null, time: '' });
          }
        }
      }
    } else if (isFlightAwareLog) {
      format = 'FlightAware Track Log';
      for (const line of lines) {
        // Skip header / date divider lines (do NOT match "FlightAware ADS-B" at end of data rows!)
        if (/^(?:time\b|latitude\b|reporting facility\b|date\b)/i.test(line)) continue;
        // Match lat/lon like: "31.1979  121.3363" or "31.1979\t121.3363"
        const m = line.match(/(-?\d{1,2}\.\d{3,7})[\s,\t]+(-?\d{2,3}\.\d{3,7})/);
        if (!m) continue;
        const lat = parseFloat(m[1]);
        const lon = parseFloat(m[2]);
        if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (Math.abs(lat) <= 1 && Math.abs(lon) <= 1)) continue;

        // Extract optional timestamp at start of line (e.g. "Thu 08:15:30 PM" or "08:15AM")
        const tm = line.slice(0, m.index).match(/(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+)?\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?/i);
        // Extract altitude in feet (FlightAware often uses commas like "34,100" after course° kts mph)
        const rest = line.slice(m.index + m[0].length);
        // Remove degree symbol token and extract numbers including comma-formatted integers
        const numTokens = [...rest.matchAll(/(\d{1,2},\d{3}|\d{3,5})(?!°)/g)].map((x) => Number(x[1].replace(/,/g, '')));
        // Usually [kts, mph, feet, ...] -> pick feet if >= 3 numbers, else last reasonable altitude
        let altFt = null;
        if (numTokens.length >= 3 && numTokens[2] <= 55000) altFt = numTokens[2];
        else if (numTokens.length >= 1) {
          const cand = numTokens.find((v) => v >= 1000 && v <= 55000);
          if (cand != null) altFt = cand;
        }
        points.push({ lat, lon, altFt, time: tm ? tm[0].trim() : '' });
      }
      // If FlightAware pasted in reverse chronological order (optional check: keep as-is unless user wants)
    } else {
      format = lowerName.endsWith('.csv') ? 'CSV Track' : 'Track Log 文本';
      for (const line of lines) {
        // Match China/global lat, lon pairs like "31.1979  121.3363" or "31.1979,121.3363"
        const m = line.match(/(-?\d{1,2}\.\d{3,7})[\s,\t]+(-?\d{2,3}\.\d{3,7})/);
        if (m) {
          const lat = parseFloat(m[1]);
          const lon = parseFloat(m[2]);
          if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (Math.abs(lat) > 1 || Math.abs(lon) > 1)) {
            const altM = line.slice(m.index + m[0].length).match(/\b(\d{1,2},\d{3}|\d{3,5})\b/);
            points.push({ lat, lon, altFt: altM ? Number(altM[1].replace(/,/g, '')) : null, time: '' });
          }
        }
      }
    }
  }

  if (points.length < 2) {
    throw new Error('未能从文件中解析出有效的经纬度轨迹点（请确认是 ADS-B Exchange KML / FR24 CSV / GPX / FlightAware Track Log）');
  }

  return { format, callsign, points };
}

/**
 * Downsample raw ADS-B points to ~minStepNm spacing while keeping start/end and turns.
 */
function downsampleTrack(points, minStepNm = 1.5) {
  if (points.length <= 2) return points.slice();
  const out = [points[0]];
  let cumDist = 0;
  out[0] = { ...points[0], cumNm: 0 };

  for (let i = 1; i < points.length - 1; i++) {
    const prev = out[out.length - 1];
    const d = haversineNm(prev.lat, prev.lon, points[i].lat, points[i].lon);
    if (d >= minStepNm) {
      cumDist += d;
      out.push({ ...points[i], cumNm: cumDist });
    }
  }
  const last = points[points.length - 1];
  const dLast = haversineNm(out[out.length - 1].lat, out[out.length - 1].lon, last.lat, last.lon);
  cumDist += dLast;
  out.push({ ...last, cumNm: cumDist });
  return out;
}

/**
 * Find closest point along sampled track to (lat, lon) and return { distNm, cumNm, idx }.
 */
function projectPointToTrack(lat, lon, track) {
  let bestDist = Infinity;
  let bestIdx = 0;
  for (let i = 0; i < track.length; i++) {
    const d = haversineNm(lat, lon, track[i].lat, track[i].lon);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  // Refine against adjacent segments
  let segDist = bestDist;
  if (bestIdx > 0) {
    segDist = Math.min(segDist, pointToSegmentDistNm(lat, lon, track[bestIdx - 1].lat, track[bestIdx - 1].lon, track[bestIdx].lat, track[bestIdx].lon));
  }
  if (bestIdx < track.length - 1) {
    segDist = Math.min(segDist, pointToSegmentDistNm(lat, lon, track[bestIdx].lat, track[bestIdx].lon, track[bestIdx + 1].lat, track[bestIdx + 1].lon));
  }
  return { distNm: segDist, cumNm: track[bestIdx].cumNm, idx: bestIdx };
}

/**
 * Score how closely a candidate airway segment (u -> v) follows the ADS-B track between cumU and cumV.
 */
function scoreSegmentAgainstTrack(u, v, track, idxU, idxV) {
  const i0 = Math.min(idxU, idxV);
  const i1 = Math.max(idxU, idxV);
  if (i1 <= i0) return { avgErrNm: 0, maxErrNm: 0 };
  const step = Math.max(1, Math.floor((i1 - i0) / 14));
  let sum = 0;
  let maxE = 0;
  let cnt = 0;
  for (let i = i0; i <= i1; i += step) {
    const d = pointToSegmentDistNm(track[i].lat, track[i].lon, u.lat, u.lon, v.lat, v.lon);
    sum += d;
    if (d > maxE) maxE = d;
    cnt++;
  }
  return { avgErrNm: cnt ? sum / cnt : 0, maxErrNm: maxE };
}

/**
 * Match best departure SID or arrival STAR from airport detail JSON against track head/tail.
 */
function matchTerminalProcedure(detail, trackSlice, type) {
  if (!detail?.procedures?.length || trackSlice.length < 2) return null;
  const wpMap = new Map((detail.waypoints || []).map((w) => [String(w.id).toUpperCase(), w]));
  let best = null;

  for (const proc of detail.procedures) {
    if (proc.type !== type) continue;
    const pts = [];
    for (const l of proc.legs || []) {
      if (!l.fix || l.missed) continue;
      const w = wpMap.get(String(l.fix).toUpperCase());
      if (w && Number.isFinite(w.lat) && Number.isFinite(w.lon)) pts.push(w);
    }
    if (pts.length < 2) continue;

    // Score: average distance of each procedure waypoint to the terminal track slice
    let sumDist = 0;
    let maxDist = 0;
    let matchedCount = 0;
    for (const pt of pts) {
      let minD = Infinity;
      for (let i = 0; i < trackSlice.length - 1; i++) {
        const d = pointToSegmentDistNm(pt.lat, pt.lon, trackSlice[i].lat, trackSlice[i].lon, trackSlice[i + 1].lat, trackSlice[i + 1].lon);
        if (d < minD) minD = d;
      }
      if (minD < 8) matchedCount++;
      sumDist += minD;
      if (minD > maxDist) maxDist = minD;
    }
    const avgDist = sumDist / pts.length;
    const score = avgDist - matchedCount * 0.25;
    if (avgDist < 6.0 && (!best || score < best.score)) {
      best = {
        name: proc.name,
        runway: proc.runway || '',
        title: proc.title || proc.name,
        avgDistNm: Number(avgDist.toFixed(2)),
        anchorFix: type === 'SID' ? pts[pts.length - 1].id : pts[0].id,
        score,
      };
    }
  }
  return best;
}

/**
 * Main ADS-B -> NAIP 2606 Route Fitting Engine
 */
export async function fitAdsbToNaipRoute(rawPoints, { airports, airwaysList, loadAirportDetail }) {
  const track = downsampleTrack(rawPoints, 1.8);
  const totalTrackNm = track[track.length - 1].cumNm;
  if (totalTrackNm < 5) {
    throw new Error('轨迹总长度过短（小于 5 NM），无法拟合航路');
  }

  // 1. Auto-detect departure & arrival airports (nearest within 35 NM)
  const startPt = track[0];
  const endPt = track[track.length - 1];
  let depAp = null, depDist = Infinity;
  let arrAp = null, arrDist = Infinity;
  for (const ap of airports || []) {
    if (!Number.isFinite(ap.lat) || !Number.isFinite(ap.lon)) continue;
    const d0 = haversineNm(startPt.lat, startPt.lon, ap.lat, ap.lon);
    if (d0 < depDist) { depDist = d0; depAp = ap; }
    const d1 = haversineNm(endPt.lat, endPt.lon, ap.lat, ap.lon);
    if (d1 < arrDist) { arrDist = d1; arrAp = ap; }
  }
  if (depDist > 35) depAp = null;
  if (arrDist > 35) arrAp = null;

  // 2. Build NAIP 2606 airway node & edge index
  const nodes = new Map(); // key "ID|lat3|lon3" -> { key, id, lat, lon, edges: [] }
  const nodeByIdNear = new Map(); // id -> [node]

  function getOrAddNode(id, lat, lon) {
    const cleanId = String(id || '').trim().toUpperCase();
    if (!cleanId || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const list = nodeByIdNear.get(cleanId) || [];
    for (const existing of list) {
      if (Math.abs(existing.lat - lat) < 0.05 && Math.abs(existing.lon - lon) < 0.05) {
        return existing;
      }
    }
    const node = { key: `${cleanId}@${lat.toFixed(2)},${lon.toFixed(2)}`, id: cleanId, lat, lon, edges: new Map() };
    nodes.set(node.key, node);
    list.push(node);
    nodeByIdNear.set(cleanId, list);
    return node;
  }

  // Track bounding box for fast pre-filtering
  let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
  for (const p of track) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lon < minLon) minLon = p.lon;
    if (p.lon > maxLon) maxLon = p.lon;
  }
  minLat -= 0.8; maxLat += 0.8; minLon -= 0.8; maxLon += 0.8;

  for (const aw of airwaysList || []) {
    const awCode = String(aw.c || aw.code || '').trim().toUpperCase();
    const pts = aw.p || aw.points || [];
    if (!awCode || pts.length < 2) continue;
    let prevNode = null;
    for (const pt of pts) {
      const id = Array.isArray(pt) ? pt[0] : (pt.id || pt.ident);
      const lat = Array.isArray(pt) ? Number(pt[1]) : Number(pt.lat);
      const lon = Array.isArray(pt) ? Number(pt[2]) : Number(pt.lon);
      if (lat < minLat || lat > maxLat || lon < minLon || lon > maxLon) {
        prevNode = null;
        continue;
      }
      const curNode = getOrAddNode(id, lat, lon);
      if (prevNode && curNode && prevNode.key !== curNode.key) {
        if (!prevNode.edges.has(curNode.key)) prevNode.edges.set(curNode.key, new Set());
        prevNode.edges.get(curNode.key).add(awCode);
        if (!curNode.edges.has(prevNode.key)) curNode.edges.set(prevNode.key, new Set());
        curNode.edges.get(prevNode.key).add(awCode);
      }
      prevNode = curNode;
    }
  }

  // 3. Filter candidate NAIP airway nodes within 10 NM of the ADS-B track
  const candidates = [];
  for (const node of nodes.values()) {
    const proj = projectPointToTrack(node.lat, node.lon, track);
    if (proj.distNm <= 10.0) {
      candidates.push({
        ...node,
        trackDistNm: proj.distNm,
        cumNm: proj.cumNm,
        trackIdx: proj.idx,
      });
    }
  }
  candidates.sort((a, b) => a.cumNm - b.cumNm);

  // Deduplicate same-ID candidates keeping closest to track
  const dedupCands = [];
  const seenKey = new Set();
  for (const c of candidates) {
    if (seenKey.has(c.key)) continue;
    seenKey.add(c.key);
    dedupCands.push(c);
  }

  // 4. Add virtual START & END anchors and run Viterbi / DP optimal airway sequence fitting
  const START = {
    key: '__START__',
    id: depAp ? depAp.icao : 'START',
    lat: depAp ? depAp.lat : startPt.lat,
    lon: depAp ? depAp.lon : startPt.lon,
    trackDistNm: 0,
    cumNm: 0,
    trackIdx: 0,
    edges: new Map(),
  };
  const END = {
    key: '__END__',
    id: arrAp ? arrAp.icao : 'END',
    lat: arrAp ? arrAp.lat : endPt.lat,
    lon: arrAp ? arrAp.lon : endPt.lon,
    trackDistNm: 0,
    cumNm: totalTrackNm,
    trackIdx: track.length - 1,
    edges: new Map(),
  };

  const seqNodes = [START, ...dedupCands, END];
  const N = seqNodes.length;
  const dp = new Float64Array(N).fill(Infinity);
  const prevIdx = new Int32Array(N).fill(-1);
  const prevAirway = new Array(N).fill('');
  dp[0] = 0;

  for (let i = 0; i < N; i++) {
    if (!Number.isFinite(dp[i])) continue;
    const u = seqNodes[i];

    for (let j = i + 1; j < N; j++) {
      const v = seqNodes[j];
      const dCum = v.cumNm - u.cumNm;
      if (dCum < 2 && j !== N - 1) continue;
      if (dCum > 320 && i !== 0 && j !== N - 1) break; // sorted by cumNm

      const directNm = haversineNm(u.lat, u.lon, v.lat, v.lon);
      if (directNm > dCum * 1.45 + 15) continue;

      const sharedAirways = u.edges.get(v.key);
      const isTerminalEdge = i === 0 || j === N - 1;

      if (sharedAirways && sharedAirways.size > 0) {
        const segFit = scoreSegmentAgainstTrack(u, v, track, u.trackIdx, v.trackIdx);
        if (segFit.maxErrNm > 14) continue;
        // Prefer staying on the same airway to avoid unnecessary airway switches
        let chosenAw = [...sharedAirways][0];
        let switchPenalty = 4.0;
        if (prevAirway[i] && sharedAirways.has(prevAirway[i])) {
          chosenAw = prevAirway[i];
          switchPenalty = 0;
        }
        // Low cost per NM when matching a real NAIP airway closely!
        const edgeCost =
          directNm * 0.35 +
          segFit.avgErrNm * directNm * 0.25 +
          v.trackDistNm * 1.2 +
          switchPenalty;
        if (dp[i] + edgeCost < dp[j]) {
          dp[j] = dp[i] + edgeCost;
          prevIdx[j] = i;
          prevAirway[j] = chosenAw;
        }
      } else if (isTerminalEdge || directNm <= 220) {
        // DCT shortcut or terminal connector (SID/STAR bridge)
        if (!isTerminalEdge && directNm > 180) continue;
        const segFit = scoreSegmentAgainstTrack(u, v, track, u.trackIdx, v.trackIdx);
        if (!isTerminalEdge && segFit.maxErrNm > 12) continue;
        const dctMultiplier = isTerminalEdge ? 1.05 : 1.55;
        const dctFixed = isTerminalEdge ? 8 : 28;
        const edgeCost =
          directNm * dctMultiplier +
          segFit.avgErrNm * directNm * 0.4 +
          v.trackDistNm * 1.5 +
          dctFixed;
        if (dp[i] + edgeCost < dp[j]) {
          dp[j] = dp[i] + edgeCost;
          prevIdx[j] = i;
          prevAirway[j] = isTerminalEdge ? '' : 'DCT';
        }
      }
    }
  }

  // Reconstruct optimal path
  const chain = [];
  let cur = N - 1;
  while (cur >= 0) {
    chain.push({ node: seqNodes[cur], via: prevAirway[cur] });
    cur = prevIdx[cur];
  }
  chain.reverse();

  // Build fitted waypoints & compressed ATC route string
  const fittedNodes = chain.map((c) => c.node);
  const legs = [];
  let airwayNm = 0;
  let totalFittedNm = 0;
  let errSum = 0;
  let errCount = 0;
  let maxErrNm = 0;

  for (let i = 0; i < chain.length - 1; i++) {
    const u = chain[i].node;
    const v = chain[i + 1].node;
    const via = chain[i + 1].via || 'DCT';
    const dist = haversineNm(u.lat, u.lon, v.lat, v.lon);
    totalFittedNm += dist;
    if (via && via !== 'DCT') airwayNm += dist;
    const segFit = scoreSegmentAgainstTrack(u, v, track, u.trackIdx, v.trackIdx);
    errSum += segFit.avgErrNm;
    errCount++;
    if (segFit.maxErrNm > maxErrNm) maxErrNm = segFit.maxErrNm;
    legs.push({ from: u, to: v, via, distNm: Number(dist.toFixed(1)), avgErrNm: Number(segFit.avgErrNm.toFixed(2)) });
  }

  // Compress consecutive legs on the same airway into clean ICAO ATC route string
  const enrouteTokens = [];
  let lastAw = null;
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i];
    const isFirstFromStart = leg.from.key === '__START__';
    const isLastToEnd = leg.to.key === '__END__';
    if (isFirstFromStart && isLastToEnd) continue;

    if (isFirstFromStart) {
      enrouteTokens.push(leg.to.id);
      lastAw = null;
      continue;
    }
    if (isLastToEnd) continue;

    if (leg.via && leg.via !== 'DCT') {
      if (leg.via !== lastAw) {
        if (!enrouteTokens.length || enrouteTokens[enrouteTokens.length - 1] !== leg.from.id) {
          enrouteTokens.push(leg.from.id);
        }
        enrouteTokens.push(leg.via);
        lastAw = leg.via;
      }
      // If next leg changes airway or ends, emit leg.to.id
      const nextLeg = legs[i + 1];
      if (!nextLeg || nextLeg.to.key === '__END__' || nextLeg.via !== leg.via) {
        enrouteTokens.push(leg.to.id);
      }
    } else {
      if (!enrouteTokens.length || enrouteTokens[enrouteTokens.length - 1] !== leg.from.id) {
        enrouteTokens.push(leg.from.id);
      }
      enrouteTokens.push('DCT');
      enrouteTokens.push(leg.to.id);
      lastAw = null;
    }
  }

  // 5. Match Departure SID & Arrival STAR if airport details available
  let matchedSid = null;
  let matchedStar = null;
  if (loadAirportDetail) {
    const climbSlice = track.filter((p) => p.cumNm <= Math.min(85, totalTrackNm * 0.35));
    const descentSlice = track.filter((p) => p.cumNm >= Math.max(0, totalTrackNm - Math.min(95, totalTrackNm * 0.35)));
    if (depAp) {
      try {
        const depDetail = await loadAirportDetail(depAp.icao);
        matchedSid = matchTerminalProcedure(depDetail, climbSlice, 'SID');
      } catch {}
    }
    if (arrAp) {
      try {
        const arrDetail = await loadAirportDetail(arrAp.icao);
        matchedStar = matchTerminalProcedure(arrDetail, descentSlice, 'STAR');
      } catch {}
    }
  }

  // Build final ATC route string
  const parts = [];
  if (depAp) parts.push(depAp.icao);
  if (matchedSid) parts.push(matchedSid.name);
  parts.push(...enrouteTokens);
  if (matchedStar) parts.push(matchedStar.name);
  if (arrAp) parts.push(arrAp.icao);

  const routeString = parts.join(' ');
  const avgErrNm = errCount ? errSum / errCount : 0;
  const enrouteOnlyNm = legs
    .filter((l) => l.from.key !== '__START__' && l.to.key !== '__END__')
    .reduce((s, l) => s + l.distNm, 0);
  const airwayCoveragePct = enrouteOnlyNm > 1 ? Math.min(100, Math.round((airwayNm / enrouteOnlyNm) * 100)) : 0;

  return {
    depAp,
    arrAp,
    matchedSid,
    matchedStar,
    routeString,
    enrouteRouteString: enrouteTokens.join(' '),
    trackPoints: track,
    fittedNodes,
    legs,
    stats: {
      rawPointCount: rawPoints.length,
      totalTrackNm: Math.round(totalTrackNm),
      totalFittedNm: Math.round(totalFittedNm),
      avgErrNm: Number(avgErrNm.toFixed(2)),
      maxErrNm: Number(maxErrNm.toFixed(2)),
      airwayCoveragePct,
    },
  };
}
