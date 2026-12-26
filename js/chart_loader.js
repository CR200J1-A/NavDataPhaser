/**
 * Unified Chart PDF Loader for:
 *  - Android Native Capacitor App (reads PDF directly from user-selected local folder via LocalChartPlugin SAF)
 *  - PC Local Node Server (fetches via /api/chart?icao=...&file=...)
 *  - Static Web Hosting / GitHub Pages (fetches via Hugging Face Dataset with hf-mirror fallback)
 */

const HF_DATASET_REPO = 'jyi0814/china-naip-charts';
const HF_MIRROR_STORAGE_KEY = 'navdataphaser_hf_mirror';
const CHART_CYCLE_STORAGE_KEY = 'navdataphaser_chart_cycle';

export const CHART_CYCLES = [
  { id: '2613', label: '2613 期 (最新)', badge: '9,291 张' },
  { id: '2606', label: '2606 期', badge: '8,955 张' },
];

export function getChartCycle() {
  try {
    const saved = localStorage.getItem(CHART_CYCLE_STORAGE_KEY);
    return saved === '2606' || saved === '2613' ? saved : '2613';
  } catch {
    return '2613';
  }
}

export function setChartCycle(cycle) {
  const c = cycle === '2606' ? '2606' : '2613';
  try {
    localStorage.setItem(CHART_CYCLE_STORAGE_KEY, c);
  } catch {}
  return c;
}

export function getCyclePathPrefix(cycle = getChartCycle()) {
  return cycle === '2613' ? '2613/' : '';
}

export function getHfMirrorMode() {
  try {
    return localStorage.getItem(HF_MIRROR_STORAGE_KEY) || 'mirror';
  } catch {
    return 'mirror';
  }
}

export function setHfMirrorMode(mode) {
  const m = mode === 'official' ? 'official' : 'mirror';
  try {
    localStorage.setItem(HF_MIRROR_STORAGE_KEY, m);
  } catch {}
  return m;
}

export function getHfBaseUrl(mode = getHfMirrorMode()) {
  return mode === 'official'
    ? `https://huggingface.co/datasets/${HF_DATASET_REPO}`
    : `https://hf-mirror.com/datasets/${HF_DATASET_REPO}`;
}

export const HF_DATASET_WEB_BASE = `https://huggingface.co/datasets/${HF_DATASET_REPO}`;
export const HF_DATASET_TREE_URL = `${HF_DATASET_WEB_BASE}/tree/main`;

export const HF_REGIONS = [
  { code: 'ZB', name: '华北 (北京/天津/河北/山西/内蒙)' },
  { code: 'ZG', name: '华南/中南 (广州/深圳/广西/湖南)' },
  { code: 'ZH', name: '中南 (武汉/郑州/湖北/河南)' },
  { code: 'ZJ', name: '海南 (海口/三亚)' },
  { code: 'ZL', name: '西北 (西安/兰州/西宁/银川)' },
  { code: 'ZP', name: '云南 (昆明/丽江/版纳)' },
  { code: 'ZS', name: '华东 (上海/杭州/南京/厦门/青岛)' },
  { code: 'ZU', name: '西南 (成都/重庆/贵阳/拉萨)' },
  { code: 'ZW', name: '新疆 (乌鲁木齐/喀什/伊宁)' },
  { code: 'ZY', name: '东北 (沈阳/大连/长春/哈尔滨)' },
];

export function getHfSingleChartUrl(icao, file, download = true, cycle = getChartCycle()) {
  const cleanIcao = String(icao || '').trim().toUpperCase();
  const region = cleanIcao.slice(0, 2);
  const cleanFile = String(file || '').replace(/^.*[\\/]/, '');
  if (!cleanIcao || !cleanFile) return HF_DATASET_TREE_URL;
  const prefix = getCyclePathPrefix(cycle);
  return `${getHfBaseUrl()}/resolve/main/${prefix}${encodeURIComponent(region)}/${encodeURIComponent(cleanIcao)}/${encodeURIComponent(cleanFile)}${download ? '?download=true' : ''}`;
}

export function getHfAirportUrl(icao, cycle = getChartCycle()) {
  const cleanIcao = String(icao || '').trim().toUpperCase();
  if (!cleanIcao || cleanIcao.length < 4) return HF_DATASET_TREE_URL;
  const region = cleanIcao.slice(0, 2);
  const prefix = getCyclePathPrefix(cycle);
  return `${HF_DATASET_WEB_BASE}/tree/main/${prefix}${encodeURIComponent(region)}/${encodeURIComponent(cleanIcao)}`;
}

export function getHfRegionUrl(region, mode = getHfMirrorMode(), cycle = getChartCycle()) {
  const cleanReg = String(region || '').trim().toUpperCase();
  if (!cleanReg) return HF_DATASET_TREE_URL;
  if (cycle === '2613') {
    return `${getHfBaseUrl(mode)}/tree/main/2613/${encodeURIComponent(cleanReg)}`;
  }
  return `${getHfBaseUrl(mode)}/resolve/main/packages/${encodeURIComponent(cleanReg)}.zip?download=true`;
}

export function getHfFullZipUrl(mode = getHfMirrorMode(), cycle = getChartCycle()) {
  if (cycle === '2613') {
    return `${getHfBaseUrl(mode)}/tree/main/2613`;
  }
  return `${getHfBaseUrl(mode)}/resolve/main/packages/CHINA_NAIP_ALL.zip?download=true`;
}

export const HF_FULL_ZIP_URL = `${HF_DATASET_WEB_BASE}/resolve/main/packages/CHINA_NAIP_ALL.zip?download=true`;

export function triggerBlobDownload(blob, filename) {
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 60000);
}

export async function downloadSingleChartDirect(icao, file) {
  const bytes = await fetchChartPdfBytes({ icao, file });
  const cleanFile = String(file || 'chart.pdf').replace(/^.*[\\/]/, '');
  triggerBlobDownload(new Blob([bytes], { type: 'application/pdf' }), cleanFile);
}

// Lightweight standard ZIP builder (STORE mode, UTF-8 filenames, CRC-32)
const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function buildZipBlob(entries) {
  const enc = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, bytes } of entries) {
    const nameBytes = enc.encode(name);
    const crc = crc32(bytes);
    const size = bytes.length;

    const lh = new ArrayBuffer(30 + nameBytes.length);
    const lhv = new DataView(lh);
    lhv.setUint32(0, 0x04034b50, true);
    lhv.setUint16(4, 20, true);
    lhv.setUint16(6, 0x0800, true); // UTF-8 flag
    lhv.setUint16(8, 0, true); // STORE
    lhv.setUint16(10, 0, true);
    lhv.setUint16(12, 0x5421, true);
    lhv.setUint32(14, crc, true);
    lhv.setUint32(18, size, true);
    lhv.setUint32(22, size, true);
    lhv.setUint16(26, nameBytes.length, true);
    lhv.setUint16(28, 0, true);
    new Uint8Array(lh, 30).set(nameBytes);
    localParts.push(new Uint8Array(lh), bytes);

    const ch = new ArrayBuffer(46 + nameBytes.length);
    const chv = new DataView(ch);
    chv.setUint32(0, 0x02014b50, true);
    chv.setUint16(4, 20, true);
    chv.setUint16(6, 20, true);
    chv.setUint16(8, 0x0800, true);
    chv.setUint16(10, 0, true);
    chv.setUint16(12, 0, true);
    chv.setUint16(14, 0x5421, true);
    chv.setUint32(16, crc, true);
    chv.setUint32(20, size, true);
    chv.setUint32(24, size, true);
    chv.setUint16(28, nameBytes.length, true);
    chv.setUint16(30, 0, true);
    chv.setUint16(32, 0, true);
    chv.setUint16(34, 0, true);
    chv.setUint16(36, 0, true);
    chv.setUint32(38, 0, true);
    chv.setUint32(42, offset, true);
    new Uint8Array(ch, 46).set(nameBytes);
    centralParts.push(new Uint8Array(ch));

    offset += 30 + nameBytes.length + size;
  }

  let centralSize = 0;
  for (const p of centralParts) centralSize += p.length;

  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localParts, ...centralParts, new Uint8Array(eocd)], { type: 'application/zip' });
}

export async function downloadAirportZipDirect(icao, fileNames, onProgress) {
  const cleanIcao = String(icao || '').trim().toUpperCase();
  const uniqueFiles = [...new Set(fileNames.filter(Boolean))];
  if (!cleanIcao || !uniqueFiles.length) {
    throw new Error('当前机场暂无可下载的航图');
  }
  const results = [];
  let done = 0;
  let failed = 0;
  const concurrency = 6;
  let cursor = 0;

  async function worker() {
    while (cursor < uniqueFiles.length) {
      const idx = cursor++;
      const file = uniqueFiles[idx];
      try {
        const bytes = await fetchChartPdfBytes({ icao: cleanIcao, file });
        results.push({ name: `${cleanIcao}/${file}`, bytes });
      } catch {
        failed++;
      } finally {
        done++;
        if (onProgress) onProgress(done, uniqueFiles.length, failed);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, uniqueFiles.length) }, worker));
  if (!results.length) {
    throw new Error('航图下载失败，请稍后重试');
  }
  const blob = buildZipBlob(results);
  triggerBlobDownload(blob, `${cleanIcao}_NAIP_${getChartCycle()}_Charts.zip`);
  return { total: uniqueFiles.length, ok: results.length, failed };
}

const HF_CHART_REPOS = [
  `https://huggingface.co/datasets/${HF_DATASET_REPO}/resolve/main`,
  `https://hf-mirror.com/datasets/${HF_DATASET_REPO}/resolve/main`,
];

function isLocalNodeServer() {
  if (isAndroidNativeApp()) return false;
  const h = window.location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

function getAndroidPlugin() {
  return window.Capacitor?.Plugins?.LocalChart || null;
}

export function isAndroidNativeApp() {
  return Boolean(getAndroidPlugin());
}

export async function getLocalChartsFolderStatus() {
  const plugin = getAndroidPlugin();
  if (!plugin) return { available: false, configured: false, folderName: '' };
  try {
    const res = await plugin.getFolderStatus();
    return {
      available: true,
      configured: Boolean(res?.configured),
      folderName: res?.folderName || '',
    };
  } catch {
    return { available: true, configured: false, folderName: '' };
  }
}

export async function pickLocalChartsFolder() {
  const plugin = getAndroidPlugin();
  if (!plugin) {
    return { available: false, configured: false, folderName: '' };
  }
  const res = await plugin.pickChartsFolder();
  return {
    available: true,
    configured: Boolean(res?.configured),
    cancelled: Boolean(res?.cancelled),
    folderName: res?.folderName || '',
  };
}

function base64ToUint8Array(b64) {
  const bin = atob(b64);
  const len = bin.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

/**
 * Parse icao & file from a `/api/chart?icao=ZULS&file=ZULS-2A.pdf` URL and fetch PDF Uint8Array.
 */
export async function fetchChartPdfBytes(urlOrMeta) {
  let icao = '';
  let file = '';
  let url = '';
  let cycle = getChartCycle();

  if (typeof urlOrMeta === 'string') {
    url = urlOrMeta;
    try {
      const parsed = new URL(url, window.location.href);
      icao = parsed.searchParams.get('icao') || '';
      file = parsed.searchParams.get('file') || '';
      const qCycle = parsed.searchParams.get('cycle');
      if (qCycle === '2606' || qCycle === '2613') cycle = qCycle;
    } catch {
      // ignore
    }
  } else if (urlOrMeta && typeof urlOrMeta === 'object') {
    icao = urlOrMeta.icao || '';
    file = urlOrMeta.file || '';
    if (urlOrMeta.cycle === '2606' || urlOrMeta.cycle === '2613') cycle = urlOrMeta.cycle;
    url = urlOrMeta.url || `/api/chart?icao=${encodeURIComponent(icao)}&file=${encodeURIComponent(file)}&cycle=${encodeURIComponent(cycle)}`;
  }

  // 1. On Android Capacitor App, try user's local storage folder first; if not configured or missing, fall back to Hugging Face cloud!
  const plugin = getAndroidPlugin();
  if (plugin && file) {
    try {
      const res = await plugin.readChartPdf({ icao, file });
      if (res?.base64) {
        return base64ToUint8Array(res.base64);
      }
    } catch {
      // Not configured or file not in local folder -> seamlessly fall back to Hugging Face / hf-mirror below
    }
  }

  // 2. On PC Local Node Server, fetch from /api/chart
  if (isLocalNodeServer()) {
    const localUrl = icao && file
      ? `/api/chart?icao=${encodeURIComponent(icao)}&file=${encodeURIComponent(file)}&cycle=${encodeURIComponent(cycle)}`
      : url;
    const resp = await fetch(localUrl);
    if (resp.ok) {
      return new Uint8Array(await resp.arrayBuffer());
    }
  }

  // 3. Cloud fetch from Hugging Face Dataset (respects mirror preference & AIRAC cycle)
  if (icao && file) {
    const cleanIcao = icao.trim().toUpperCase();
    const region = cleanIcao.slice(0, 2);
    const cleanFile = file.replace(/^.*[\\/]/, '');
    const prefix = getCyclePathPrefix(cycle);
    const pref = getHfMirrorMode();
    const orderedBases = pref === 'official'
      ? [
          `https://huggingface.co/datasets/${HF_DATASET_REPO}/resolve/main`,
          `https://hf-mirror.com/datasets/${HF_DATASET_REPO}/resolve/main`,
        ]
      : [
          `https://hf-mirror.com/datasets/${HF_DATASET_REPO}/resolve/main`,
          `https://huggingface.co/datasets/${HF_DATASET_REPO}/resolve/main`,
        ];
    let lastStatus = 0;
    for (const base of orderedBases) {
      const remoteUrl = `${base}/${prefix}${encodeURIComponent(region)}/${encodeURIComponent(cleanIcao)}/${encodeURIComponent(cleanFile)}`;
      try {
        const resp = await fetch(remoteUrl, { mode: 'cors' });
        if (resp.ok) {
          return new Uint8Array(await resp.arrayBuffer());
        }
        lastStatus = resp.status;
      } catch {
        // Try next mirror
      }
    }
    throw new Error(`云端航图加载失败 (${cycle} ${cleanIcao}/${cleanFile}, HTTP ${lastStatus || 'network'})`);
  }

  // Final fallback
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`航图加载失败 (HTTP ${resp.status})`);
  }
  return new Uint8Array(await resp.arrayBuffer());
}
