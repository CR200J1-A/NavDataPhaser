/**
 * Spatial PDF Waypoint & AD 2.19 Navaid Parser for CAAC NAIP Charts
 * Works in both Browser (ES Module with pdfjs-dist) and Node.js.
 */

/**
 * Normalize degree/minute/second symbols from CAAC PDF font encodings
 * (e.g. "N34¡ã03'12.3\"E109¡ã09'01.9\"" -> "N34°03'12.3\"E109°09'01.9\"")
 */
export function normalizeCoordString(str) {
  return str
    .replace(/¡ã|º|˚|◦/g, '°')
    .replace(/[′’‘]/g, "'")
    .replace(/''/g, '"')
    .replace(/[″”“,]/g, '"')
    .replace(/\s+/g, '')
    .trim();
}

/**
 * Parse a single latitude or longitude component into decimal degrees.
 * Supports:
 *  - DMS with decimal seconds: N34°03'12.3"
 *  - DMS with integer seconds: N34°12'05"
 *  - DM with decimal minutes:  N35°12.7'
 *  - Compact NAIP AD 2.19 DMS: N341549.8 / E1091448.2 / N341549 / E1091448
 *  - Decimal degrees:          N34.1234°
 */
export function parseSingleCoord(part) {
  const s = normalizeCoordString(part);

  // Format 1 & 2: DMS -> H DD°MM'SS(.s)"
  let m = s.match(/^([NSEW])(\d{1,3})°(\d{1,2})'(\d{1,2}(?:\.\d+)?)"?$/i);
  if (m) {
    const hemi = m[1].toUpperCase();
    const deg = parseFloat(m[2]);
    const min = parseFloat(m[3]);
    const sec = parseFloat(m[4]);
    let val = deg + min / 60 + sec / 3600;
    if (hemi === 'S' || hemi === 'W') val = -val;
    return {
      value: val,
      hemi,
      degStr: m[2],
      minStr: m[3],
      secStr: m[4],
      format: m[4].includes('.') ? 'DMS.d' : 'DMS',
    };
  }

  // Format 3: DM -> H DD°MM(.m)'
  m = s.match(/^([NSEW])(\d{1,3})°(\d{1,2}(?:\.\d+)?)'$/i);
  if (m) {
    const hemi = m[1].toUpperCase();
    const deg = parseFloat(m[2]);
    const min = parseFloat(m[3]);
    let val = deg + min / 60;
    if (hemi === 'S' || hemi === 'W') val = -val;
    return { value: val, hemi, format: 'DM.d' };
  }

  // Format 4: Compact NAIP AD 2.19 DMS -> NDDMMSS(.s) or EDDDMMSS(.s)
  m = s.match(/^([NS])(\d{2})(\d{2})(\d{2}(?:\.\d+)?)$/i);
  if (m) {
    const hemi = m[1].toUpperCase();
    const deg = parseFloat(m[2]);
    const min = parseFloat(m[3]);
    const sec = parseFloat(m[4]);
    let val = deg + min / 60 + sec / 3600;
    if (hemi === 'S') val = -val;
    return {
      value: val,
      hemi,
      formatted: `${hemi}${m[2]}°${m[3]}'${m[4]}"`,
      format: m[4].includes('.') ? 'DMS.d' : 'DMS',
    };
  }

  m = s.match(/^([EW])(\d{3})(\d{2})(\d{2}(?:\.\d+)?)$/i);
  if (m) {
    const hemi = m[1].toUpperCase();
    const deg = parseFloat(m[2]);
    const min = parseFloat(m[3]);
    const sec = parseFloat(m[4]);
    let val = deg + min / 60 + sec / 3600;
    if (hemi === 'W') val = -val;
    return {
      value: val,
      hemi,
      formatted: `${hemi}${m[2]}°${m[3]}'${m[4]}"`,
      format: m[4].includes('.') ? 'DMS.d' : 'DMS',
    };
  }

  // Format 5: DD -> H DD.ddd°
  m = s.match(/^([NSEW])(\d{1,3}(?:\.\d+)?)°?$/i);
  if (m) {
    const hemi = m[1].toUpperCase();
    let val = parseFloat(m[2]);
    if (hemi === 'S' || hemi === 'W') val = -val;
    return { value: val, hemi, format: 'DD' };
  }

  return null;
}

/**
 * Parse a combined aviation coordinate string (Lat + Lon).
 */
export function parseCoordPair(rawStr) {
  const norm = normalizeCoordString(rawStr);
  const pairRegex =
    /^([NS]\d{1,2}°\d{1,2}(?:'\d{1,2}(?:\.\d+)?"?|\.\d+'))([EW]\d{1,3}°\d{1,2}(?:'\d{1,2}(?:\.\d+)?"?|\.\d+'))$/i;
  const match = norm.match(pairRegex);
  if (!match) return null;

  const latObj = parseSingleCoord(match[1]);
  const lonObj = parseSingleCoord(match[2]);
  if (!latObj || !lonObj) return null;

  if (Math.abs(latObj.value) > 90 || Math.abs(lonObj.value) > 180) {
    return null;
  }

  return {
    lat: Number(latObj.value.toFixed(7)),
    lon: Number(lonObj.value.toFixed(7)),
    coordText: `${match[1]} ${match[2]}`,
    coordCompact: norm,
    format: latObj.format,
  };
}

/**
 * Classify waypoint into aviation categories based on ID and coordinate precision.
 */
export function classifyWaypoint(id, coordFormat) {
  const upper = id.toUpperCase();
  if (/^[A-Z]{2,3}$/.test(upper) || coordFormat === 'DM.d') {
    return 'navaid'; // 导航台 (VOR/DME/NDB)
  }
  if (/^[A-Z]{5}$/.test(upper)) {
    return 'enroute'; // 航路报告点 (5-letter ICAO fix)
  }
  if (/^[A-Z]{2}\d{3}[A-Z]?$/.test(upper)) {
    return 'terminal'; // 终端区航路点 (RNAV terminal fix, e.g. XY402)
  }
  return 'other'; // 其他航路点 (e.g. P398)
}

function extractChartMetadata(items, fileName) {
  const texts = items.map((i) => i.str.trim()).filter(Boolean);
  const joined = texts.join(' ');

  const airportCodeMatch = joined.match(/\b([A-Z]{4})\/([A-Z]{3})\b/);
  const chartNoMatch = texts.find((t) => /^\d+[A-Z]-\d+[A-Z]?$/i.test(t));
  const effMatch = joined.match(/EFF\s*(\d{4}-\d{1,2}-\d{1,2})/i);
  const pubDateMatch = texts.find((t) => /^\d{4}-\d{1,2}-\d{1,2}$/.test(t));

  const airportNameItem = items.find(
    (i) =>
      i.y > 700 &&
      i.x > 350 &&
      /[\u4e00-\u9fa5]/.test(i.str) &&
      !i.str.includes('航路点') &&
      !i.str.includes('紧急')
  );

  return {
    fileName,
    docType: '0W',
    icao: airportCodeMatch ? airportCodeMatch[1] : '',
    iata: airportCodeMatch ? airportCodeMatch[2] : '',
    airportName: airportNameItem ? airportNameItem.str.trim() : '',
    chartNo: chartNoMatch || '',
    effectiveDate: effMatch ? effMatch[1] : '',
    publishDate: pubDateMatch || '',
  };
}

/**
 * Extract 0W chart waypoints from a pdfjs-dist PDFDocumentProxy.
 */
export async function parseWaypointsFromPdfDoc(pdfDoc, fileName = 'chart.pdf') {
  const allWaypoints = [];
  let chartMeta = null;

  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const textContent = await page.getTextContent();

    const items = textContent.items
      .filter((item) => item.str && item.str.trim().length > 0)
      .map((item) => ({
        str: item.str.trim(),
        x: item.transform[4],
        y: item.transform[5],
        width: item.width || 0,
        height: Math.abs(item.transform[3]) || 10,
      }));

    if (pageNum === 1) {
      chartMeta = extractChartMetadata(items, fileName);
    }

    const coordItems = [];
    const candidateIdItems = [];

    for (const item of items) {
      const parsed = parseCoordPair(item.str);
      if (parsed) {
        coordItems.push({ ...item, parsed });
      } else {
        const s = item.str;
        if (
          /^[A-Z0-9][A-Z0-9_-]{1,9}$/i.test(s) &&
          !/^\d{4}-\d{1,2}-\d{1,2}$/.test(s) &&
          !/^CAAC$/i.test(s) &&
          !/^EFF/i.test(s) &&
          !/^\d+[A-Z]-\d+$/i.test(s)
        ) {
          candidateIdItems.push(item);
        }
      }
    }

    const usedIds = new Set();

    for (const cItem of coordItems) {
      let bestId = null;
      let bestScore = Infinity;

      for (let idx = 0; idx < candidateIdItems.length; idx++) {
        if (usedIds.has(idx)) continue;
        const idItem = candidateIdItems[idx];

        const dy = Math.abs(idItem.y - cItem.y);
        const dx = cItem.x - idItem.x;

        if (dy <= 5.0 && dx > 5 && dx < 120) {
          const score = dy * 10 + dx;
          if (score < bestScore) {
            bestScore = score;
            bestId = { idx, item: idItem };
          }
        }
      }

      if (bestId) {
        usedIds.add(bestId.idx);
        const id = bestId.item.str.toUpperCase();
        allWaypoints.push({
          id,
          lat: cItem.parsed.lat,
          lon: cItem.parsed.lon,
          coordText: cItem.parsed.coordText,
          coordCompact: cItem.parsed.coordCompact,
          format: cItem.parsed.format,
          category: classifyWaypoint(id, cItem.parsed.format),
          sourceFile: fileName,
          chartNo: chartMeta?.chartNo || '',
          airport: chartMeta?.icao
            ? `${chartMeta.icao}/${chartMeta.iata}`
            : '',
          airportName: chartMeta?.airportName || '',
          effectiveDate: chartMeta?.effectiveDate || '',
          page: pageNum,
        });
      }
    }
  }

  return {
    docType: '0W',
    meta: chartMeta,
    waypoints: allWaypoints,
  };
}

/**
 * Helper: join text items on a similar y-line in reading order (top-to-bottom, left-to-right).
 */
function joinColumnItems(items, lineJoin = ' ') {
  if (!items.length) return '';
  const sorted = [...items].sort((a, b) => {
    if (Math.abs(a.y - b.y) > 4) return b.y - a.y;
    return a.x - b.x;
  });

  const lines = [];
  for (const it of sorted) {
    const last = lines[lines.length - 1];
    if (!last || Math.abs(last.y - it.y) > 4) {
      lines.push({ y: it.y, parts: [it.str] });
    } else {
      last.parts.push(it.str);
    }
  }

  return lines
    .map((l) => l.parts.join(' ').replace(/\s+([：；。，、])/g, '$1').replace(/([：；。，、])\s+/g, '$1'))
    .join(lineJoin)
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parse CAAC NAIP "AD 2.19 无线电导航和着陆设施" section from an airport AD 2 PDF.
 */
export async function parseAd219FromPdfDoc(pdfDoc, fileName = 'airport.pdf') {
  let inSection = false;
  let icao = '';
  let effectiveDate = '';
  let colBounds = [40, 134, 176, 238, 282, 394, 448, 565]; // Default NAIP AD 2.19 column x-edges
  const records = [];

  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const tc = await page.getTextContent();
    const rawItems = tc.items
      .filter((it) => it.str && it.str.trim().length > 0)
      .map((it) => ({
        str: it.str.trim(),
        x: it.transform[4],
        y: it.transform[5],
      }));

    const pageText = rawItems.map((i) => i.str).join(' ');

    if (!inSection) {
      const m219 = pageText.match(/([A-Z]{4})\s+AD\s*2\.19/);
      if (!m219) continue;
      inSection = true;
      icao = m219[1];
      const effM = pageText.match(/EFF\s*(\d{4}-\d{1,2}-\d{1,2})/i);
      if (effM) effectiveDate = effM[1];
    }

    // Determine vertical bounds of the AD 2.19 table on this page
    let tableTopY = 760;
    let tableBottomY = 75;

    // On the first page of AD 2.19, start below the "AD 2.19" title & its header row ("1 2 3 4 5 6 7")
    const titleItem = rawItems.find((i) => /AD\s*2\.19/.test(i.str));
    if (titleItem) {
      tableTopY = titleItem.y - 2;
    }

    // Detect repeated table header row ("1"..."7" or "Remarks") and set tableTopY below it
    const headerNumOnes = rawItems.filter(
      (i) => i.str === '1' && i.x > 60 && i.x < 120 && i.y < tableTopY
    );
    const headerRowY = headerNumOnes.length
      ? Math.max(...headerNumOnes.map((i) => i.y))
      : null;

    if (headerRowY !== null) {
      // Confirm it has columns 2..7 on the same row
      const numsOnRow = rawItems.filter(
        (i) => /^[1-7]$/.test(i.str) && Math.abs(i.y - headerRowY) <= 3
      );
      if (numsOnRow.length >= 6) {
        tableTopY = headerRowY - 6;
        // Dynamically refine column midpoints if all 7 column numbers exist
        const byNum = {};
        numsOnRow.forEach((n) => (byNum[Number(n.str)] = n.x));
        if (byNum[1] && byNum[2] && byNum[3] && byNum[4] && byNum[5] && byNum[6] && byNum[7]) {
          colBounds = [
            40,
            (byNum[1] + byNum[2]) / 2 + 12,
            (byNum[2] + byNum[3]) / 2,
            (byNum[3] + byNum[4]) / 2 + 6,
            (byNum[4] + byNum[5]) / 2 - 14,
            (byNum[5] + byNum[6]) / 2 + 16,
            (byNum[6] + byNum[7]) / 2 - 10,
            565,
          ];
        }
      }
    } else {
      // Continuation page without "1..7" row: find "Name and type" / "VOR/ILS" / "Position" header bottom
      const headerMarkers = rawItems.filter(
        (i) =>
          i.y > 630 &&
          /^(VOR\/ILS|Position|antenna|Remarks|ID|operation|number)$/i.test(i.str)
      );
      if (headerMarkers.length >= 3) {
        tableTopY = Math.min(...headerMarkers.map((i) => i.y)) - 6;
      }
    }

    // Check if AD 2.20 starts on this page
    const ad220Item = rawItems.find((i) => /AD\s*2\.20/.test(i.str));
    if (ad220Item) {
      tableBottomY = ad220Item.y + 6;
    }

    // Filter items strictly inside table area and excluding margin watermark
    const bodyItems = rawItems.filter(
      (i) =>
        i.y < tableTopY &&
        i.y > tableBottomY &&
        i.x >= colBounds[0] &&
        i.x <= colBounds[7] &&
        !/^(仅|限|紧|急|情|况|使|用)$/.test(i.str)
    );

    // Bucket items by column (1..7)
    const getCol = (x) => {
      for (let c = 0; c < 7; c++) {
        if (x >= colBounds[c] && x < colBounds[c + 1]) return c + 1;
      }
      return 7;
    };

    const colItems = { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [], 7: [] };
    for (const it of bodyItems) {
      colItems[getCol(it.x)].push(it);
    }

    // Detect which column holds coordinates (modern NAIP = Col 5; older GA/training manuals like ZUGH = Col 4)
    const isLatStr = (s) => /^[NS]\d{6}(?:\.\d+)?$/i.test(s);
    const isLonStr = (s) => /^[EW]\d{7}(?:\.\d+)?$/i.test(s);
    const coordCol = colItems[5].some((i) => isLatStr(i.str))
      ? 5
      : colItems[4].some((i) => isLatStr(i.str))
        ? 4
        : 5;

    const latItems = colItems[coordCol]
      .filter((i) => isLatStr(i.str))
      .sort((a, b) => b.y - a.y);
    const lonItems = colItems[coordCol].filter((i) => isLonStr(i.str));

    const anchors = [];
    for (const latIt of latItems) {
      // Find matching lon item right below (or same y)
      const lonIt = lonItems.find(
        (lo) => latIt.y - lo.y >= -3 && latIt.y - lo.y <= 22 && Math.abs(lo.x - latIt.x) < 25
      );
      if (!lonIt) continue;

      const latParsed = parseSingleCoord(latIt.str);
      const lonParsed = parseSingleCoord(lonIt.str);
      if (!latParsed || !lonParsed) continue;

      anchors.push({
        yCenter: (latIt.y + lonIt.y) / 2,
        yLat: latIt.y,
        yLon: lonIt.y,
        lat: Number(latParsed.value.toFixed(7)),
        lon: Number(lonParsed.value.toFixed(7)),
        coordCompact: `${latParsed.formatted}${lonParsed.formatted}`,
        coordText: `${latParsed.formatted} ${lonParsed.formatted}`,
        format: latParsed.format,
      });
    }

    // Carry over top-of-page Col 5 / Col 7 continuation text to the previous page's last record
    if (anchors.length > 0 && records.length > 0) {
      const firstAnchorTop = anchors[0].yLat + 6;
      const carryCol5 = colItems[5].filter((i) => i.y > firstAnchorTop && i.y < tableTopY);
      if (carryCol5.length > 0) {
        const carryText = joinColumnItems(carryCol5, ' ');
        records[records.length - 1].positionText = `${records[records.length - 1].positionText || ''} ${carryText}`.trim();
      }
    }

    // Compute vertical ownership band [yMin, yMax] for each anchor on this page
    for (let idx = 0; idx < anchors.length; idx++) {
      const cur = anchors[idx];
      const prev = idx > 0 ? anchors[idx - 1] : null;
      const next = idx < anchors.length - 1 ? anchors[idx + 1] : null;

      const bandTop = prev ? (prev.yCenter + cur.yCenter) / 2 : tableTopY;
      const bandBottom = next ? (cur.yCenter + next.yCenter) / 2 : tableBottomY;

      // For Col 1-4 & 6 (tightly centered around the facility), clamp to ±36pt as well as band
      const tightTop = Math.min(bandTop, cur.yCenter + 36);
      const tightBottom = Math.max(bandBottom, cur.yCenter - 42);

      const inTight = (arr) => arr.filter((i) => i.y <= tightTop && i.y >= tightBottom);
      const inBand = (arr) => arr.filter((i) => i.y <= bandTop && i.y >= bandBottom);
      // Col 5 relative position text: when coords are in Col 5, it sits below E...; when coords are in Col 4, Col 5 is dedicated to relative position
      const col5PosItems =
        coordCol === 4
          ? inTight(colItems[5])
          : colItems[5].filter(
              (i) => i.y < cur.yLon - 2 && i.y >= (next ? next.yLat + 4 : tableBottomY)
            );

      const col1Text = joinColumnItems(inTight(colItems[1]), ' ');
      const col2Text = joinColumnItems(inTight(colItems[2]), ' ');
      const col3Text = joinColumnItems(inTight(colItems[3]), ' / ');
      const col4Text = coordCol === 4 ? '' : joinColumnItems(inTight(colItems[4]), ' ');
      const col5Text = joinColumnItems(col5PosItems, ' ');
      const col6Text = joinColumnItems(inTight(colItems[6]), ' ');
      const col7Text = joinColumnItems(inBand(colItems[7]), '');

      // Parse frequency & channel from Col 3
      const freqMatch = col3Text.match(/(\d+(?:\.\d+)?\s*(?:MHz|kHz))/i);
      const chMatch = col3Text.match(/(CH\s*\d+[XY]?)/i);

      // Determine facility type & whether it's an ILS/landing aid or general navaid
      const isIls = /\b(LOC|GP|ILS|LMM|LOM|MM|OM|IM)\b/i.test(col1Text) || /\bDME\s+\d{2}[LRC]?\b/i.test(col1Text);
      const rawId = col2Text.replace(/\s+/g, '').toUpperCase();

      // Build display ID (GP rows often have no ID in Col 2, so use e.g. "GP 06L")
      let id = rawId;
      if (!id) {
        const gpMatch = col1Text.match(/\b(GP|LOC|DME|LMM|LOM)\s*(\d{2}[LRC]?)/i);
        id = gpMatch ? `${gpMatch[1].toUpperCase()}-${gpMatch[2].toUpperCase()}` : col1Text.slice(0, 10);
      } else if (isIls) {
        const rwyMatch = col1Text.match(/\b(LOC|GP|DME)\s*(\d{2}[LRC]?)/i);
        if (rwyMatch) {
          id = `${rawId} (${rwyMatch[1].toUpperCase()} ${rwyMatch[2].toUpperCase()})`;
        }
      }

      // Separate Chinese station name and facility type from Col 1
      let navaidName = '';
      let navaidType = col1Text;
      const nameTypeMatch = col1Text.match(/^([\u4e00-\u9fa5]+)\s+(.+)$/);
      if (nameTypeMatch) {
        navaidName = nameTypeMatch[1];
        navaidType = nameTypeMatch[2];
      }

      records.push({
        id,
        rawId,
        lat: cur.lat,
        lon: cur.lon,
        coordText: cur.coordText,
        coordCompact: cur.coordCompact,
        format: cur.format,
        category: isIls ? 'ils' : 'navaid',
        navaidName,
        navaidType,
        frequency: freqMatch ? freqMatch[1] : '',
        channel: chMatch ? chMatch[1] : '',
        freqRaw: col3Text,
        hours: col4Text,
        positionText: col5Text,
        dmeElevation: col6Text,
        remarks: col7Text,
        sourceFile: fileName,
        chartNo: 'AD 2.19',
        airport: icao,
        effectiveDate,
        page: pageNum,
      });
    }

    if (ad220Item) break;
  }

  return {
    docType: 'AD2.19',
    meta: {
      fileName,
      docType: 'AD2.19',
      icao,
      iata: '',
      airportName: fileName.replace(/\.pdf$/i, ''),
      chartNo: 'AD 2.19',
      effectiveDate,
    },
    navaids: records,
  };
}

/**
 * Auto-detect PDF type (0W Waypoint Chart vs AD 2.19 Airport Manual) and parse accordingly.
 */
export async function parseAviationPdfDoc(pdfDoc, fileName = 'chart.pdf') {
  // Quick scan: if <= 3 pages and page 1 contains "航路点坐标" or 0W chart number -> 0W chart
  const p1 = await pdfDoc.getPage(1);
  const tc1 = await p1.getTextContent();
  const p1Text = tc1.items.map((i) => i.str).join(' ');

  if (p1Text.includes('航路点坐标') || /\b0W-\d+\b/i.test(p1Text) || /0W-.*\.pdf$/i.test(fileName)) {
    return await parseWaypointsFromPdfDoc(pdfDoc, fileName);
  }

  // Otherwise check if it's an AD 2 manual containing AD 2.19
  const ad219Result = await parseAd219FromPdfDoc(pdfDoc, fileName);
  if (ad219Result.navaids.length > 0) {
    return ad219Result;
  }

  // Fallback to 0W parser
  return await parseWaypointsFromPdfDoc(pdfDoc, fileName);
}

/**
 * Merge AD 2.19 navaids/ILS records into an existing waypoints array.
 * - Matches navaids by ID (e.g. KLX, MIZ, NSH, HO, ZS, FNH, SHX, ZNX), enriches them with
 *   frequency, channel, station name, type, DME elevation, remarks, and upgrades coordinates
 *   to AD 2.19's 0.1" precision (preserving original 0W coord in `owCoord`).
 * - Appends unmatched AD 2.19 navaids & ILS landing aids as their own map entries.
 */
export function mergeAd219IntoWaypoints(waypoints, navaids) {
  const result = waypoints.map((w) => ({ ...w }));
  const matchedIndices = new Set();

  for (const nav of navaids) {
    if (nav.category === 'navaid' && nav.rawId) {
      const existingIdx = result.findIndex(
        (w) => w.id.toUpperCase() === nav.rawId.toUpperCase() && w.category === 'navaid'
      );
      if (existingIdx !== -1) {
        const w = result[existingIdx];
        matchedIndices.add(existingIdx);
        result[existingIdx] = {
          ...w,
          owCoord: w.owCoord || w.coordCompact,
          lat: nav.lat,
          lon: nav.lon,
          coordText: nav.coordText,
          coordCompact: nav.coordCompact,
          format: nav.format,
          navaidName: nav.navaidName || w.navaidName || '',
          navaidType: nav.navaidType || w.navaidType || '',
          frequency: nav.frequency || w.frequency || '',
          channel: nav.channel || w.channel || '',
          hours: nav.hours || w.hours || '',
          dmeElevation: nav.dmeElevation || w.dmeElevation || '',
          remarks: nav.remarks || w.remarks || '',
          ad219Source: nav.sourceFile,
          ad219Enriched: true,
        };
        continue;
      }
    }

    // Avoid duplicate ILS/navaid if re-uploading the same AD 2.19 file
    const dupIdx = result.findIndex(
      (w) => w.sourceFile === nav.sourceFile && w.id === nav.id
    );
    if (dupIdx !== -1) {
      result[dupIdx] = { ...nav };
    } else {
      result.push({ ...nav });
    }
  }

  return {
    waypoints: result,
    matchedCount: matchedIndices.size,
  };
}
