// Browser-local AI Image Enhancement (Real-ESRGAN v3 ONNX via onnxruntime-web WebGPU/WASM).
// 100% free, 24/7 available on GitHub Pages, zero server uploads, zero timeouts.
const ORT_VER = '1.21.0';
const ORT_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VER}/dist/`;
const ORT_URL = ORT_BASE + 'ort.all.min.mjs';
const MAX_SIDE = 4096;
const MAX_WORK_PIXELS = 8_500_000;
const RESOLUTION_SIDES = { '1080p': 1920, '2k': 2560, '4k': 3840 };

const PRESETS = {
  studio:   { wb: 0.40, shadow: 0.22, rolloff: 0.16, gamma: 1.03, contrast: 0.52, vibrance: 0.26, warmth: 0.03, model: 'general' },
  auto:     { wb: 0.35, shadow: 0.14, rolloff: 0.08, gamma: 1.0,  contrast: 0.40, vibrance: 0.16, warmth: 0.0,  model: 'general' },
  anime:    { wb: 0.0,  shadow: 0.0,  rolloff: 0.0,  gamma: 1.0,  contrast: 0.0,  vibrance: 0.0,  warmth: 0.0,  model: 'anime'   },
  portrait: { wb: 0.25, shadow: 0.18, rolloff: 0.14, gamma: 1.04, contrast: 0.30, vibrance: 0.14, warmth: 0.03, model: 'general' },
  lowlight: { wb: 0.30, shadow: 0.42, rolloff: 0.12, gamma: 1.26, contrast: 0.45, vibrance: 0.18, warmth: 0.02, model: 'general' },
  document: { wb: 0.60, shadow: 0.04, rolloff: 0.0,  gamma: 1.0,  contrast: 0.80, vibrance: 0.0,  warmth: 0.0,  model: 'anime'   },
};

const MODEL_PATHS = {
  anime: new URL('./models/realesr-animevideov3.onnx', import.meta.url).href,
  general: new URL('./models/realesr-general-x4v3.onnx', import.meta.url).href,
};

let ortPromise = null;
const sessionCache = new Map();

function loadOrt() {
  if (!ortPromise) {
    ortPromise = import(ORT_URL)
      .then((m) => {
        const ort = m.default || m;
        ort.env.wasm.wasmPaths = ORT_BASE;
        // GitHub Pages has no COOP/COEP headers, so keep WASM single-threaded to avoid SharedArrayBuffer errors.
        ort.env.wasm.numThreads = 1;
        ort.env.wasm.proxy = false;
        return ort;
      })
      .catch(() => {
        ortPromise = null;
        throw Error('โหลดไลบรารี AI (onnxruntime-web) จาก CDN ไม่สำเร็จ กรุณาตรวจสอบอินเทอร์เน็ต');
      });
  }
  return ortPromise;
}

async function createWasmSession(ort, modelBytes, progress) {
  progress(18, 'กำลังเตรียมโมเดล AI บน CPU (WASM)…');
  const sess = await ort.InferenceSession.create(modelBytes, { executionProviders: ['wasm'] });
  return { ort, sess, ep: 'wasm', modelBytes };
}

async function getSession(kind, progress, forceWasm = false) {
  const cached = sessionCache.get(kind);
  if (cached && (!forceWasm || cached.ep === 'wasm')) return cached;
  const ort = await loadOrt();
  let modelBytes = cached?.modelBytes;
  if (!modelBytes) {
    progress(12, `กำลังดาวน์โหลดโมเดล AI (${kind === 'anime' ? '2.4' : '4.7'} MB · โหลดครั้งเดียว)…`);
    const res = await fetch(MODEL_PATHS[kind]);
    if (!res.ok) throw Error('โหลดไฟล์โมเดล AI ไม่สำเร็จ');
    modelBytes = new Uint8Array(await res.arrayBuffer());
  }

  let entry = null;
  if (!forceWasm && typeof navigator !== 'undefined' && navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) {
        progress(18, 'กำลังทดสอบโมเดล AI บน GPU (WebGPU)…');
        const sess = await ort.InferenceSession.create(modelBytes, { executionProviders: ['webgpu'] });
        // Probe actual inference (catches WebGPU Clip/Resize kernel issues before processing).
        const probe = new ort.Tensor('float32', new Float32Array(3 * 64 * 64), [1, 3, 64, 64]);
        try {
          const out = await sess.run({ [sess.inputNames[0]]: probe });
          out[sess.outputNames[0]]?.dispose?.();
          entry = { ort, sess, ep: 'webgpu', modelBytes };
        } catch {
          sess.release?.().catch(() => {});
          entry = null;
        } finally {
          probe.dispose?.();
        }
      }
    } catch {
      entry = null;
    }
  }
  if (!entry) {
    entry = await createWasmSession(ort, modelBytes, progress);
  }
  // Keep at most one model in memory on mobile/low-RAM devices.
  for (const [k, old] of sessionCache.entries()) {
    if (old.sess !== entry.sess) old.sess.release?.().catch(() => {});
    sessionCache.delete(k);
  }
  sessionCache.set(kind, entry);
  return entry;
}

export function enhanceTargetSize(w, h, upscaleMode) {
  const targetSide = RESOLUTION_SIDES[upscaleMode] || 3840;
  const scale = Math.min(6, targetSide / Math.max(w, h), Math.sqrt(MAX_WORK_PIXELS / Math.max(1, w * h)));
  if (scale <= 1.01) return [w, h];
  return [Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale))];
}

function polishToneAndColor(rgba, w, h, cfg) {
  if (!cfg.wb && !cfg.shadow && cfg.gamma === 1 && !cfg.contrast && !cfg.vibrance) return;
  const n = w * h;
  // 1. Neutral-zone white balance (ignores saturated backgrounds/skies)
  let gr = 1, gg = 1, gb = 1;
  if (cfg.wb > 0) {
    let sr = 0, sg = 0, sb = 0, cnt = 0;
    for (let i = 0; i < n; i++) {
      const idx = i * 4;
      const r = rgba[idx] / 255, g = rgba[idx + 1] / 255, b = rgba[idx + 2] / 255;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const sat = mx > 1e-4 ? (mx - mn) / mx : 0;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (sat < 0.25 && lum > 0.15 && lum < 0.94) {
        sr += r; sg += g; sb += b; cnt++;
      }
    }
    if (cnt >= Math.max(256, Math.floor(n * 0.02))) {
      const mr = sr / cnt, mg = sg / cnt, mb = sb / cnt;
      const avg = (mr + mg + mb) / 3;
      if (avg > 1e-4 && mr > 1e-4 && mg > 1e-4 && mb > 1e-4) {
        gr = 1 + (Math.min(1.10, Math.max(0.90, avg / mr)) - 1) * cfg.wb;
        gg = 1 + (Math.min(1.10, Math.max(0.90, avg / mg)) - 1) * cfg.wb;
        gb = 1 + (Math.min(1.10, Math.max(0.90, avg / mb)) - 1) * cfg.wb;
      }
    }
  }

  // 2. Histogram for 1% - 99% soft percentile contrast stretch
  const hist = new Uint32Array(256);
  const invGamma = 1 / Math.max(0.5, cfg.gamma);
  for (let i = 0; i < n; i++) {
    const idx = i * 4;
    const r = Math.min(1, (rgba[idx] / 255) * gr);
    const g = Math.min(1, (rgba[idx + 1] / 255) * gg);
    const b = Math.min(1, (rgba[idx + 2] / 255) * gb);
    let y = 0.299 * r + 0.587 * g + 0.114 * b;
    if (cfg.gamma !== 1) y = Math.pow(y, invGamma);
    if (cfg.shadow > 0) y = Math.min(1, y + cfg.shadow * (1 - y) * (1 - y) * y);
    hist[Math.min(255, Math.max(0, Math.round(y * 255)))]++;
  }
  let lo = 0, hi = 255, acc = 0;
  const loTarget = n * 0.01, hiTarget = n * 0.99;
  for (let b = 0; b < 256; b++) {
    acc += hist[b];
    if (acc < loTarget) lo = b;
    if (acc < hiTarget) hi = b;
  }
  const loF = lo / 255, hiF = hi / 255, span = hiF - loF;

  // 3. Apply tone + vibrance per pixel
  for (let i = 0; i < n; i++) {
    const idx = i * 4;
    let r = Math.min(1, (rgba[idx] / 255) * gr);
    let g = Math.min(1, (rgba[idx + 1] / 255) * gg);
    let b = Math.min(1, (rgba[idx + 2] / 255) * gb);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    let ny = lum;
    if (cfg.gamma !== 1) ny = Math.pow(ny, invGamma);
    if (cfg.shadow > 0) ny = Math.min(1, ny + cfg.shadow * (1 - ny) * (1 - ny) * ny);
    if (cfg.rolloff > 0 && ny > 0.72) {
      const hm = (ny - 0.72) / 0.28;
      ny = Math.max(0, ny - cfg.rolloff * hm * hm * (1 - ny * 0.65));
    }
    if (cfg.contrast > 0 && span > 0.05) {
      const stretched = Math.min(1, Math.max(0, (ny - loF) / span));
      ny = ny * (1 - cfg.contrast * 0.55) + stretched * (cfg.contrast * 0.55);
    }
    const ratio = lum > 1e-4 ? Math.min(3, Math.max(0.25, ny / lum)) : 1;
    r = Math.min(1, r * ratio + (lum <= 1e-4 ? ny : 0));
    g = Math.min(1, g * ratio + (lum <= 1e-4 ? ny : 0));
    b = Math.min(1, b * ratio + (lum <= 1e-4 ? ny : 0));

    if (cfg.vibrance > 0) {
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const sat = mx > 1e-4 ? (mx - mn) / mx : 0;
      const isSkin = r > g && g > b && sat > 0.12 && sat < 0.55 ? 0.55 : 1;
      const boost = 1 + cfg.vibrance * isSkin * (1 - sat);
      const gy = 0.299 * r + 0.587 * g + 0.114 * b;
      r = Math.min(1, Math.max(0, gy + (r - gy) * boost));
      g = Math.min(1, Math.max(0, gy + (g - gy) * boost));
      b = Math.min(1, Math.max(0, gy + (b - gy) * boost));
    }
    if (cfg.warmth > 0) {
      const mid = 4 * ny * (1 - ny);
      r = Math.min(1, r + cfg.warmth * mid * 0.5);
      b = Math.max(0, b - cfg.warmth * mid * 0.35);
    }
    rgba[idx] = Math.round(r * 255);
    rgba[idx + 1] = Math.round(g * 255);
    rgba[idx + 2] = Math.round(b * 255);
  }
}

export async function runLocalEnhance(file, o, progress = () => {}) {
  const preset = PRESETS[o.preset] ? o.preset : 'studio';
  const cfg = PRESETS[preset];
  const upscaleMode = RESOLUTION_SIDES[o.upscale] ? o.upscale : '4k';
  const fmt = ['jpg', 'png', 'webp'].includes(o.format) ? o.format : 'jpg';
  const mime = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[fmt];

  progress(5, 'กำลังอ่านรูปภาพ…');
  let im;
  try {
    im = await createImageBitmap(file);
  } catch {
    throw Error('เปิดรูปภาพไม่ได้ เบราว์เซอร์อาจไม่รองรับรูปแบบนี้');
  }
  const origW = im.width, origH = im.height;
  if (origW * origH > 30_000_000 || Math.max(origW, origH) > 12000) {
    im.close();
    throw Error('ขนาดภาพต้องไม่เกิน 12,000 พิกเซลต่อด้าน และ 30 ล้านพิกเซล');
  }

  let { ort, sess, ep } = await getSession(cfg.model, progress);
  const maxInputPixels = ep === 'webgpu' ? 1_000_000 : 480_000;
  let inW = origW, inH = origH;
  if (inW * inH > maxInputPixels) {
    const s = Math.sqrt(maxInputPixels / (inW * inH));
    inW = Math.max(1, Math.round(inW * s));
    inH = Math.max(1, Math.round(inH * s));
  }

  const [targetW, targetH] = enhanceTargetSize(origW, origH, upscaleMode);
  const inCanvas = document.createElement('canvas');
  inCanvas.width = inW;
  inCanvas.height = inH;
  const inCtx = inCanvas.getContext('2d', { willReadFrequently: true });
  inCtx.imageSmoothingQuality = 'high';
  inCtx.drawImage(im, 0, 0, inW, inH);
  const imgData = inCtx.getImageData(0, 0, inW, inH);
  const rgba = imgData.data;

  // Check if source has meaningful transparency
  let hasAlpha = false;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] < 255) { hasAlpha = true; break; }
  }

  // Neutral-zone tone & color polish before AI 4x super-resolution
  polishToneAndColor(rgba, inW, inH, cfg);

  const scale = 4;
  const outW = inW * scale, outH = inH * scale;
  const srCanvas = document.createElement('canvas');
  srCanvas.width = outW;
  srCanvas.height = outH;
  const srCtx = srCanvas.getContext('2d');

  const tile = ep === 'webgpu' ? 192 : 256;
  const pad = 8;
  let inpName = sess.inputNames[0];
  let outName = sess.outputNames[0];

  const ys = [];
  for (let y = 0; y < inH; y += tile) ys.push(y);
  const xs = [];
  for (let x = 0; x < inW; x += tile) xs.push(x);
  const totalTiles = ys.length * xs.length;
  let done = 0;

  try {
    for (const y0 of ys) {
      const y1 = Math.min(inH, y0 + tile);
      const py0 = Math.max(0, y0 - pad);
      const py1 = Math.min(inH, y1 + pad);
      const ph = py1 - py0;

      for (const x0 of xs) {
        const x1 = Math.min(inW, x0 + tile);
        const px0 = Math.max(0, x0 - pad);
        const px1 = Math.min(inW, x1 + pad);
        const pw = px1 - px0;

        const plane = pw * ph;
        const inputData = new Float32Array(3 * plane);
        for (let py = 0; py < ph; py++) {
          const srcRow = (py0 + py) * inW + px0;
          const dstRow = py * pw;
          for (let px = 0; px < pw; px++) {
            const si = (srcRow + px) * 4;
            const di = dstRow + px;
            inputData[di] = rgba[si] / 255;
            inputData[plane + di] = rgba[si + 1] / 255;
            inputData[2 * plane + di] = rgba[si + 2] / 255;
          }
        }

        let tensor = new ort.Tensor('float32', inputData, [1, 3, ph, pw]);
        let outputs;
        try {
          outputs = await sess.run({ [inpName]: tensor });
        } catch (err) {
          if (ep !== 'webgpu') throw err;
          // Runtime WebGPU failure on larger tile: seamlessly fall back to WASM and retry this tile.
          const fallback = await getSession(cfg.model, progress, true);
          ort = fallback.ort; sess = fallback.sess; ep = fallback.ep;
          inpName = sess.inputNames[0]; outName = sess.outputNames[0];
          tensor.dispose?.();
          tensor = new ort.Tensor('float32', inputData, [1, 3, ph, pw]);
          outputs = await sess.run({ [inpName]: tensor });
        }
        const outTensor = outputs[outName];
        const outData = outTensor.data;
        const oh = ph * scale, ow = pw * scale;
        const oPlane = ow * oh;

        const cw = (x1 - x0) * scale, ch = (y1 - y0) * scale;
        const cy0 = (y0 - py0) * scale, cx0 = (x0 - px0) * scale;
        const tileImg = srCtx.createImageData(cw, ch);
        const td = tileImg.data;

        for (let ty = 0; ty < ch; ty++) {
          const oRow = (cy0 + ty) * ow + cx0;
          const dRow = ty * cw;
          for (let tx = 0; tx < cw; tx++) {
            const oi = oRow + tx;
            const di = (dRow + tx) * 4;
            td[di] = Math.min(255, Math.max(0, Math.round(outData[oi] * 255)));
            td[di + 1] = Math.min(255, Math.max(0, Math.round(outData[oPlane + oi] * 255)));
            td[di + 2] = Math.min(255, Math.max(0, Math.round(outData[2 * oPlane + oi] * 255)));
            td[di + 3] = 255;
          }
        }
        srCtx.putImageData(tileImg, x0 * scale, y0 * scale);
        outTensor.dispose?.();
        tensor.dispose?.();

        done++;
        progress(20 + Math.round((72 * done) / totalTiles), `AI (${ep.toUpperCase()}) กำลังขยายคมชัด ${done}/${totalTiles} ส่วน…`);
        // Yield to browser so UI stays responsive and progress bar animates smoothly.
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    progress(94, 'กำลังปรับขนาดปลายทางและบันทึกไฟล์…');
    const finalCanvas = document.createElement('canvas');
    finalCanvas.width = targetW;
    finalCanvas.height = targetH;
    const fCtx = finalCanvas.getContext('2d');
    fCtx.imageSmoothingQuality = 'high';

    if (fmt === 'jpg') {
      fCtx.fillStyle = '#ffffff';
      fCtx.fillRect(0, 0, targetW, targetH);
    }

    if (hasAlpha && fmt !== 'jpg') {
      // Composite upscaled RGB masked by original alpha cleanly.
      fCtx.drawImage(im, 0, 0, targetW, targetH);
      fCtx.globalCompositeOperation = 'source-in';
      fCtx.drawImage(srCanvas, 0, 0, targetW, targetH);
      fCtx.globalCompositeOperation = 'source-over';
    } else if (hasAlpha && fmt === 'jpg') {
      const alphaTmp = document.createElement('canvas');
      alphaTmp.width = targetW;
      alphaTmp.height = targetH;
      const aCtx = alphaTmp.getContext('2d');
      aCtx.imageSmoothingQuality = 'high';
      aCtx.drawImage(im, 0, 0, targetW, targetH);
      aCtx.globalCompositeOperation = 'source-in';
      aCtx.drawImage(srCanvas, 0, 0, targetW, targetH);
      fCtx.drawImage(alphaTmp, 0, 0);
      alphaTmp.width = alphaTmp.height = 1;
    } else {
      fCtx.drawImage(srCanvas, 0, 0, targetW, targetH);
    }

    const blob = await new Promise((resolve, reject) =>
      finalCanvas.toBlob((b) => (b ? resolve(b) : reject(Error('บันทึกไฟล์ภาพไม่สำเร็จ'))), mime, fmt === 'png' ? undefined : 0.95)
    );
    finalCanvas.width = finalCanvas.height = 1;
    const stem = file.name.replace(/\.[^.]+$/, '').replace(/[\\/\x00-\x1f]/g, '_').slice(0, 120) || 'image';
    return {
      blob,
      name: `${stem}-${upscaleMode}.${fmt}`,
      note: `⚡ ประมวลผล AI บนเครื่อง (${ep === 'webgpu' ? 'GPU WebGPU' : 'CPU WASM'}) · ฟรี 24 ชม. ไม่อัปโหลดภาพ`,
    };
  } finally {
    im.close();
    inCanvas.width = inCanvas.height = 1;
    srCanvas.width = srCanvas.height = 1;
  }
}
