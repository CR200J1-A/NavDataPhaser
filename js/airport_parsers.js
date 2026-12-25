/**
 * Extended CAAC NAIP Parsers:
 *  - 0P-1/2/3: Aircraft Parking / Stand Coordinates (停机位坐标表)
 *  - 0C-01..24: ARINC 424 Procedure Coding Tables (SID / STAR / IAP 编码表)
 *  - AD 2.12 + AD 2.19: Runway Geometry (跑道物理特征与精确几何多边形)
 *  - 2A-1 / 2P-1: Automatic Least-Squares Georeferencing (机场图/停机位置图配准)
 */

import { parseCoordPair, parseSingleCoord } from './parser.js';

const R_EARTH = 6378137; // WGS-84 equatorial radius (m) for Web Mercator

export function latLonToMercator(lat, lon) {
  const x = (lon * Math.PI * R_EARTH) / 180;
  const y = Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) * R_EARTH;
  return { x, y };
}

export function mercatorToLatLon(x, y) {
  const lon = (x / R_EARTH) * (180 / Math.PI);
  const lat = (2 * Math.atan(Math.exp(y / R_EARTH)) - Math.PI / 2) * (180 / Math.PI);
  return { lat, lon };
}

/**
 * Move a WGS-84 point by distance (meters) along true bearing (degrees).
 */
export function destinationPoint(lat, lon, bearingDeg, distMeters) {
  const R = 6371008.8;
  const δ = distMeters / R;
  const θ = (bearingDeg * Math.PI) / 180;
  const φ1 = (lat * Math.PI) / 180;
  const λ1 = (lon * Math.PI) / 180;

  const φ2 = Math.asin(
    Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ)
  );
  const λ2 =
    λ1 +
    Math.atan2(
      Math.sin(θ) * Math.sin(δ) * Math.cos(φ1),
      Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2)
    );

  return {
    lat: Number(((φ2 * 180) / Math.PI).toFixed(7)),
    lon: Number(((λ2 * 180) / Math.PI).toFixed(7)),
  };
}

export function initialBearing(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const φ1 = toRad(lat1);
  const φ2 = toRad(lat2);
  const Δλ = toRad(lon2 - lon1);
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/**
 * 1. Parse 0P-1/2/3 Aircraft Stand Coordinates (停机位坐标表)
 */
export async function parseStandsFromPdfDoc(pdfDoc, fileName = '0P.pdf') {
  const stands = [];
  let chartNo = '';
  let icao = '';

  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const tc = await page.getTextContent();
    const items = tc.items
      .filter((i) => i.str && i.str.trim())
      .map((i) => ({
        str: i.str.trim(),
        x: i.transform[4],
        y: i.transform[5],
      }));

    if (pageNum === 1) {
      const joined = items.map((i) => i.str).join(' ');
      const mIcao = joined.match(/\b([A-Z]{4})\/[A-Z]{3}\b/);
      if (mIcao) icao = mIcao[1];
      const mChart = items.find((i) => /^0P-\d+$/i.test(i.str));
      if (mChart) chartNo = mChart.str.toUpperCase();
    }

    // Also detect inline stand coordinate lines on Airport / Parking Charts
    // (e.g. "1.N43¡ã25'32.8\"E112¡ã05'51." or "1.N29°20'40.6\"E120°01'45.6\"") anywhere on the page!
    const rowBuckets = [];
    for (const it of [...items].sort((a, b) => b.y - a.y || a.x - b.x)) {
      const last = rowBuckets[rowBuckets.length - 1];
      if (!last || Math.abs(last.y - it.y) > 3.5) {
        rowBuckets.push({ y: it.y, items: [it] });
      } else {
        last.items.push(it);
      }
    }
    for (const rb of rowBuckets) {
      // Split into contiguous x-clusters so adjacent columns on the same y don't merge
      rb.items.sort((a, b) => a.x - b.x);
      const clusters = [];
      for (const it of rb.items) {
        const lastC = clusters[clusters.length - 1];
        if (!lastC || it.x - lastC.maxX > 28) {
          clusters.push({ items: [it], maxX: it.x + Math.max(8, it.str.length * 4) });
        } else {
          lastC.items.push(it);
          lastC.maxX = Math.max(lastC.maxX, it.x + Math.max(8, it.str.length * 4));
        }
      }
      for (const cl of clusters) {
        const lineStr = cl.items.map((i) => i.str).join(' ').trim();
        const inlineMatch = lineStr.match(/^([A-Z]?\d{1,3}[A-Z]?)[.\s]+([NS]\s*\d.*)$/i)
          || lineStr.match(/^([A-Z]?\d{1,3}[A-Z]?)\.([NS]\d.*)$/i);
        if (inlineMatch) {
          let cleanedCoord = inlineMatch[2]
            .replace(/''/g, '"')
            .replace(/\.\s*$/, '.0"');
          if (!cleanedCoord.endsWith('"') && /\d$/.test(cleanedCoord)) cleanedCoord += '"';
          const parsed = parseCoordPair(cleanedCoord);
          if (parsed) {
            stands.push({
              id: inlineMatch[1].toUpperCase(),
              lat: parsed.lat,
              lon: parsed.lon,
              coordCompact: parsed.coordCompact,
              sourceFile: fileName,
              chartNo: chartNo || '2',
              airport: icao,
            });
          }
        }
      }
    }

    // Detect two-line wrapped stand coordinates (e.g. ZYTN-2 / ZYMD-2 / ZSWF-2:
    //   line 1: "3.N42¡ã03'09.7\"" at (x, y)
    //   line 2: "E125¡ã44'29.4"    at (~x, y-9)
    // )
    const standIdPrefixItems = items.filter((i) => /^[A-Z]?\d{1,3}[A-Z]?\.?$/i.test(i.str) && !/^\d{4}$/.test(i.str));
    for (let idx = 0; idx < items.length; idx++) {
      const it = items[idx];
      const latInline = it.str.match(/^(?:([A-Z]?\d{1,3}[A-Z]?)[.\s]*)?([NS]\d{1,2}(?:¡ã|°)\d{1,2}'\d{1,2}(?:\.\d+)?(?:"|''|')?)$/i);
      if (!latInline) continue;
      const lonIt = items.find((o) =>
        o !== it &&
        Math.abs(o.x - it.x) < 35 &&
        it.y - o.y >= 4 && it.y - o.y <= 18 &&
        /^[EW]\d{2,3}(?:¡ã|°)\d{1,2}'\d{1,2}(?:\.\d+)?(?:"|''|'|\.)?$/i.test(o.str)
      );
      if (!lonIt) continue;
      let sid = (latInline[1] || '').toUpperCase();
      if (!sid) {
        const leftId = standIdPrefixItems
          .filter((o) => Math.abs(o.y - it.y) <= 5 && it.x - o.x > 0 && it.x - o.x < 55)
          .sort((a, b) => (it.x - a.x) - (it.x - b.x))[0];
        if (leftId) sid = leftId.str.replace(/\.$/, '').toUpperCase();
      }
      if (!sid) continue;
      const latPart = latInline[2].replace(/''$/, '"').replace(/'$/, '"');
      let lonPart = lonIt.str.replace(/''/g, '"').replace(/'$/, '"').replace(/\.\s*$/, '.0"');
      if (!lonPart.endsWith('"') && /\d$/.test(lonPart)) lonPart += '"';
      const parsed = parseCoordPair(`${latPart}${lonPart}`);
      if (parsed) {
        stands.push({
          id: sid,
          lat: parsed.lat,
          lon: parsed.lon,
          coordCompact: parsed.coordCompact,
          sourceFile: fileName,
          chartNo: chartNo || '2',
          airport: icao,
        });
      }
    }

    const coordItems = [];
    const idItems = [];

    for (const it of items) {
      const parsed = parseCoordPair(it.str);
      if (parsed) {
        coordItems.push({ ...it, parsed });
      } else if (
        /^[A-Z0-9]{1,6}$/i.test(it.str) &&
        !/^\d{4}$/.test(it.str) &&
        !/^CAAC$/i.test(it.str) &&
        !/^0P-\d+$/i.test(it.str)
      ) {
        idItems.push(it);
      }
    }

    const used = new Set();
    for (const c of coordItems) {
      let best = null;
      let bestScore = Infinity;
      for (let idx = 0; idx < idItems.length; idx++) {
        if (used.has(idx)) continue;
        const idIt = idItems[idx];
        const dy = Math.abs(idIt.y - c.y);
        const dx = c.x - idIt.x;
        if (dy <= 5.0 && dx > 5 && dx < 120) {
          const score = dy * 10 + dx;
          if (score < bestScore) {
            bestScore = score;
            best = { idx, item: idIt };
          }
        }
      }
      if (best) {
        used.add(best.idx);
        stands.push({
          id: best.item.str.toUpperCase(),
          lat: c.parsed.lat,
          lon: c.parsed.lon,
          coordCompact: c.parsed.coordCompact,
          sourceFile: fileName,
          chartNo,
          airport: icao,
        });
      }
    }
  }

  return {
    docType: '0P',
    meta: { fileName, docType: '0P', icao, chartNo },
    stands,
  };
}

/**
 * 2. Parse AD 2.12 Runway Physical Characteristics & Compute Exact WGS-84 Polygons
 */
export async function parseRunwaysFromPdfDoc(pdfDoc, ad219Navaids = [], fileName = 'airport.pdf', waypoints = []) {
  const rwyEnds = [];
  let inSection = false;
  let icao = '';

  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const tc = await page.getTextContent();
    const items = tc.items
      .filter((i) => i.str && i.str.trim())
      .map((i) => ({ str: i.str.trim(), x: i.transform[4], y: i.transform[5] }));

    const full = items.map((i) => i.str).join(' ');
    if (!inSection) {
      const m = full.match(/([A-Z]{4})\s+AD\s*2\.12/);
      if (!m) continue;
      inSection = true;
      icao = m[1];
    }

    const ad213 = items.find((i) => /AD\s*2\.13/.test(i.str));
    const minY = ad213 ? ad213.y + 5 : 70;
    const ad212Title = items.find((i) => /AD\s*2\.12/.test(i.str));
    const maxY = ad212Title ? ad212Title.y - 20 : 730;

    // Runway designators sit in column 1 (x ≈ 50..95)
    const desigItems = items
      .filter((i) => i.x >= 45 && i.x <= 100 && i.y < maxY && i.y > minY && /^\d{2}[LRC]?$/.test(i.str))
      .sort((a, b) => b.y - a.y);

    for (const dIt of desigItems) {
      const band = items.filter((i) => Math.abs(i.y - dIt.y) <= 28 && i.x > 95);
      const bandText = band.map((i) => i.str).join(' ');
      const trueMatch = bandText.match(/(\d{2,3}(?:\.\d+)?)°\s*GEO/i);
      const magMatch = bandText.match(/(\d{2,3}(?:\.\d+)?)°\s*MAG/i);
      const dimMatch = bandText.match(/(\d{3,4})\s*[×xX]\s*(\d{2,3})/);
      const thrElevMatch = bandText.match(/THR\s*(\d+(?:\.\d+)?m)/i);

      // Check if AD 2.12 Col 5 has direct threshold coordinates
      const latIt = band.find((i) => i.x > 280 && i.x < 410 && /^[NS]\d{6}(?:\.\d+)?$/i.test(i.str));
      const lonIt = band.find((i) => i.x > 280 && i.x < 410 && /^[EW]\d{7}(?:\.\d+)?$/i.test(i.str));
      let thrCoord = null;
      if (latIt && lonIt) {
        const la = parseSingleCoord(latIt.str);
        const lo = parseSingleCoord(lonIt.str);
        if (la && lo) thrCoord = { lat: Number(la.value.toFixed(7)), lon: Number(lo.value.toFixed(7)) };
      }

      rwyEnds.push({
        designator: dIt.str,
        trueBrg: trueMatch ? parseFloat(trueMatch[1]) : null,
        magBrg: magMatch ? parseFloat(magMatch[1]) : null,
        lengthM: dimMatch ? parseInt(dimMatch[1], 10) : 3600,
        widthM: dimMatch ? parseInt(dimMatch[2], 10) : 45,
        thrElev: thrElevMatch ? thrElevMatch[1] : '',
        thrCoord,
      });
    }

    if (ad213) break;
  }

  // Pair opposite runway ends (e.g. 05L & 23R -> diff of 18, L<->R)
  const used = new Set();
  const runways = [];

  const oppositeDesig = (desig) => {
    const m = desig.match(/^(\d{2})([LRC]?)$/);
    if (!m) return '';
    let num = parseInt(m[1], 10);
    num = num <= 18 ? num + 18 : num - 18;
    const side = m[2] === 'L' ? 'R' : m[2] === 'R' ? 'L' : m[2];
    return `${String(num).padStart(2, '0')}${side}`;
  };

  const findLoc = (desig) =>
    ad219Navaids.find(
      (n) =>
        n.category === 'ils' &&
        new RegExp(`\\bLOC\\s+${desig}\\b`, 'i').test(n.navaidType || n.id)
    );

  const extractOffsetM = (loc) => {
    const txt = `${loc?.positionText || ''} ${loc?.remarks || ''}`;
    const m = txt.match(/(\d{2,3})\s*m/i);
    return m ? parseInt(m[1], 10) : 280;
  };

  for (const endA of rwyEnds) {
    if (used.has(endA.designator)) continue;
    const oppName = oppositeDesig(endA.designator);
    const endB = rwyEnds.find((e) => e.designator === oppName);
    if (!endB) continue;

    used.add(endA.designator);
    used.add(endB.designator);

    let thrA = endA.thrCoord;
    let thrB = endB.thrCoord;

    // If AD 2.12 has no threshold coords, reconstruct exact thresholds from AD 2.19 LOC antenna(s)
    if (!thrA || !thrB) {
      const locA = findLoc(endA.designator); // LOC A sits past endB (far end of A)
      const locB = findLoc(endB.designator); // LOC B sits past endA (far end of B)
      if (locA && locB) {
        const brgAB = initialBearing(locB.lat, locB.lon, locA.lat, locA.lon);
        const brgBA = initialBearing(locA.lat, locA.lon, locB.lat, locB.lon);
        const offB = extractOffsetM(locB);
        const offA = extractOffsetM(locA);
        thrA = destinationPoint(locB.lat, locB.lon, brgAB, offB);
        thrB = destinationPoint(locA.lat, locA.lon, brgBA, offA);
      } else if (locA && endA.trueBrg != null) {
        // Single-ILS runway (e.g. ZSYW RWY 02/20 with LOC 02 only)
        const revBrg = (endA.trueBrg + 180) % 360;
        const offA = extractOffsetM(locA);
        thrB = destinationPoint(locA.lat, locA.lon, revBrg, offA);
        thrA = destinationPoint(thrB.lat, thrB.lon, revBrg, endA.lengthM || 3000);
      } else if (locB && endB.trueBrg != null) {
        const revBrg = (endB.trueBrg + 180) % 360;
        const offB = extractOffsetM(locB);
        thrA = destinationPoint(locB.lat, locB.lon, revBrg, offB);
        thrB = destinationPoint(thrA.lat, thrA.lon, revBrg, endB.lengthM || 3000);
      }
    }

    // Fallback: if AD 2.12 has no threshold coords and AD 2.19 has no LOC (e.g. RNP AR-only airport like ZUNZ),
    // look up RW<desig> (e.g. RW05, RW23) directly in the extracted waypoints!
    if ((!thrA || !thrB) && waypoints.length > 0) {
      const wpA = waypoints.find((w) => w.id.toUpperCase() === `RW${endA.designator.toUpperCase()}`);
      const wpB = waypoints.find((w) => w.id.toUpperCase() === `RW${endB.designator.toUpperCase()}`);
      if (wpA && !thrA) thrA = { lat: wpA.lat, lon: wpA.lon };
      if (wpB && !thrB) thrB = { lat: wpB.lat, lon: wpB.lon };
    }

    if (thrA && thrB) {
      const brg = initialBearing(thrA.lat, thrA.lon, thrB.lat, thrB.lon);
      const halfW = (endA.widthM || 45) / 2;
      const c1 = destinationPoint(thrA.lat, thrA.lon, (brg - 90 + 360) % 360, halfW);
      const c2 = destinationPoint(thrA.lat, thrA.lon, (brg + 90) % 360, halfW);
      const c3 = destinationPoint(thrB.lat, thrB.lon, (brg + 90) % 360, halfW);
      const c4 = destinationPoint(thrB.lat, thrB.lon, (brg - 90 + 360) % 360, halfW);

      runways.push({
        id: `${endA.designator}/${endB.designator}`,
        endA: { ...endA, lat: thrA.lat, lon: thrA.lon },
        endB: { ...endB, lat: thrB.lat, lon: thrB.lon },
        lengthM: endA.lengthM,
        widthM: endA.widthM,
        trueBrg: endA.trueBrg || Number(brg.toFixed(2)),
        polygon: [
          [c1.lat, c1.lon],
          [c2.lat, c2.lon],
          [c3.lat, c3.lon],
          [c4.lat, c4.lon],
        ],
        airport: icao,
        sourceFile: fileName,
      });
    }
  }

  return runways;
}

/**
 * 3. Parse 0C-01..24 ARINC 424 Procedure Coding Tables (SID / STAR / IAP)
 */
export async function parseProceduresFrom0CPdfDoc(pdfDoc, fileName = '0C.pdf') {
  const procedures = [];
  let chartNo = '';
  let icao = '';

  const PATH_TERMS = new Set([
    'IF', 'TF', 'CF', 'DF', 'FA', 'FC', 'FD', 'FM', 'CA', 'CD', 'CI', 'CR',
    'RF', 'AF', 'VA', 'VD', 'VI', 'VM', 'VR', 'PI', 'HA', 'HF', 'HM',
  ]);

  // Default column boundaries for CAAC 0C coding table
  const colBounds = [35, 95, 160, 212, 272, 325, 385, 442, 498, 570];

  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const rawItems = tc.items
      .filter((i) => i.str && i.str.trim())
      .map((i) => ({
        str: i.str.trim(),
        x: i.transform[4],
        y: i.transform[5],
      }));

    if (pageNum === 1) {
      const joined = rawItems.map((i) => i.str).join(' ');
      const mIcao = joined.match(/\b([A-Z]{4})(?:\/[A-Z]{3}|-\d+[A-Z0-9]*)\b/);
      if (mIcao) icao = mIcao[1];
      const mChart = rawItems.find((i) => /^(0C-\d+|[A-Z]{4}-\d+[A-Z0-9]*)$/i.test(i.str));
      if (mChart) chartNo = mChart.str.replace(/^[A-Z]{4}-/i, '').toUpperCase();
      if (!icao || !chartNo) {
        const mf = String(fileName || '').match(/^([A-Z]{4})-([A-Z0-9-]+)\.pdf$/i);
        if (mf) {
          if (!icao) icao = mf[1].toUpperCase();
          if (!chartNo) chartNo = mf[2].toUpperCase();
        }
      }
    }

    // Dynamically detect header row & column boundaries (supports A4 0C, old A5 4F..4J, and 8-col RNP AR 4G01..08!)
    const hdrPath = rawItems.find((i) => /^航径/.test(i.str));
    const hdrFix = rawItems.find((i) => /^定位点/.test(i.str));
    const hdrFly = rawItems.find((i) => i.str === '是否');
    const hdrCrs = rawItems.find((i) => /^磁航向/.test(i.str));
    const hdrTurn = rawItems.find((i) => /^转弯/.test(i.str));
    const hdrAlt = rawItems.find((i) => /^高度/.test(i.str));
    const hdrSpd = rawItems.find((i) => /^速度/.test(i.str));
    const hdrVpa = rawItems.find((i) => /VPA/i.test(i.str));
    const hdrNav = rawItems.find((i) => /^导航/.test(i.str));

    // Detect altitude unit (ft vs m)
    const isAltFt = rawItems.some((i) => i.y > vp.height - 90 && /\(ft\)/i.test(i.str));
    const hasVpaCol = Boolean(hdrVpa);

    let pageColBounds = colBounds;
    let tableTopY = vp.height - 60;

    if (hdrPath && hdrFix && hdrCrs && hdrAlt && hdrNav) {
      const xs = hasVpaCol
        ? [
            hdrPath.x,
            hdrFix.x,
            hdrFly ? hdrFly.x : (hdrFix.x + hdrCrs.x) / 2,
            hdrCrs.x,
            hdrTurn ? hdrTurn.x : (hdrCrs.x + hdrAlt.x) / 2,
            hdrAlt.x,
            hdrSpd ? hdrSpd.x : (hdrAlt.x + hdrVpa.x) / 2,
            hdrVpa.x,
            hdrNav.x,
          ]
        : [
            hdrPath.x,
            hdrFix.x,
            hdrFly ? hdrFly.x : (hdrFix.x + hdrCrs.x) / 2,
            hdrCrs.x,
            hdrTurn ? hdrTurn.x : (hdrCrs.x + hdrAlt.x) / 2,
            hdrAlt.x,
            hdrSpd ? hdrSpd.x : (hdrAlt.x + hdrNav.x) / 2,
            hdrNav.x,
          ];
      pageColBounds = [24];
      for (let k = 0; k < xs.length - 1; k++) {
        pageColBounds.push((xs[k] + xs[k + 1]) / 2);
      }
      pageColBounds.push(vp.width - 10);
      tableTopY = hdrPath.y - 18;
    }

    // Filter to table body area (below header, above footer, excluding left watermark)
    const body = rawItems.filter(
      (i) =>
        i.y < tableTopY &&
        i.y > 42 &&
        i.x >= pageColBounds[0] &&
        !/^(仅|限|紧|急|情|况|使|用)$/.test(i.str)
    );

    // Group items into horizontal rows (y within 4.5pt)
    const sorted = [...body].sort((a, b) => b.y - a.y || a.x - b.x);
    const rows = [];
    for (const it of sorted) {
      const last = rows[rows.length - 1];
      if (!last || Math.abs(last.y - it.y) > 4.5) {
        rows.push({ y: it.y, items: [it] });
      } else {
        last.items.push(it);
      }
    }

    let currentProc = null;

    for (const row of rows) {
      row.items.sort((a, b) => a.x - b.x);
      const rowText = row.items.map((i) => i.str).join(' ').trim();

      // Ignore sub-section banners inside multi-runway SID/STAR tables (e.g. "RWY16L跑道过渡", "公共段"),
      // EXCEPT explicit 4Z-style headers that carry "离场跑道过渡" / "进场跑道过渡" when no proc is open yet.
      if (/^(?:公共段|航路过渡|跑道过渡)/.test(rowText) || (/跑道过渡|公共段|航路过渡/.test(rowText) && !/^RWY\s*\d{2}[LRC/]*\s*(?:离场|进场)跑道过渡/i.test(rowText))) {
        continue;
      }

      // Detect procedure header banner (e.g. "RWY05L 离场TEBI9W", "RWY06L/06R 离场WJC9Z")
      if (/^RWY\s*\d{2}/i.test(rowText) || /离场|进场|进近|复飞|等待/.test(rowText)) {
        if (/^修改/.test(rowText)) continue;

        const rwyMatch = rowText.match(/RWY\s*([0-9LRC/]+)/i);
        const runway = rwyMatch ? rwyMatch[1].toUpperCase() : '';

        let type = 'IAP';
        if (/离场/.test(rowText)) type = 'SID';
        else if (/进场/.test(rowText)) type = 'STAR';
        else if (/进近|复飞|ILS|RNAV|VOR|RNP/i.test(rowText)) type = 'IAP';
        else if (/等待/.test(rowText)) type = 'HOLD';

        let name = rowText
          .replace(/^RWY\s*[0-9LRC/]+\s*/i, '')
          .replace(/^(离场|进场|进近过渡|进近|复飞等待|复飞)\s*/, '')
          .trim();
        if (!name) name = rowText;

        currentProc = {
          id: `${chartNo || fileName}::${procedures.length + 1}::${runway}_${type}_${name}`,
          runway,
          type,
          name,
          title: rowText,
          chartNo,
          sourceFile: fileName,
          airport: icao,
          legs: [],
        };
        procedures.push(currentProc);
        continue;
      }

      // Check if this row starts with a valid ARINC 424 Path Terminator in Col 1
      // Supports both standard "TF"/"DF" and RNP AR curved leg "RF[LZC01, 6]"!
      const col1Items = row.items.filter((i) => i.x >= pageColBounds[0] && i.x < pageColBounds[1]);
      const col1Raw = col1Items.map((i) => i.str).join('').trim();
      const rfMatch = col1Raw.match(/^RF\[([A-Z0-9]+)\s*,\s*(\d+(?:\.\d+)?)\]$/i);
      const baseTerm = rfMatch ? 'RF' : col1Raw.toUpperCase();
      if (!baseTerm || !PATH_TERMS.has(baseTerm)) continue;

      if (!currentProc) {
        currentProc = {
          id: `${chartNo || fileName}::cont`,
          runway: '',
          type: 'IAP',
          name: `${chartNo} 续页`,
          title: `${chartNo} 续页程序`,
          chartNo,
          sourceFile: fileName,
          airport: icao,
          legs: [],
          isContinuation: true,
        };
        procedures.push(currentProc);
      }

      const getColText = (colIdx) =>
        row.items
          .filter((i) => i.x >= pageColBounds[colIdx] && i.x < pageColBounds[colIdx + 1])
          .map((i) => i.str)
          .join(' ')
          .trim();

      currentProc.legs.push({
        pathTerm: baseTerm,
        arcCenter: rfMatch ? rfMatch[1].toUpperCase() : '',
        arcRadiusNm: rfMatch ? parseFloat(rfMatch[2]) : null,
        fix: getColText(1).toUpperCase().replace(/\s+/g, ''),
        flyover: getColText(2).toUpperCase() === 'Y',
        course: getColText(3).replace(/¡ã/g, '°'),
        turn: getColText(4).toUpperCase(),
        alt: getColText(5),
        altUnit: isAltFt ? 'ft' : 'm',
        speed: getColText(6),
        vpa: hasVpaCol ? getColText(7) : '',
        navSpec: hasVpaCol ? getColText(8) : getColText(7),
      });
    }
  }

  return {
    docType: '0C',
    meta: { fileName, docType: '0C', icao, chartNo },
    procedures: procedures.filter((p) => p.legs.length > 0),
  };
}

/**
 * 4. Least-Squares 2D Similarity Transform (Scale + Rotation + Translation)
 * Fits PDF (x, y) -> Web Mercator (mx, my):
 *   mx = a*x - b*y + tx
 *   my = b*x + a*y + ty
 * Uses iterative outlier rejection (RANSAC-like trimming) so stray duplicate labels
 * in legends/notes never corrupt the georeferencing fit.
 */
function solveSimilarity(pairs) {
  const n = pairs.length;
  if (n < 2) return null;

  let sx = 0, sy = 0, smx = 0, smy = 0;
  for (const p of pairs) {
    sx += p.px; sy += p.py;
    smx += p.mx; smy += p.my;
  }
  const cx = sx / n, cy = sy / n;
  const cmx = smx / n, cmy = smy / n;

  let denom = 0, numA = 0, numB = 0;
  for (const p of pairs) {
    const dx = p.px - cx;
    const dy = p.py - cy;
    const dmx = p.mx - cmx;
    const dmy = p.my - cmy;
    denom += dx * dx + dy * dy;
    numA += dx * dmx + dy * dmy;
    numB += dx * dmy - dy * dmx;
  }
  if (denom < 1e-6) return null;

  const a = numA / denom;
  const b = numB / denom;
  const tx = cmx - (a * cx - b * cy);
  const ty = cmy - (b * cx + a * cy);

  return { a, b, tx, ty };
}

function fitSimilarityRobust(pairs) {
  if (pairs.length < 2) return null;
  let active = [...pairs];
  let model = null;

  for (let iter = 0; iter < 5; iter++) {
    model = solveSimilarity(active);
    if (!model) return null;

    const errors = active.map((p) => {
      const px = model.a * p.px - model.b * p.py + model.tx;
      const py = model.b * p.px + model.a * p.py + model.ty;
      return Math.hypot(px - p.mx, py - p.my);
    });

    const sortedErr = [...errors].sort((u, v) => u - v);
    const median = sortedErr[Math.floor(sortedErr.length / 2)];
    const threshold = Math.max(median * 2.5, 45); // meters in Web Mercator

    const nextActive = active.filter((_, idx) => errors[idx] <= threshold);
    if (nextActive.length === active.length || nextActive.length < 2) break;
    active = nextActive;
  }

  const finalErrors = active.map((p) => {
    const px = model.a * p.px - model.b * p.py + model.tx;
    const py = model.b * p.px + model.a * p.py + model.ty;
    return Math.hypot(px - p.mx, py - p.my);
  });
  const rmseM = Math.sqrt(
    finalErrors.reduce((acc, e) => acc + e * e, 0) / finalErrors.length
  );

  return {
    ...model,
    inliers: active.length,
    totalCandidates: pairs.length,
    rmseM: Number(rmseM.toFixed(1)),
  };
}

/**
 * Extract exact vector runway centerline endpoints from a PDF page's operator list
 * near a rough runway axis (pA -> pB) identified from runway designator text labels.
 */
async function refineRunwayEndpointsFromVectors(page, pA, pB, rwyLengthM = 3000) {
  try {
    const ops = await page.getOperatorList();
    // Standard PDF.js OPS numeric codes (save=10, restore=11, transform=12, constructPath=91)
    let ctm = [1, 0, 0, 1, 0, 0];
    const stack = [];
    const mult = (m1, m2) => [
      m1[0] * m2[0] + m1[2] * m2[1],
      m1[1] * m2[0] + m1[3] * m2[1],
      m1[0] * m2[2] + m1[2] * m2[3],
      m1[1] * m2[2] + m1[3] * m2[3],
      m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
      m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
    ];
    const xf = (x, y) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];

    const roughDx = pB.px - pA.px;
    const roughDy = pB.py - pA.py;
    const roughLen = Math.hypot(roughDx, roughDy);
    const roughAng = ((Math.atan2(roughDx, roughDy) * 180) / Math.PI + 180) % 180;
    const midX = (pA.px + pB.px) / 2;
    const midY = (pA.py + pB.py) / 2;

    const candidates = [];

    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i];
      const args = ops.argsArray[i];
      if (fn === 10) stack.push([...ctm]);
      else if (fn === 11) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      else if (fn === 12) ctm = mult(ctm, args);
      else if (fn === 91) {
        const data = args[1] && args[1][0];
        if (!data || typeof data.length !== 'number') continue;
        let cx = 0, cy = 0, j = 0;
        while (j < data.length) {
          const op = data[j++];
          if (op === 0) { cx = data[j++]; cy = data[j++]; }
          else if (op === 1) {
            const nx = data[j++], ny = data[j++];
            const [x1, y1] = xf(cx, cy);
            const [x2, y2] = xf(nx, ny);
            const len = Math.hypot(x2 - x1, y2 - y1);
            if (len > roughLen * 0.75 && len < roughLen * 1.15) {
              const ang = ((Math.atan2(x2 - x1, y2 - y1) * 180) / Math.PI + 180) % 180;
              const angDiff = Math.min(Math.abs(ang - roughAng), 180 - Math.abs(ang - roughAng));
              const segMidX = (x1 + x2) / 2;
              const segMidY = (y1 + y2) / 2;
              if (angDiff < 6 && Math.hypot(segMidX - midX, segMidY - midY) < 40) {
                // Orient segment so (sx1, sy1) is closer to pA
                const d1 = Math.hypot(x1 - pA.px, y1 - pA.py);
                const d2 = Math.hypot(x2 - pA.px, y2 - pA.py);
                candidates.push(
                  d1 <= d2
                    ? { x1, y1, x2, y2, len }
                    : { x1: x2, y1: y2, x2: x1, y2: y1, len }
                );
              }
            }
            cx = nx; cy = ny;
          } else if (op === 2) j += 6;
          else if (op === 3) j += 4;
          else if (op === 4) {}
          else break;
        }
      }
    }

    if (candidates.length < 2) return null;

    // Sort longest first: the top 2 equal-length parallel segments are the runway strip edges (rwyLength + 120m)
    candidates.sort((u, v) => v.len - u.len);
    const s1 = candidates[0];
    const s2 = candidates.find((s, idx) => idx > 0 && Math.abs(s.len - s1.len) < 2.0 && Math.hypot(s.x1 - s1.x1, s.y1 - s1.y1) > 2);
    if (!s2) return null;

    // Centerline of the parallel pair
    let ax = (s1.x1 + s2.x1) / 2;
    let ay = (s1.y1 + s2.y1) / 2;
    let bx = (s1.x2 + s2.x2) / 2;
    let by = (s1.y2 + s2.y2) / 2;

    // If these are the strip edges (typically rwyLengthM + 120m, e.g. 3120m vs 3000m),
    // check if there's an inner runway edge segment ~96% as long and inset symmetrically to exact runway length!
    const innerRwy = candidates.find((s) => s.len < s1.len * 0.985 && s.len > s1.len * 0.90);
    if (innerRwy) {
      const stripLen = Math.hypot(bx - ax, by - ay);
      const inset = (stripLen - innerRwy.len) / 2;
      const ux = (bx - ax) / stripLen;
      const uy = (by - ay) / stripLen;
      ax += ux * inset;
      ay += uy * inset;
      bx -= ux * inset;
      by -= uy * inset;
    }

    return { ax, ay, bx, by };
  } catch {
    return null;
  }
}

/**
 * Vector-only fallback for Aerodrome Charts (2A) whose runway labels are split or drawn as paths (e.g. ZULS-2A).
 * Finds parallel runway edge pairs directly from PDF vector paths and matches them to known WGS-84 runways.
 */
async function matchRunwaysFromVectorsOnly(page, vp, runways) {
  if (!runways.length) return [];
  try {
    const opList = await page.getOperatorList();
    const mul = (m1, m2) => [
      m1[0] * m2[0] + m1[2] * m2[1],
      m1[1] * m2[0] + m1[3] * m2[1],
      m1[0] * m2[2] + m1[2] * m2[3],
      m1[1] * m2[2] + m1[3] * m2[3],
      m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
      m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
    ];
    const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

    let ctm = [1, 0, 0, 1, 0, 0];
    const stack = [];
    const segs = [];

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];
      if (fn === 10) stack.push([...ctm]);
      else if (fn === 11) { if (stack.length) ctm = stack.pop(); }
      else if (fn === 12) ctm = mul(ctm, args);
      else if (fn === 91 && args[1]?.length) {
        const arr = args[1][0];
        if (!arr) continue;
        let cx = 0, cy = 0;
        for (let j = 0; j < arr.length; ) {
          const op = arr[j++];
          if (op === 0) {
            [cx, cy] = apply(ctm, arr[j++], arr[j++]);
          } else if (op === 1) {
            const [nx, ny] = apply(ctm, arr[j++], arr[j++]);
            const len = Math.hypot(nx - cx, ny - cy);
            if (
              len > 160 &&
              len < vp.width * 0.8 &&
              cy > 140 && cy < vp.height - 60 &&
              ny > 140 && ny < vp.height - 60
            ) {
              // Canonicalize direction (left-to-right, or bottom-to-top)
              const flip = nx < cx || (Math.abs(nx - cx) < 1 && ny < cy);
              const x1 = flip ? nx : cx, y1 = flip ? ny : cy;
              const x2 = flip ? cx : nx, y2 = flip ? cy : ny;
              const ang = Math.atan2(y2 - y1, x2 - x1);
              segs.push({ x1, y1, x2, y2, len, ang, mx: (x1 + x2) / 2, my: (y1 + y2) / 2 });
            }
            cx = nx; cy = ny;
          } else if (op === 2) j += 6;
          else if (op === 3) j += 4;
          else if (op === 4) {}
          else break;
        }
      }
    }

    if (segs.length < 2) return [];

    // Cluster parallel segments into runway centerlines (equal length within 3pt, close parallel distance 2..35pt)
    segs.sort((a, b) => b.len - a.len);
    const used = new Set();
    const centerlines = [];

    for (let i = 0; i < segs.length; i++) {
      if (used.has(i)) continue;
      const s1 = segs[i];
      const group = [s1];
      used.add(i);
      for (let j = i + 1; j < segs.length; j++) {
        if (used.has(j)) continue;
        const s2 = segs[j];
        if (Math.abs(s2.len - s1.len) > 3.5) continue;
        if (Math.abs(s2.ang - s1.ang) > 0.05) continue;
        const perpDist = Math.abs((s2.mx - s1.mx) * -Math.sin(s1.ang) + (s2.my - s1.my) * Math.cos(s1.ang));
        const alongDist = Math.abs((s2.mx - s1.mx) * Math.cos(s1.ang) + (s2.my - s1.my) * Math.sin(s1.ang));
        if (perpDist >= 1.5 && perpDist <= 32 && alongDist <= 15) {
          group.push(s2);
          used.add(j);
        }
      }
      if (group.length >= 2) {
        const ax = group.reduce((s, g) => s + g.x1, 0) / group.length;
        const ay = group.reduce((s, g) => s + g.y1, 0) / group.length;
        const bx = group.reduce((s, g) => s + g.x2, 0) / group.length;
        const by = group.reduce((s, g) => s + g.y2, 0) / group.length;
        centerlines.push({
          ax, ay, bx, by,
          mx: (ax + bx) / 2,
          my: (ay + by) / 2,
          len: Math.hypot(bx - ax, by - ay),
          ang: s1.ang,
        });
      }
    }

    if (!centerlines.length) return [];

    // Deduplicate concentric strip+runway pairs (same centerline within 10pt -> keep the inner exact runway edge!)
    const deduped = [];
    for (const cl of centerlines) {
      const dupIdx = deduped.findIndex(
        (d) => Math.hypot(d.mx - cl.mx, d.my - cl.my) < 12 && Math.abs(d.ang - cl.ang) < 0.08
      );
      if (dupIdx < 0) {
        deduped.push(cl);
      } else if (cl.len < deduped[dupIdx].len && cl.len > deduped[dupIdx].len * 0.92) {
        // Inner runway edge (~96-97% of strip length) is exact TORA runway threshold-to-threshold!
        deduped[dupIdx] = cl;
      }
    }

    // Match top N centerlines to the N runways by sorting both North-to-South (or West-to-East if vertical)
    const picked = deduped.slice(0, runways.length);
    if (picked.length !== runways.length) return [];

    const isMostlyHorizontal = Math.abs(Math.cos(picked[0].ang)) >= Math.abs(Math.sin(picked[0].ang));
    const sortedCls = [...picked].sort((a, b) => (isMostlyHorizontal ? b.my - a.my : a.mx - b.mx));
    const sortedRwys = [...runways].sort((a, b) => {
      const latA = (a.endA.lat + a.endB.lat) / 2;
      const latB = (b.endA.lat + b.endB.lat) / 2;
      const lonA = (a.endA.lon + a.endB.lon) / 2;
      const lonB = (b.endA.lon + b.endB.lon) / 2;
      return isMostlyHorizontal ? latB - latA : lonA - lonB;
    });

    const pairs = [];
    for (let i = 0; i < sortedRwys.length; i++) {
      const r = sortedRwys[i];
      const cl = sortedCls[i];
      const mA = latLonToMercator(r.endA.lat, r.endA.lon);
      const mB = latLonToMercator(r.endB.lat, r.endB.lon);
      // Match endpoint orientation in North-up PDF space: dot product of PDF vector (bx-ax, by-ay) with Mercator (mB-mA)
      const dot = (cl.bx - cl.ax) * (mB.x - mA.x) + (cl.by - cl.ay) * (mB.y - mA.y);
      const pA = dot >= 0 ? { px: cl.ax, py: cl.ay } : { px: cl.bx, py: cl.by };
      const pB = dot >= 0 ? { px: cl.bx, py: cl.by } : { px: cl.ax, py: cl.ay };
      pairs.push({ label: r.endA.designator, px: pA.px, py: pA.py, mx: mA.x, my: mA.y });
      pairs.push({ label: r.endB.designator, px: pB.px, py: pB.py, mx: mB.x, my: mB.y });
    }
    return pairs;
  } catch {
    return [];
  }
}

/**
 * RANSAC 2-point consensus similarity fitter for runway control points (immune to duplicate table labels!)
 */
function fitRunwayRansac(pairs, inlierThreshM = 120) {
  if (pairs.length < 2) return null;
  let bestInliers = [];
  let bestErr = Infinity;

  for (let i = 0; i < pairs.length; i++) {
    for (let j = i + 1; j < pairs.length; j++) {
      const p1 = pairs[i], p2 = pairs[j];
      if (p1.label === p2.label) continue;
      const dpx = p2.px - p1.px, dpy = p2.py - p1.py;
      const dmx = p2.mx - p1.mx, dmy = p2.my - p1.my;
      const dp2 = dpx * dpx + dpy * dpy;
      const dm = Math.hypot(dmx, dmy);
      if (dp2 < 900 || dm < 200) continue; // need >=30pt in PDF and >=200m on ground

      const a = (dpx * dmx + dpy * dmy) / dp2;
      const b = (dpx * dmy - dpy * dmx) / dp2;
      const scale = Math.hypot(a, b);
      if (scale < 1.8 || scale > 40) continue;

      const tx = p1.mx - (a * p1.px - b * p1.py);
      const ty = p1.my - (b * p1.px + a * p1.py);

      // Collect best matching point per unique runway label within threshold
      const byLabel = new Map();
      for (const p of pairs) {
        const rx = a * p.px - b * p.py + tx - p.mx;
        const ry = b * p.px + a * p.py + ty - p.my;
        const err = Math.hypot(rx, ry);
        if (err <= inlierThreshM) {
          const prev = byLabel.get(p.label);
          if (!prev || err < prev.err) byLabel.set(p.label, { p, err });
        }
      }

      const inliers = [...byLabel.values()].map((v) => v.p);
      const sumErr = [...byLabel.values()].reduce((s, v) => s + v.err, 0);
      if (
        inliers.length > bestInliers.length ||
        (inliers.length === bestInliers.length && sumErr < bestErr)
      ) {
        bestInliers = inliers;
        bestErr = sumErr;
      }
    }
  }

  if (bestInliers.length < 2) return null;
  const fit = fitSimilarityRobust(bestInliers);
  if (!fit) return null;
  const sc = Math.hypot(fit.a, fit.b);
  if (sc < 1.8 || sc > 40 || fit.rmseM > 160) return null;
  return fit;
}

/**
 * Automatically compute georeferencing transform for a CAAC 2P-1 (Parking) or 2A-1 (Aerodrome) PDF
 * using known WGS-84 stand coordinates and runway threshold coordinates.
 */
export async function computeChartGeoref(pdfDoc, { stands = [], runways = [] }) {
  const page = await pdfDoc.getPage(1);
  const vp = page.getViewport({ scale: 1 });
  const tc = await page.getTextContent();

  const items = tc.items
    .filter((i) => i.str && i.str.trim())
    .map((i) => ({
      str: i.str.trim().toUpperCase(),
      // Center of text item in PDF user space (origin bottom-left)
      px: i.transform[4] + (i.width || 0) / 2,
      py: i.transform[5] + Math.abs(i.transform[3] || 6) / 2,
    }));

  // 1. Try matching stand labels (only when >= 15 unique stands to avoid 1-digit numbers on small airport charts)
  const standMap = new Map(stands.map((s) => [s.id.toUpperCase(), s]));
  const standPairs = [];
  if (stands.length >= 15) {
    for (const it of items) {
      const st = standMap.get(it.str);
      if (st) {
        const m = latLonToMercator(st.lat, st.lon);
        standPairs.push({ label: it.str, px: it.px, py: it.py, mx: m.x, my: m.y });
      }
    }
  }

  let standFit = null;
  if (standPairs.length >= 12) {
    const sf = fitSimilarityRobust(standPairs);
    if (sf && sf.inliers >= 4) {
      const scale = Math.hypot(sf.a, sf.b);
      const rotDeg = Math.abs((Math.atan2(sf.b, sf.a) * 180) / Math.PI);
      // Reject degenerate bogus matches (e.g. 1-digit numbers on 2A charts causing <1.5m/pt or 180° flip)
      if (scale >= 1.5 && rotDeg <= 105 && sf.rmseM <= 85) {
        standFit = sf;
      }
    }
  }

  // 2. Aerodrome Chart (2A-1 / old-format 2): match runway end labels + refine to exact vector runway edges
  let rwyFit = null;
  let usedVectorRefine = false;
  if (runways.length > 0) {
    const rwyMap = new Map();
    for (const r of runways) {
      rwyMap.set(r.endA.designator.toUpperCase(), r.endA);
      rwyMap.set(r.endB.designator.toUpperCase(), r.endB);
    }

    const rwyPairs = [];
    for (const it of items) {
      if (it.py < 100 || it.py > vp.height - 50) continue;
      const end = rwyMap.get(it.str);
      if (end) {
        const m = latLonToMercator(end.lat, end.lon);
        rwyPairs.push({ label: it.str, px: it.px, py: it.py, mx: m.x, my: m.y });
      }
    }

    const rwyPairByLabel = new Map(rwyPairs.map((p) => [p.label, p]));
    for (const r of runways) {
      const pA = rwyPairByLabel.get(r.endA.designator.toUpperCase());
      const pB = rwyPairByLabel.get(r.endB.designator.toUpperCase());
      if (pA && pB) {
        const vec = await refineRunwayEndpointsFromVectors(page, pA, pB, r.lengthM);
        if (vec) {
          pA.px = vec.ax;
          pA.py = vec.ay;
          pB.px = vec.bx;
          pB.py = vec.by;
          usedVectorRefine = true;
        } else {
          const dx = pB.px - pA.px;
          const dy = pB.py - pA.py;
          const dist = Math.hypot(dx, dy);
          if (dist > 40) {
            const inset = 11;
            pA.px += (dx / dist) * inset;
            pA.py += (dy / dist) * inset;
            pB.px -= (dx / dist) * inset;
            pB.py -= (dy / dist) * inset;
          }
        }
      }
    }

    if (rwyPairs.length >= 2) {
      rwyFit = fitRunwayRansac(rwyPairs, 120);
    }

    // If text-based runway matching failed or had high RMSE, fall back to direct PDF vector runway extraction
    if (!rwyFit || rwyFit.rmseM > 120) {
      const vecPairs = await matchRunwaysFromVectorsOnly(page, vp, runways);
      if (vecPairs.length >= 2) {
        const vecFit = fitRunwayRansac(vecPairs, 120);
        if (vecFit && (!rwyFit || vecFit.rmseM < rwyFit.rmseM)) {
          rwyFit = vecFit;
          usedVectorRefine = true;
        }
      }
    }
  }

  let fit = null;
  let method = '';
  // Prefer clean runway fit on Aerodrome charts; prefer stand fit on Parking charts (where standFit has many inliers)
  if (rwyFit && (!standFit || (rwyFit.inliers >= 4 && rwyFit.rmseM <= 80 && standFit.inliers < 40))) {
    fit = rwyFit;
    method = usedVectorRefine
      ? `矢量跑道精准配准 (${fit.inliers} 端)`
      : `跑道端控制点 (${fit.inliers} 个)`;
  } else if (standFit) {
    fit = standFit;
    method = `停机位控制点 (${fit.inliers} 个)`;
  } else if (rwyFit) {
    fit = rwyFit;
    method = usedVectorRefine
      ? `矢量跑道精准配准 (${fit.inliers} 端)`
      : `跑道端控制点 (${fit.inliers} 个)`;
  }

  if (!fit) return null;

  return {
    pdfWidth: vp.width,
    pdfHeight: vp.height,
    fit,
    method,
  };
}
