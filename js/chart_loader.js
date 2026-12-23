/**
 * Unified Chart PDF Loader for:
 *  - Android Native Capacitor App (reads PDF directly from user-selected local folder via LocalChartPlugin SAF)
 *  - PC Local Node Server (fetches via /api/chart?icao=...&file=...)
 *  - Static Web Hosting / GitHub Pages (fetches via Hugging Face Dataset with hf-mirror fallback)
 */

const HF_DATASET_REPO = 'jyi0814/china-naip-charts';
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

export function getHfSingleChartUrl(icao, file, download = true) {
  const cleanIcao = String(icao || '').trim().toUpperCase();
  const region = cleanIcao.slice(0, 2);
  const cleanFile = String(file || '').replace(/^.*[\\/]/, '');
  if (!cleanIcao || !cleanFile) return HF_DATASET_TREE_URL;
  return `${HF_DATASET_WEB_BASE}/resolve/main/${encodeURIComponent(region)}/${encodeURIComponent(cleanIcao)}/${encodeURIComponent(cleanFile)}${download ? '?download=true' : ''}`;
}

export function getHfAirportUrl(icao) {
  const cleanIcao = String(icao || '').trim().toUpperCase();
  if (!cleanIcao || cleanIcao.length < 4) return HF_DATASET_TREE_URL;
  const region = cleanIcao.slice(0, 2);
  return `${HF_DATASET_WEB_BASE}/tree/main/${encodeURIComponent(region)}/${encodeURIComponent(cleanIcao)}`;
}

export function getHfRegionUrl(region) {
  const cleanReg = String(region || '').trim().toUpperCase();
  if (!cleanReg) return HF_DATASET_TREE_URL;
  return `${HF_DATASET_WEB_BASE}/tree/main/${encodeURIComponent(cleanReg)}`;
}

const HF_CHART_REPOS = [
  `https://huggingface.co/datasets/${HF_DATASET_REPO}/resolve/main`,
  `https://hf-mirror.com/datasets/${HF_DATASET_REPO}/resolve/main`,
];

function isLocalNodeServer() {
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

  if (typeof urlOrMeta === 'string') {
    url = urlOrMeta;
    try {
      const parsed = new URL(url, window.location.href);
      icao = parsed.searchParams.get('icao') || '';
      file = parsed.searchParams.get('file') || '';
    } catch {
      // ignore
    }
  } else if (urlOrMeta && typeof urlOrMeta === 'object') {
    icao = urlOrMeta.icao || '';
    file = urlOrMeta.file || '';
    url = urlOrMeta.url || `/api/chart?icao=${encodeURIComponent(icao)}&file=${encodeURIComponent(file)}`;
  }

  // 1. On Android Capacitor App, read directly from user's local storage folder via LocalChartPlugin
  const plugin = getAndroidPlugin();
  if (plugin && file) {
    try {
      const res = await plugin.readChartPdf({ icao, file });
      if (res?.base64) {
        return base64ToUint8Array(res.base64);
      }
    } catch (err) {
      const msg = String(err?.message || err || '');
      if (msg.includes('NOT_CONFIGURED')) {
        throw new Error('请先点击「关联本地航图目录」选择手机中的航行资料文件夹');
      }
      if (msg.includes('FILE_NOT_FOUND')) {
        throw new Error(`手机本地目录中未找到航图文件：${file}`);
      }
      throw err;
    }
  }

  // 2. On PC Local Node Server, fetch from /api/chart
  if (isLocalNodeServer()) {
    const resp = await fetch(url);
    if (resp.ok) {
      return new Uint8Array(await resp.arrayBuffer());
    }
  }

  // 3. On Static Web Hosting (GitHub Pages) or local fallback, fetch from Hugging Face Dataset
  if (icao && file) {
    const cleanIcao = icao.trim().toUpperCase();
    const region = cleanIcao.slice(0, 2);
    const cleanFile = file.replace(/^.*[\\/]/, '');
    let lastStatus = 0;
    for (const base of HF_CHART_REPOS) {
      const remoteUrl = `${base}/${encodeURIComponent(region)}/${encodeURIComponent(cleanIcao)}/${encodeURIComponent(cleanFile)}`;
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
    throw new Error(`云端航图加载失败 (${cleanIcao}/${cleanFile}, HTTP ${lastStatus || 'network'})`);
  }

  // Final fallback
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`航图加载失败 (HTTP ${resp.status})`);
  }
  return new Uint8Array(await resp.arrayBuffer());
}
