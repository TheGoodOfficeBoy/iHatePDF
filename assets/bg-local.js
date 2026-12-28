// Browser-local AI Background Removal via Transformers.js (WebGPU with WASM fallback).
// 100% Free-Tier, 24/7 on GitHub Pages, zero Docker Desktop, zero paid billing.
const TRANSFORMERS_CDN = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/dist/transformers.min.js';

let tfPromise = null;
let cachedPipe = null;
let cachedModelId = '';

const QUALITY_PROFILES = {
  pro:   { lo: 0.14, hi: 0.86, feather: 1.0, decontaminate: true },
  crisp: { lo: 0.34, hi: 0.66, feather: 0.4, decontaminate: true },
  soft:  { lo: 0.08, hi: 0.90, feather: 1.8, decontaminate: true },
};

async function loadTransformers() {
  if (!tfPromise) {
    tfPromise = import(TRANSFORMERS_CDN).then((m) => {
      const env = m.env;
      if (env) {
        env.allowLocalModels = false;
        env.useBrowserCache = true;
        // GitHub Pages lacks COOP/COEP headers, so keep WASM single-threaded to avoid SharedArrayBuffer errors.
        if (env.backends?.onnx?.wasm) {
          env.backends.onnx.wasm.numThreads = 1;
          env.backends.onnx.wasm.proxy = false;
        }
      }
      return m;
    }).catch(() => {
      tfPromise = null;
      throw Error('โหลดไลบรารีลบพื้นหลัง AI (Transformers.js) จาก CDN ไม่สำเร็จ กรุณาตรวจสอบอินเทอร์เน็ต');
    });
  }
  return tfPromise;
}

async function getSegmenter(progress = () => {}) {
  if (cachedPipe) return cachedPipe;
  const tf = await loadTransformers();
  const hasWebGpu = typeof navigator !== 'undefined' && !!navigator.gpu;
  const candidates = [
    // Primary: BRIA RMBG-1.4 quantized (best hair/edge quality, ~45 MB cached once in browser)
    ...(hasWebGpu ? [{ id: 'briaai/RMBG-1.4', device: 'webgpu', dtype: 'q8', label: 'RMBG-1.4 (WebGPU)' }] : []),
    { id: 'briaai/RMBG-1.4', device: 'wasm', dtype: 'q8', label: 'RMBG-1.4 (WASM)' },
    // Lightweight fallback for low-RAM mobile browsers
    { id: 'Xenova/modnet', device: 'wasm', dtype: 'q8', label: 'MODNet Lite (WASM)' },
  ];

  let lastErr = null;
  for (const cand of candidates) {
    try {
      progress(16, `กำลังเตรียมโมเดล ${cand.label} (โหลดครั้งแรกครั้งเดียว)…`);
      const pipe = await tf.pipeline('image-segmentation', cand.id, {
        device: cand.device,
        dtype: cand.dtype,
        progress_callback: (info) => {
          if (info?.status === 'progress' && typeof info.progress === 'number') {
            const pct = Math.min(55, 16 + Math.round(info.progress * 0.36));
            progress(pct, `กำลังดาวน์โหลดโมเดล ${cand.label} ${Math.round(info.progress)}%…`);
          }
        },
      });
      cachedPipe = { tf, pipe, label: cand.label };
      cachedModelId = cand.id;
      return cachedPipe;
    } catch (e) {
      lastErr = e;
    }
  }
  throw Error('โหลดโมเดลลบพื้นหลังไม่สำเร็จ: ' + (lastErr?.message || 'อุปกรณ์มีหน่วยความจำไม่เพียงพอ'));
}

function parseHexColor(hex = '#ffffff') {
  const clean = String(hex).trim().replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }
  return [255, 255, 255];
}

function applyMaskRefinement(rgba, w, h, maskData, maskW, maskH, profile) {
  const out = new Uint8ClampedArray(rgba);
  const { lo, hi, decontaminate } = profile;
  const span = Math.max(0.05, hi - lo);
  const alphaBuf = new Float32Array(w * h);

  // Bilinear sample mask to original image resolution
  for (let y = 0; y < h; y++) {
    const sy = Math.min(maskH - 1, Math.max(0, (y + 0.5) * (maskH / h) - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(maskH - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < w; x++) {
      const sx = Math.min(maskW - 1, Math.max(0, (x + 0.5) * (maskW / w) - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(maskW - 1, x0 + 1);
      const fx = sx - x0;
      const m00 = maskData[y0 * maskW + x0] / 255;
      const m10 = maskData[y0 * maskW + x1] / 255;
      const m01 = maskData[y1 * maskW + x0] / 255;
      const m11 = maskData[y1 * maskW + x1] / 255;
      const raw = (m00 * (1 - fx) + m10 * fx) * (1 - fy) + (m01 * (1 - fx) + m11 * fx) * fy;
      let a = (raw - lo) / span;
      a = a <= 0 ? 0 : a >= 1 ? 1 : a * a * (3 - 2 * a); // smoothstep edge polish
      alphaBuf[y * w + x] = a;
    }
  }

  // Light edge color decontamination reduces halo fringe from original background
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const p = idx * 4;
      const srcA = out[p + 3] / 255;
      const mA = alphaBuf[idx];
      const finalA = srcA * mA;

      if (decontaminate && mA > 0.08 && mA < 0.88) {
        let rSum = 0, gSum = 0, bSum = 0, wSum = 0;
        const r0 = Math.max(0, y - 2), r1 = Math.min(h - 1, y + 2);
        const c0 = Math.max(0, x - 2), c1 = Math.min(w - 1, x + 2);
        for (let ny = r0; ny <= r1; ny++) {
          for (let nx = c0; nx <= c1; nx++) {
            const ni = ny * w + nx;
            const na = alphaBuf[ni];
            if (na > 0.90) {
              const np = ni * 4;
              rSum += rgba[np];
              gSum += rgba[np + 1];
              bSum += rgba[np + 2];
              wSum += 1;
            }
          }
        }
        if (wSum > 0) {
          const blend = (1 - mA) * 0.55;
          out[p]     = Math.round(out[p]     * (1 - blend) + (rSum / wSum) * blend);
          out[p + 1] = Math.round(out[p + 1] * (1 - blend) + (gSum / wSum) * blend);
          out[p + 2] = Math.round(out[p + 2] * (1 - blend) + (bSum / wSum) * blend);
        }
      }
      out[p + 3] = Math.round(finalA * 255);
    }
  }
  return out;
}

function autoTrimRect(rgba, w, h, pad = 10) {
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (rgba[(row + x) * 4 + 3] > 12) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return { x: 0, y: 0, w, h };
  const x0 = Math.max(0, minX - pad);
  const y0 = Math.max(0, minY - pad);
  const x1 = Math.min(w, maxX + 1 + pad);
  const y1 = Math.min(h, maxY + 1 + pad);
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}

function canvasToBlob(c, type = 'image/png', quality) {
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(Error('สร้างรูปภาพผลลัพธ์ไม่สำเร็จ'))), type, quality)
  );
}

export async function runLocalRemoveBg(file, o = {}, progress = () => {}) {
  const { tf, pipe, label } = await getSegmenter(progress);
  progress(60, `กำลังวิเคราะห์และแยกพื้นหลังด้วย ${label}…`);

  const bm = await createImageBitmap(file);
  const origW = bm.width, origH = bm.height;
  // Keep working size bounded for fast, crash-free execution on laptops/phones
  const maxDim = 2048;
  const scale = Math.min(1, maxDim / Math.max(origW, origH));
  const w = Math.max(1, Math.round(origW * scale));
  const h = Math.max(1, Math.round(origH * scale));

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = w;
  srcCanvas.height = h;
  const sCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
  sCtx.drawImage(bm, 0, 0, w, h);
  bm.close?.();

  const url = URL.createObjectURL(file);
  let output;
  try {
    const rawImg = await tf.RawImage.fromURL(url);
    output = await pipe(rawImg);
  } finally {
    URL.revokeObjectURL(url);
  }

  progress(82, 'กำลังเก็บรายละเอียดขอบเส้นและลบขอบสี…');
  const first = Array.isArray(output) ? output[0] : output;
  const maskObj = first?.mask || first;
  if (!maskObj?.data || !maskObj?.width || !maskObj?.height) {
    throw Error('โมเดลลบพื้นหลังไม่ส่ง Mask กลับมา');
  }
  // Extract single-channel grayscale bytes from mask RawImage
  const mPixels = maskObj.width * maskObj.height;
  const mChan = Math.max(1, Math.round(maskObj.data.length / mPixels));
  const maskGray = new Uint8Array(mPixels);
  for (let i = 0; i < mPixels; i++) {
    maskGray[i] = maskObj.data[i * mChan];
  }

  const profile = QUALITY_PROFILES[o.quality] || QUALITY_PROFILES.pro;
  const imgData = sCtx.getImageData(0, 0, w, h);
  const refined = applyMaskRefinement(imgData.data, w, h, maskGray, maskObj.width, maskObj.height, profile);
  imgData.data.set(refined);
  sCtx.putImageData(imgData, 0, 0);

  const cropBox = o.trim ? autoTrimRect(refined, w, h) : { x: 0, y: 0, w, h };
  const outCanvas = document.createElement('canvas');
  outCanvas.width = cropBox.w;
  outCanvas.height = cropBox.h;
  const oCtx = outCanvas.getContext('2d');

  if (o.mode === 'color') {
    const [r, g, b] = parseHexColor(o.background || '#ffffff');
    oCtx.fillStyle = `rgb(${r},${g},${b})`;
    oCtx.fillRect(0, 0, cropBox.w, cropBox.h);
  } else if (o.mode === 'studio') {
    // Clean soft studio backdrop gradient for AI Edit replace-bg fallback
    const grad = oCtx.createRadialGradient(
      cropBox.w * 0.5, cropBox.h * 0.35, Math.min(cropBox.w, cropBox.h) * 0.1,
      cropBox.w * 0.5, cropBox.h * 0.5, Math.max(cropBox.w, cropBox.h) * 0.78
    );
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.65, '#f2f4f8');
    grad.addColorStop(1, '#dde3ec');
    oCtx.fillStyle = grad;
    oCtx.fillRect(0, 0, cropBox.w, cropBox.h);
  }
  oCtx.drawImage(srcCanvas, cropBox.x, cropBox.y, cropBox.w, cropBox.h, 0, 0, cropBox.w, cropBox.h);
  srcCanvas.width = srcCanvas.height = 1;

  const fmt = o.format === 'jpg' ? 'jpg' : o.format === 'webp' ? 'webp' : 'png';
  const mime = fmt === 'jpg' ? 'image/jpeg' : fmt === 'webp' ? 'image/webp' : 'image/png';
  const blob = await canvasToBlob(outCanvas, mime, fmt === 'png' ? undefined : 0.95);
  outCanvas.width = outCanvas.height = 1;

  return {
    blob,
    name: `iHatePDF-image-remove-bg.${fmt}`,
    note: `✨ ลบพื้นหลังฟรีบนเบราว์เซอร์ 24 ชม. ด้วย ${label} (ไม่ต้องใช้ Docker Desktop${cachedModelId ? ` · ${cachedModelId}` : ''})`,
  };
}
