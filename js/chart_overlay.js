/**
 * Plan A: Offline PDF Georeferenced Chart Overlay Renderer
 * Renders a CAAC 2P-1 (Parking/Taxiway) or 2A-1 (Aerodrome) PDF page via pdf.js,
 * warps it with the exact 2D similarity transform (rotation + scale + translation)
 * into a North-up Web Mercator canvas, and returns a Leaflet imageOverlay.
 */

import { mercatorToLatLon } from './airport_parsers.js';

export async function renderGeoreferencedPdfOverlay(pdfDoc, georef, options = {}) {
  const { renderScale = 1.8, maxOutSize = 2400, opacity = 0.85 } = options;
  const { pdfWidth, pdfHeight, fit } = georef;
  const { a, b, tx, ty } = fit;

  const page = await pdfDoc.getPage(1);
  const vp = page.getViewport({ scale: renderScale });

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = Math.ceil(vp.width);
  srcCanvas.height = Math.ceil(vp.height);
  const srcCtx = srcCanvas.getContext('2d');
  srcCtx.fillStyle = '#ffffff';
  srcCtx.fillRect(0, 0, srcCanvas.width, srcCanvas.height);

  await page.render({ canvasContext: srcCtx, viewport: vp }).promise;

  // Map source canvas pixel (u, v) -> Web Mercator (mx, my)
  const S = renderScale;
  const toMerc = (u, v) => ({
    mx: (a / S) * u + (b / S) * v + (tx - b * pdfHeight),
    my: (b / S) * u - (a / S) * v + (ty + a * pdfHeight),
  });

  const corners = [
    toMerc(0, 0),
    toMerc(srcCanvas.width, 0),
    toMerc(srcCanvas.width, srcCanvas.height),
    toMerc(0, srcCanvas.height),
  ];

  const minMx = Math.min(...corners.map((c) => c.mx));
  const maxMx = Math.max(...corners.map((c) => c.mx));
  const minMy = Math.min(...corners.map((c) => c.my));
  const maxMy = Math.max(...corners.map((c) => c.my));

  const spanX = maxMx - minMx;
  const spanY = maxMy - minMy;
  const aspect = spanX / spanY;

  let dstW, dstH;
  if (aspect >= 1) {
    dstW = maxOutSize;
    dstH = Math.round(maxOutSize / aspect);
  } else {
    dstH = maxOutSize;
    dstW = Math.round(maxOutSize * aspect);
  }

  const scaleX = dstW / spanX;
  const scaleY = dstH / spanY;

  const dstCanvas = document.createElement('canvas');
  dstCanvas.width = dstW;
  dstCanvas.height = dstH;
  const dstCtx = dstCanvas.getContext('2d');

  // Affine transform from source canvas (u, v) to North-up destination canvas (dx, dy)
  const m11 = (a / S) * scaleX;
  const m21 = (b / S) * scaleX;
  const e = (tx - b * pdfHeight - minMx) * scaleX;
  const m12 = -(b / S) * scaleY;
  const m22 = (a / S) * scaleY;
  const f = (maxMy - (ty + a * pdfHeight)) * scaleY;

  dstCtx.setTransform(m11, m12, m21, m22, e, f);
  dstCtx.drawImage(srcCanvas, 0, 0);

  const sw = mercatorToLatLon(minMx, minMy);
  const ne = mercatorToLatLon(maxMx, maxMy);
  const bounds = [
    [sw.lat, sw.lon],
    [ne.lat, ne.lon],
  ];

  const dataUrl = dstCanvas.toDataURL('image/png');
  const overlay = L.imageOverlay(dataUrl, bounds, {
    opacity,
    interactive: false,
    className: 'georef-chart-overlay',
  });

  return { overlay, bounds };
}
