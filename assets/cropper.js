// Interactive post-processing image cropper with touch/mouse drag, aspect presets, and alpha auto-trim.
export function detectAlphaBounds(rgba, w, h, pad = 8, threshold = 10) {
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (rgba[(row + x) * 4 + 3] > threshold) {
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

export function clampRect(r, maxW, maxH) {
  const w = Math.max(8, Math.min(maxW, Math.round(r.w)));
  const h = Math.max(8, Math.min(maxH, Math.round(r.h)));
  const x = Math.max(0, Math.min(maxW - w, Math.round(r.x)));
  const y = Math.max(0, Math.min(maxH - h, Math.round(r.y)));
  return { x, y, w, h };
}

export async function createPostCropper(sourceBlob, filename, { checker = true, onApply, onReset } = {}) {
  const bm = await createImageBitmap(sourceBlob);
  const imgW = bm.width, imgH = bm.height;

  // Read RGBA once for fast Auto-Trim subject bounding-box detection
  const probeCanvas = document.createElement('canvas');
  const probeScale = Math.min(1, 1024 / Math.max(imgW, imgH));
  probeCanvas.width = Math.max(1, Math.round(imgW * probeScale));
  probeCanvas.height = Math.max(1, Math.round(imgH * probeScale));
  const pCtx = probeCanvas.getContext('2d', { willReadFrequently: true });
  pCtx.drawImage(bm, 0, 0, probeCanvas.width, probeCanvas.height);
  const probeData = pCtx.getImageData(0, 0, probeCanvas.width, probeCanvas.height).data;
  let hasTransparency = false;
  for (let i = 3; i < probeData.length; i += 4) {
    if (probeData[i] < 250) { hasTransparency = true; break; }
  }
  const autoBoxSmall = detectAlphaBounds(probeData, probeCanvas.width, probeCanvas.height, Math.round(8 * probeScale));
  const autoBox = clampRect({
    x: autoBoxSmall.x / probeScale,
    y: autoBoxSmall.y / probeScale,
    w: autoBoxSmall.w / probeScale,
    h: autoBoxSmall.h / probeScale,
  }, imgW, imgH);
  probeCanvas.width = probeCanvas.height = 1;

  const el = (tag, cls, txt) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (txt !== undefined) n.textContent = txt;
    return n;
  };

  let rect = { x: 0, y: 0, w: imgW, h: imgH };
  let ratio = null; // null = free, or number (width/height)
  const previewUrl = URL.createObjectURL(sourceBlob);

  const panel = el('div', 'cropper-panel');
  const topBar = el('div', 'cropper-bar');
  const presetsWrap = el('div', 'cropper-presets');
  const ratioDefs = [
    ['อิสระ', null],
    ['1:1', 1],
    ['4:5', 4 / 5],
    ['3:4', 3 / 4],
    ['16:9', 16 / 9],
  ];
  const presetBtns = [];
  for (const [label, rVal] of ratioDefs) {
    const b = el('button', 'crop-chip' + (rVal === null ? ' active' : ''), label);
    b.type = 'button';
    b.onclick = () => {
      ratio = rVal;
      for (const pb of presetBtns) pb.classList.toggle('active', pb === b);
      if (ratio) {
        // Fit centered rectangle with chosen aspect ratio inside current rect
        let nw = rect.w, nh = Math.round(nw / ratio);
        if (nh > rect.h) { nh = rect.h; nw = Math.round(nh * ratio); }
        if (nw > imgW) { nw = imgW; nh = Math.round(nw / ratio); }
        if (nh > imgH) { nh = imgH; nw = Math.round(nh * ratio); }
        rect = clampRect({
          x: rect.x + (rect.w - nw) / 2,
          y: rect.y + (rect.h - nh) / 2,
          w: nw,
          h: nh,
        }, imgW, imgH);
        renderBox();
      }
    };
    presetBtns.push(b);
    presetsWrap.append(b);
  }
  topBar.append(presetsWrap);

  if (hasTransparency) {
    const autoBtn = el('button', 'outline crop-auto-btn', '✨ ตัดขอบว่างอัตโนมัติ');
    autoBtn.type = 'button';
    autoBtn.onclick = () => {
      ratio = null;
      for (const pb of presetBtns) pb.classList.toggle('active', pb === presetBtns[0]);
      rect = { ...autoBox };
      renderBox();
    };
    topBar.append(autoBtn);
  }

  const stage = el('div', 'crop-stage' + (checker ? ' checker' : ''));
  const img = el('img', 'crop-img');
  img.src = previewUrl;
  img.alt = 'พื้นที่ครอปภาพ';
  img.draggable = false;

  const box = el('div', 'crop-box');
  box.dataset.action = 'move';
  for (const handle of ['nw', 'ne', 'sw', 'se', 'n', 's', 'w', 'e']) {
    const h = el('span', 'crop-handle h-' + handle);
    h.dataset.action = handle;
    box.append(h);
  }
  stage.append(img, box);

  const info = el('div', 'crop-info');
  const actions = el('div', 'crop-actions');
  const applyBtn = el('button', 'primary crop-apply-btn', '✓ ใช้ภาพที่ครอปนี้');
  applyBtn.type = 'button';
  const resetBtn = el('button', 'outline crop-reset-btn', '↩ คืนค่าเต็มภาพ');
  resetBtn.type = 'button';
  actions.append(applyBtn, resetBtn);

  panel.append(topBar, stage, info, actions);

  function renderBox() {
    box.style.left = (rect.x / imgW) * 100 + '%';
    box.style.top = (rect.y / imgH) * 100 + '%';
    box.style.width = (rect.w / imgW) * 100 + '%';
    box.style.height = (rect.h / imgH) * 100 + '%';
    info.textContent = `พื้นที่ครอป: ${rect.w} × ${rect.h} px (X: ${rect.x}, Y: ${rect.y})`;
  }
  renderBox();

  // Pointer drag & resize handling (mouse + touch)
  let drag = null;
  stage.addEventListener('pointerdown', (e) => {
    const action = e.target?.dataset?.action;
    if (!action) return;
    e.preventDefault();
    const bounds = stage.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    drag = {
      action,
      startX: e.clientX,
      startY: e.clientY,
      startRect: { ...rect },
      scaleX: imgW / bounds.width,
      scaleY: imgH / bounds.height,
    };
    stage.setPointerCapture?.(e.pointerId);
  });

  stage.addEventListener('pointermove', (e) => {
    if (!drag) return;
    e.preventDefault();
    const dx = (e.clientX - drag.startX) * drag.scaleX;
    const dy = (e.clientY - drag.startY) * drag.scaleY;
    const s = drag.startRect;
    let { x, y, w, h } = s;
    const act = drag.action;

    if (act === 'move') {
      x = Math.max(0, Math.min(imgW - w, s.x + dx));
      y = Math.max(0, Math.min(imgH - h, s.y + dy));
    } else {
      let x0 = s.x, y0 = s.y, x1 = s.x + s.w, y1 = s.y + s.h;
      if (act.includes('w')) x0 = Math.max(0, Math.min(x1 - 16, s.x + dx));
      if (act.includes('e')) x1 = Math.min(imgW, Math.max(x0 + 16, s.x + s.w + dx));
      if (act.includes('n')) y0 = Math.max(0, Math.min(y1 - 16, s.y + dy));
      if (act.includes('s')) y1 = Math.min(imgH, Math.max(y0 + 16, s.y + s.h + dy));
      w = x1 - x0;
      h = y1 - y0;
      if (ratio) {
        if (act === 'n' || act === 's') {
          w = Math.min(imgW, Math.max(16, h * ratio));
          x0 = Math.max(0, Math.min(imgW - w, s.x + (s.w - w) / 2));
        } else {
          h = Math.min(imgH, Math.max(16, w / ratio));
          if (act.includes('n')) y0 = Math.max(0, y1 - h);
          if (y0 + h > imgH) { h = imgH - y0; w = h * ratio; }
          if (act.includes('w')) x0 = Math.max(0, x1 - w);
        }
      }
      x = x0; y = y0;
    }
    rect = clampRect({ x, y, w, h }, imgW, imgH);
    renderBox();
  });

  const endDrag = () => { drag = null; };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);

  applyBtn.onclick = async () => {
    applyBtn.disabled = true;
    try {
      const outCanvas = document.createElement('canvas');
      outCanvas.width = rect.w;
      outCanvas.height = rect.h;
      const ctx = outCanvas.getContext('2d');
      ctx.drawImage(bm, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
      const croppedBlob = await new Promise((resolve, reject) =>
        outCanvas.toBlob((b) => (b ? resolve(b) : reject(Error('สร้างภาพที่ครอปไม่สำเร็จ'))), 'image/png')
      );
      outCanvas.width = outCanvas.height = 1;
      const stem = filename.replace(/\.png$/i, '');
      onApply?.(croppedBlob, `${stem}-cropped.png`, { ...rect });
    } finally {
      applyBtn.disabled = false;
    }
  };

  resetBtn.onclick = () => {
    ratio = null;
    for (const pb of presetBtns) pb.classList.toggle('active', pb === presetBtns[0]);
    rect = { x: 0, y: 0, w: imgW, h: imgH };
    renderBox();
    onReset?.();
  };

  const cleanup = () => {
    bm.close();
    URL.revokeObjectURL(previewUrl);
  };

  return { element: panel, cleanup };
}
