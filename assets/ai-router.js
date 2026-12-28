// Smooth, Free-Tier Multi-Provider AI Router (Browser-native, zero Docker Desktop, zero paid billing).
// Paces tokens sequentially with Retry-After + exponential backoff + model/provider fallback chains.

export const GEMINI_KEY_STORAGE = 'ihatepdf-gemini-key';
export const OPENROUTER_KEY_STORAGE = 'ihatepdf-openrouter-key';
export const HF_KEY_STORAGE = 'ihatepdf-hf-token';

const GEMINI_INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';

// Verified live Free-Tier models (no paid billing required):
export const FREE_MODELS = {
  geminiText: [
    'gemini-3.1-flash-lite',
    'gemini-3.5-flash-lite',
    'gemini-3.5-flash',
    'gemini-flash-lite-latest',
  ],
  geminiVision: [
    'gemini-3.1-flash-lite',
    'gemini-3.5-flash-lite',
    'gemini-3.5-flash',
  ],
  // Attempted only when a user supplies a billing-enabled Gemini key; Free Tier limit: 0 is skipped instantly.
  geminiImage: [
    'gemini-3.1-flash-lite-image',
    'gemini-nano-banana-2.1',
  ],
  // Verified live OpenRouter strictly `:free` models (zero cost, no credit card required)
  openrouterText: [
    'openrouter/free',
    'nvidia/nemotron-3.5-lightning:free',
    'google/gemma-4-31b-it:free',
    'google/gemma-4-26b-a4b-it:free',
    'nvidia/nemotron-3-ultra-550b-a55b:free',
    'z-ai/glm-5.3:free',
  ],
  openrouterVision: [
    'nvidia/nemotron-3.5-super-vl:free',
    'google/gemma-4-31b-it:free',
    'google/gemma-4-26b-a4b-it:free',
    'openrouter/free',
  ],
};

const LANG_NAMES = {
  auto: 'auto-detected language',
  th: 'Thai',
  en: 'English',
  zh: 'Chinese',
  ja: 'Japanese',
};

const AI_EDIT_PROMPTS = {
  'remove-object': 'Remove unwanted background people, distractions, or clutter cleanly and naturally, seamlessly filling the area to match the surrounding scene. Keep the main subject unchanged.',
  'replace-bg': 'Replace the background with a clean, soft-lit professional studio backdrop while keeping the main subject sharp, natural, and unaltered.',
  'studio-enhance': 'Enhance lighting, dynamic range, sharpness, and color grading like a professional studio retouch while strictly preserving the original subject identity, facial features, and text.',
  'restore': 'Restore and clean up compression artifacts, blur, scratches, and low-light noise while keeping natural details and accurate colors.',
};

// Smooth per-provider pacing keeps requests comfortably under Free-Tier RPM/TPM caps.
const pacerState = {
  gemini:     { lastAt: 0, minGapMs: 4500, badKey: false },
  openrouter: { lastAt: 0, minGapMs: 3600, badKey: false },
};
const modelCooldown = new Map(); // key: "provider:model" -> timestamp ms

export function getSavedKeys() {
  return {
    gemini: (localStorage.getItem(GEMINI_KEY_STORAGE) || '').trim(),
    openrouter: (localStorage.getItem(OPENROUTER_KEY_STORAGE) || '').trim(),
    hf: (localStorage.getItem(HF_KEY_STORAGE) || '').trim(),
  };
}

export function resetKeyHealth() {
  pacerState.gemini.badKey = false;
  pacerState.openrouter.badKey = false;
  pacerState.gemini.minGapMs = 4500;
  pacerState.openrouter.minGapMs = 3600;
  modelCooldown.clear();
}

async function sleepWithCountdown(ms, message, progress, pct) {
  const end = Date.now() + Math.max(0, ms);
  while (Date.now() < end) {
    const left = Math.ceil((end - Date.now()) / 1000);
    if (progress && message && left > 0) {
      progress(pct, `${message} (${left} วิ)…`);
    }
    await new Promise((r) => setTimeout(r, Math.min(1000, Math.max(50, end - Date.now()))));
  }
}

async function paceProvider(provider, progress, pct) {
  const st = pacerState[provider];
  if (!st) return;
  const elapsed = Date.now() - st.lastAt;
  const waitMs = st.minGapMs - elapsed;
  if (waitMs > 150) {
    await sleepWithCountdown(waitMs, '⏳ เว้นจังหวะ Token อัตโนมัติเพื่อกัน Error Free-Tier', progress, pct);
  }
  st.lastAt = Date.now();
}

function parseRetryDelayMs(res, errText, attempt) {
  const ra = res?.headers?.get?.('retry-after');
  if (ra) {
    const secs = Number(ra);
    if (Number.isFinite(secs) && secs > 0) return Math.min(65000, secs * 1000 + 800);
    const dt = Date.parse(ra);
    if (!Number.isNaN(dt) && dt > Date.now()) return Math.min(65000, dt - Date.now() + 800);
  }
  const m = String(errText || '').match(/retry(?:\s+in|\s+after)?\s*[:=]?\s*"?(\d+(?:\.\d+)?)\s*s/i);
  if (m) return Math.min(65000, Math.ceil(Number(m[1]) * 1000) + 1200);
  return Math.min(45000, 4000 * Math.pow(2, attempt));
}

function classifyFailure(status, msg) {
  const text = String(msg || '');
  if (status === 401 || status === 403) return 'bad_key';
  if (status === 402) return 'no_credit';
  if (status === 404) return 'skip_model';
  if (status === 400 && !/temporar|try again/i.test(text)) return 'skip_model';
  if (status === 429 && /limit:\s*0|zero\s+quota|not\s+available\s+on\s+free/i.test(text)) return 'skip_model';
  if (status === 429) return 'retry_rate';
  if ([408, 500, 502, 503, 504, 529].includes(status)) return 'retry_server';
  return 'skip_model';
}

function extractGeminiText(data) {
  if (typeof data?.output_text === 'string' && data.output_text.trim()) return data.output_text.trim();
  const items = [
    ...(data?.outputs || []),
    ...((data?.steps || []).filter((s) => s?.type === 'model_output').flatMap((s) => s?.content || [])),
  ];
  return items
    .filter((it) => it?.type === 'text' && it?.text)
    .map((it) => it.text)
    .join('\n')
    .trim();
}

function extractGeminiImage(data) {
  if (data?.output_image?.data) return data.output_image.data;
  const items = [
    ...(data?.outputs || []),
    ...((data?.steps || []).filter((s) => s?.type === 'model_output').flatMap((s) => s?.content || [])),
  ];
  const img = items.reverse().find((it) => it?.type === 'image' && it?.data);
  return img?.data || null;
}

async function callGeminiOnce(key, model, inputPayload, { timeoutMs = 90000, responseModalities } = {}) {
  const body = { model, input: inputPayload, store: false };
  if (responseModalities?.length) body.response_modalities = responseModalities;
  const res = await fetch(GEMINI_INTERACTIONS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const raw = await res.text();
  let json = null;
  try { json = JSON.parse(raw); } catch {}
  if (!res.ok) {
    const msg = json?.error?.message || raw.slice(0, 260) || `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.res = res;
    err.raw = raw;
    throw err;
  }
  return json;
}

async function callOpenRouterOnce(key, model, messages, { timeoutMs = 90000, maxTokens = 4096 } = {}) {
  const res = await fetch(OPENROUTER_CHAT_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${key}`,
      'HTTP-Referer': typeof location !== 'undefined' ? location.origin : 'https://thegoodofficeboy.github.io',
      'X-Title': 'iHatePDF Free-Tier AI',
    },
    body: JSON.stringify({ model, messages, max_tokens: maxTokens }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const raw = await res.text();
  let json = null;
  try { json = JSON.parse(raw); } catch {}
  if (!res.ok) {
    const msg = json?.error?.message || raw.slice(0, 260) || `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.res = res;
    err.raw = raw;
    throw err;
  }
  const content = json?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('\n').trim();
  }
  return '';
}

async function runWithProviderChain(candidates, fn, { progress, pct = 20, maxRetries = 2 } = {}) {
  const errors = [];
  for (const cand of candidates) {
    const st = pacerState[cand.provider];
    if (st?.badKey) continue;
    const coolKey = `${cand.provider}:${cand.model}`;
    const coolUntil = modelCooldown.get(coolKey) || 0;
    if (coolUntil > Date.now() && candidates.length > 1) continue;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      await paceProvider(cand.provider, progress, pct);
      try {
        const result = await fn(cand);
        return { result, provider: cand.provider, model: cand.model };
      } catch (e) {
        const isNetOrTimeout = e?.name === 'TimeoutError' || e?.name === 'AbortError' || e instanceof TypeError;
        const status = e?.status || (isNetOrTimeout ? 504 : 0);
        const msg = e?.message || String(e);
        const kind = isNetOrTimeout ? 'retry_server' : classifyFailure(status, msg);
        errors.push(`${cand.provider}/${cand.model}: ${msg.slice(0, 140)}`);

        if (kind === 'bad_key') {
          if (st) st.badKey = true;
          break;
        }
        if (kind === 'no_credit' || kind === 'skip_model') {
          if (status === 429) modelCooldown.set(coolKey, Date.now() + 10 * 60_000);
          break;
        }
        if (attempt < maxRetries) {
          if (st && kind === 'retry_rate') {
            st.minGapMs = Math.min(12000, st.minGapMs + 2000);
          }
          const delayMs = parseRetryDelayMs(e?.res, e?.raw || msg, attempt);
          const reason = kind === 'retry_rate' ? 'ติดลิมิต Free-Tier ชั่วคราว' : 'เซิร์ฟเวอร์ AI ตอบช้า/โหลดสูง';
          await sleepWithCountdown(delayMs, `⏳ ${reason} — รอแล้วส่งซ้ำอัตโนมัติ (รอบ ${attempt + 1}/${maxRetries})`, progress, pct);
        } else {
          modelCooldown.set(coolKey, Date.now() + 60_000);
        }
      }
    }
  }
  const err = new Error(errors.length ? `ไม่สามารถเรียก AI Free-Tier ได้: ${errors[errors.length - 1]}` : 'ยังไม่ได้ตั้งค่า API Key (Gemini หรือ OpenRouter Free-Tier)');
  err.allErrors = errors;
  throw err;
}

function buildTextCandidates(keys) {
  const list = [];
  if (keys.gemini) {
    for (const model of FREE_MODELS.geminiText) list.push({ provider: 'gemini', model, key: keys.gemini });
  }
  if (keys.openrouter) {
    for (const model of FREE_MODELS.openrouterText) list.push({ provider: 'openrouter', model, key: keys.openrouter });
  }
  return list;
}

function buildVisionCandidates(keys) {
  const list = [];
  if (keys.gemini) {
    for (const model of FREE_MODELS.geminiVision) list.push({ provider: 'gemini', model, key: keys.gemini });
  }
  if (keys.openrouter) {
    for (const model of FREE_MODELS.openrouterVision) list.push({ provider: 'openrouter', model, key: keys.openrouter });
  }
  return list;
}

export async function generateTextSmooth(prompt, { progress, pct = 20, maxTokens = 4096 } = {}) {
  const keys = getSavedKeys();
  const candidates = buildTextCandidates(keys);
  if (!candidates.length) {
    const e = new Error('ยังไม่ได้ใส่ API Key');
    e.code = 'NO_KEY';
    throw e;
  }
  return runWithProviderChain(
    candidates,
    async (cand) => {
      if (cand.provider === 'gemini') {
        const j = await callGeminiOnce(cand.key, cand.model, prompt, { timeoutMs: 90000 });
        const txt = extractGeminiText(j);
        if (!txt) throw new Error('Empty Gemini text response');
        return txt;
      }
      const txt = await callOpenRouterOnce(cand.key, cand.model, [{ role: 'user', content: prompt }], { timeoutMs: 90000, maxTokens });
      if (!txt) throw new Error('Empty OpenRouter text response');
      return txt;
    },
    { progress, pct }
  );
}

export async function transcribeImageSmooth(b64Jpeg, prompt, { progress, pct = 20 } = {}) {
  const keys = getSavedKeys();
  const candidates = buildVisionCandidates(keys);
  if (!candidates.length) {
    const e = new Error('ยังไม่ได้ใส่ API Key');
    e.code = 'NO_KEY';
    throw e;
  }
  return runWithProviderChain(
    candidates,
    async (cand) => {
      if (cand.provider === 'gemini') {
        const j = await callGeminiOnce(
          cand.key,
          cand.model,
          [{ type: 'text', text: prompt }, { type: 'image', data: b64Jpeg, mime_type: 'image/jpeg' }],
          { timeoutMs: 110000 }
        );
        const txt = extractGeminiText(j);
        if (!txt) throw new Error('Empty Gemini OCR response');
        return txt;
      }
      const txt = await callOpenRouterOnce(
        cand.key,
        cand.model,
        [{
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64Jpeg}` } },
          ],
        }],
        { timeoutMs: 110000, maxTokens: 4096 }
      );
      if (!txt) throw new Error('Empty OpenRouter OCR response');
      return txt;
    },
    { progress, pct }
  );
}

export function splitIntoChunks(text, maxChars = 3500) {
  const clean = String(text || '').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];
  const paras = clean.split(/\n{2,}/);
  const chunks = [];
  let buf = '';

  const flush = () => {
    if (buf.trim()) chunks.push(buf.trim());
    buf = '';
  };

  for (const para of paras) {
    const p = para.trim();
    if (!p) continue;
    if ((buf ? buf.length + 2 : 0) + p.length <= maxChars) {
      buf = buf ? `${buf}\n\n${p}` : p;
      continue;
    }
    flush();
    if (p.length <= maxChars) {
      buf = p;
      continue;
    }
    // Split long paragraph by lines or sentences
    const lines = p.split(/\n/);
    for (const line of lines) {
      if ((buf ? buf.length + 1 : 0) + line.length <= maxChars) {
        buf = buf ? `${buf}\n${line}` : line;
      } else {
        flush();
        if (line.length <= maxChars) {
          buf = line;
        } else {
          for (let i = 0; i < line.length; i += maxChars) {
            chunks.push(line.slice(i, i + maxChars));
          }
        }
      }
    }
  }
  flush();
  return chunks;
}

export function localExtractiveSummarize(text, count = 8) {
  const sentences = String(text || '')
    .split(/(?<=[.!?。！？])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 10);
  if (!sentences.length) return String(text || '').trim();
  const words = (s) => (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
  const freq = new Map();
  for (const w of words(text)) {
    if (w.length > 2) freq.set(w, (freq.get(w) || 0) + 1);
  }
  const scored = sentences.map((s, idx) => {
    const uniq = new Set(words(s));
    let sc = 0;
    for (const w of uniq) sc += freq.get(w) || 0;
    return { idx, score: sc / Math.sqrt(Math.max(1, words(s).length)) };
  });
  const keep = scored
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, count))
    .map((x) => x.idx)
    .sort((a, b) => a - b);
  return keep.map((i) => `- ${sentences[i]}`).join('\n\n');
}

// Lazy CDN loaders for PDF handling & browser Tesseract fallback
const PDFJS_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs';
const PDFJS_WORKER = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';
const PDFLIB_URL = 'https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/+esm';
const FONTKIT_URL = 'https://cdn.jsdelivr.net/npm/@pdf-lib/fontkit@1.0.0/dist/fontkit.umd.min.js';
const THAI_FONT_URL = 'https://cdn.jsdelivr.net/gh/google/fonts@main/ofl/notosansthai/static/NotoSansThai-Regular.ttf';
const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';

let _pdfjs, _pdflib, _fontBytes;
const loadPdfJs = () => (_pdfjs ??= import(PDFJS_URL).then((m) => {
  m.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
  return m;
}).catch(() => { _pdfjs = null; throw Error('โหลด PDF.js ไม่สำเร็จ'); }));
const loadPdfLib = () => (_pdflib ??= import(PDFLIB_URL).catch(() => { _pdflib = null; throw Error('โหลด pdf-lib ไม่สำเร็จ'); }));

function loadScriptOnce(src, globalName) {
  if (globalName && window[globalName]) return Promise.resolve(window[globalName]);
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[data-src="${src}"]`);
    if (existing) {
      existing.addEventListener('load', () => resolve(window[globalName]));
      existing.addEventListener('error', () => reject(Error(`โหลด ${src} ไม่สำเร็จ`)));
      return;
    }
    const s = document.createElement('script');
    s.src = src;
    s.dataset.src = src;
    s.onload = () => resolve(window[globalName]);
    s.onerror = () => reject(Error(`โหลด ${src} ไม่สำเร็จ`));
    document.head.appendChild(s);
  });
}

async function getThaiFontBytes() {
  if (_fontBytes) return _fontBytes;
  const r = await fetch(THAI_FONT_URL);
  if (!r.ok) throw Error('โหลดฟอนต์ภาษาไทยไม่สำเร็จ');
  _fontBytes = new Uint8Array(await r.arrayBuffer());
  return _fontBytes;
}

export async function extractPdfPagesText(file, progress) {
  const pdfjs = await loadPdfJs();
  const data = await file.arrayBuffer();
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false, enableXfa: false }).promise;
  try {
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const p = await doc.getPage(i);
      const tc = await p.getTextContent();
      pages.push(tc.items.map((x) => x.str + (x.hasEOL ? '\n' : ' ')).join('').trim());
      progress?.(Math.min(18, Math.round((i / doc.numPages) * 18)), `อ่านข้อความจาก PDF หน้า ${i}/${doc.numPages}…`);
    }
    return pages;
  } finally {
    await doc.destroy();
  }
}

export async function summarizePdfSmooth(file, o = {}, progress = () => {}) {
  const sentences = Math.max(1, Math.min(30, Number(o.sentences) || 8));
  const pages = await extractPdfPagesText(file, progress);
  const fullText = pages.join('\n\n').trim();
  if (!fullText) throw Error('ไม่พบข้อความที่เลือกได้ใน PDF — กรุณาใช้เครื่องมือ OCR PDF ก่อน');

  if (o.engine !== 'gemini' && o.engine !== 'ai') {
    progress(85, 'กำลังสรุปแบบ Extractive ในเบราว์เซอร์ (ฟรี ไม่ใช้ Token)…');
    const txt = localExtractiveSummarize(fullText, sentences);
    return {
      blob: new Blob([txt], { type: 'text/plain;charset=utf-8' }),
      name: 'iHatePDF-summarize.txt',
      note: '⚡ สรุปในเบราว์เซอร์ 100% (โหมด Extractive ฟรี ไม่ใช้ API Token)',
    };
  }

  const keys = getSavedKeys();
  if (!keys.gemini && !keys.openrouter) {
    progress(85, 'ยังไม่พบ API Key — ใช้ระบบสรุป Extractive ฟรีในเบราว์เซอร์แทน…');
    const txt = localExtractiveSummarize(fullText, sentences);
    return {
      blob: new Blob([txt], { type: 'text/plain;charset=utf-8' }),
      name: 'iHatePDF-summarize.txt',
      note: 'ℹ️ ยังไม่ได้ใส่ Gemini / OpenRouter Key จึงสรุปด้วยโหมด Extractive ในเบราว์เซอร์แทน (ไม่เกิด Error)',
    };
  }

  try {
    const chunks = splitIntoChunks(fullText, 10000).slice(0, 10);
    const usedModels = new Set();
    let finalSummary = '';

    if (chunks.length === 1) {
      progress(35, '✨ กำลังสรุปเอกสารด้วย Free-Tier AI…');
      const prompt =
        `Summarize the following document into ${sentences} clear, concise bullet points ` +
        'in the same primary language as the document (use Thai if the document is Thai). ' +
        'Preserve key figures, dates, and names accurately without inventing information.\n\n' +
        chunks[0];
      const res = await generateTextSmooth(prompt, { progress, pct: 45 });
      usedModels.add(`${res.provider}/${res.model}`);
      finalSummary = res.result;
    } else {
      const partials = [];
      for (let i = 0; i < chunks.length; i++) {
        const pct = 20 + Math.round((i / chunks.length) * 60);
        progress(pct, `✨ กำลังสรุปส่วนที่ ${i + 1}/${chunks.length} (รัน Token แบบนุ่มนวล)…`);
        const prompt =
          'Extract the 5 most important facts, figures, dates, and key points from this section ' +
          'as concise bullet points in the same language as the text (Thai if Thai).\n\n' +
          chunks[i];
        const res = await generateTextSmooth(prompt, { progress, pct });
        usedModels.add(`${res.provider}/${res.model}`);
        partials.push(res.result);
      }
      progress(86, '✨ กำลังรวมบทสรุปทั้งหมดให้กระชับ…');
      const mergePrompt =
        `Combine the following section notes into exactly ${sentences} clear, non-redundant bullet points ` +
        'in the primary language of the notes (Thai if Thai). Preserve all numbers, dates, and names accurately.\n\n' +
        partials.join('\n\n---\n\n');
      const finalRes = await generateTextSmooth(mergePrompt, { progress, pct: 90 });
      usedModels.add(`${finalRes.provider}/${finalRes.model}`);
      finalSummary = finalRes.result;
    }

    return {
      blob: new Blob([finalSummary], { type: 'text/plain;charset=utf-8' }),
      name: 'iHatePDF-summarize.txt',
      note: `✨ สรุปสำเร็จด้วย Free-Tier AI (${[...usedModels].join(', ')}) — ไม่ใช้ Docker Desktop`,
    };
  } catch (e) {
    progress(88, 'โควต้า AI เต็มชั่วคราว — สลับใช้สรุป Extractive ฟรีอัตโนมัติ…');
    const txt = localExtractiveSummarize(fullText, sentences);
    return {
      blob: new Blob([txt], { type: 'text/plain;charset=utf-8' }),
      name: 'iHatePDF-summarize.txt',
      note: `ℹ️ Free-Tier AI ไม่พร้อมชั่วคราวจึงสลับใช้ Extractive ในเบราว์เซอร์แทน (${e.message.slice(0, 90)})`,
    };
  }
}

export async function translatePdfSmooth(file, o = {}, progress = () => {}) {
  const source = o.source || 'auto';
  const target = o.target || 'th';
  if (!(source in LANG_NAMES) || !['th', 'en', 'zh', 'ja'].includes(target)) {
    throw Error('ภาษาที่เลือกไม่รองรับ');
  }
  const pages = await extractPdfPagesText(file, progress);
  const fullText = pages.join('\n\n').trim();
  if (!fullText) throw Error('ไม่พบข้อความที่เลือกได้ใน PDF — กรุณาใช้เครื่องมือ OCR PDF ก่อน');

  const keys = getSavedKeys();
  // Always prefer smooth Free-Tier AI chunked translation when a key is present (LibreTranslate Render free tier sleeps/502s)
  if ((o.engine === 'gemini' || o.engine === 'ai' || keys.gemini || keys.openrouter) && (keys.gemini || keys.openrouter)) {
    const chunks = splitIntoChunks(fullText, 3500);
    if (chunks.length > 18) throw Error('ข้อความยาวเกินไปสำหรับ 1 รอบ (รองรับประมาณ ~60,000 ตัวอักษร กรุณาแยกหน้า PDF ก่อน)');
    const srcLabel = LANG_NAMES[source];
    const tgtLabel = LANG_NAMES[target];
    const out = [];
    const usedModels = new Set();

    for (let i = 0; i < chunks.length; i++) {
      const pct = 20 + Math.round((i / chunks.length) * 74);
      progress(pct, `✨ กำลังแปลส่วนที่ ${i + 1}/${chunks.length} (รัน Token แบบนุ่มนวลกัน Error)…`);
      const prompt =
        `Translate the following text from ${srcLabel} into natural, accurate ${tgtLabel}. ` +
        'Preserve paragraph structure, numbers, and formatting. Output only the translated text.\n\n' +
        chunks[i];
      const res = await generateTextSmooth(prompt, { progress, pct, maxTokens: 4096 });
      usedModels.add(`${res.provider}/${res.model}`);
      out.push(res.result);
    }
    return {
      blob: new Blob([out.join('\n\n')], { type: 'text/plain;charset=utf-8' }),
      name: 'iHatePDF-translate.txt',
      note: `✨ แปลสำเร็จ ${chunks.length} ส่วนด้วย Free-Tier AI (${[...usedModels].join(', ')}) — ไม่ใช้ Docker Desktop`,
    };
  }

  throw Error('กรุณาใส่ Gemini หรือ OpenRouter Free-Tier API Key ในปุ่มสถานะมุมขวาบน เพื่อแปลภาษาแบบ 24/7 ฟรีไม่มีค่าใช้จ่าย');
}

async function runTesseractBrowser(canvas, lang, progress, pct) {
  progress(pct, `กำลังโหลด Tesseract OCR (${lang}) ในเบราว์เซอร์ (ฟรี ไม่ใช้ API Key)…`);
  const Tesseract = await loadScriptOnce(TESSERACT_URL, 'Tesseract');
  const tessLang = ['tha+eng', 'eng', 'chi_sim+eng'].includes(lang) ? lang : 'tha+eng';
  const worker = await Tesseract.createWorker(tessLang);
  try {
    const ret = await worker.recognize(canvas);
    return (ret?.data?.text || '').trim();
  } finally {
    await worker.terminate();
  }
}

export async function ocrPdfSmooth(file, o = {}, progress = () => {}) {
  const lang = o.lang || 'tha+eng';
  const preferAI = o.engine === 'gemini' || o.engine === 'ai';
  const keys = getSavedKeys();
  const hasAIKey = !!(keys.gemini || keys.openrouter);

  const pdfjs = await loadPdfJs();
  const { PDFDocument, rgb } = await loadPdfLib();
  const srcBytes = await file.arrayBuffer();
  const viewDoc = await pdfjs.getDocument({ data: srcBytes.slice(0), isEvalSupported: false, enableXfa: false }).promise;
  const outDoc = await PDFDocument.load(srcBytes);

  let thaiFont = null;
  try {
    const fk = await loadScriptOnce(FONTKIT_URL, 'fontkit');
    if (fk) {
      outDoc.registerFontkit(fk);
      const fb = await getThaiFontBytes();
      thaiFont = await outDoc.embedFont(fb, { subset: false });
    }
  } catch {
    thaiFont = null; // still produces readable OCR text summary if font CDN unavailable
  }

  const totalPages = viewDoc.numPages;
  const used = new Set();
  const collectedText = [];
  let ocrCount = 0;

  try {
    for (let i = 1; i <= totalPages; i++) {
      const pct = 8 + Math.round(((i - 1) / totalPages) * 84);
      const page = await viewDoc.getPage(i);
      const tc = await page.getTextContent();
      const existingText = tc.items.map((x) => x.str + (x.hasEOL ? '\n' : ' ')).join('').trim();

      if (existingText.length >= 25) {
        collectedText.push(`--- Page ${i} (existing text) ---\n${existingText}`);
        continue;
      }

      ocrCount++;
      progress(pct, `🔍 กำลัง OCR หน้าที่ ${i}/${totalPages} (เรนเดอร์ภาพความคมชัดสูง)…`);
      const vp1 = page.getViewport({ scale: 1 });
      const scale = Math.min(2.0, Math.sqrt(2_400_000 / Math.max(1, vp1.width * vp1.height)));
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.ceil(vp.width));
      canvas.height = Math.max(1, Math.ceil(vp.height));
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp, background: 'white' }).promise;

      let txt = '';
      if ((preferAI || !o.engine) && hasAIKey) {
        const b64 = canvas.toDataURL('image/jpeg', 0.88).split(',')[1];
        const prompt =
          `Transcribe ALL text visible on this page verbatim (language hint: ${lang}). ` +
          'Preserve reading order, headings, numbers, and table rows cleanly. Output only the transcribed text.';
        try {
          progress(pct + 1, `✨ AI กำลังอ่านข้อความหน้า ${i}/${totalPages} (รันทีละหน้ากัน Error)…`);
          const res = await transcribeImageSmooth(b64, prompt, { progress, pct: pct + 2 });
          txt = res.result;
          used.add(`${res.provider}/${res.model}`);
        } catch {
          // Graceful zero-error fallback to in-browser Tesseract WASM
          txt = await runTesseractBrowser(canvas, lang, progress, pct + 3);
          used.add('browser/tesseract-wasm');
        }
      } else {
        txt = await runTesseractBrowser(canvas, lang, progress, pct + 2);
        used.add('browser/tesseract-wasm');
      }

      canvas.width = canvas.height = 1;
      collectedText.push(`--- Page ${i} ---\n${txt || '(No text detected)'}`);

      if (txt && thaiFont) {
        const outPage = outDoc.getPage(i - 1);
        const { width, height } = outPage.getSize();
        const lines = txt.split(/\r?\n/).slice(0, 120);
        const lineH = Math.max(7, Math.min(11, (height - 24) / Math.max(1, lines.length)));
        let y = height - 16 - lineH;
        for (const ln of lines) {
          if (y < 8) break;
          const safeLine = ln.slice(0, 260);
          try {
            outPage.drawText(safeLine, { x: 12, y, size: lineH * 0.85, font: thaiFont, color: rgb(0, 0, 0), opacity: 0 });
          } catch {}
          y -= lineH;
        }
      }
    }

    progress(95, 'กำลังบันทึก PDF ที่ค้นหาข้อความได้…');
    if (thaiFont || ocrCount === 0) {
      const bytes = await outDoc.save();
      const note = used.size
        ? `✨ OCR สำเร็จ ${ocrCount}/${totalPages} หน้า (${[...used].join(', ')}) — ไม่ใช้ Docker Desktop`
        : 'ℹ️ ทุกหน้ามีข้อความค้นหาได้อยู่แล้ว';
      return { blob: new Blob([bytes], { type: 'application/pdf' }), name: 'iHatePDF-ocr.pdf', note };
    }
    return {
      blob: new Blob([collectedText.join('\n\n')], { type: 'text/plain;charset=utf-8' }),
      name: 'iHatePDF-ocr.txt',
      note: `✨ OCR สำเร็จ (${[...used].join(', ')}) — ส่งออกเป็น TXT เนื่องจากโหลดฟอนต์ไทยไม่สำเร็จ`,
    };
  } finally {
    await viewDoc.destroy();
  }
}

export async function editImageSmooth(file, o = {}, progress = () => {}, { runLocalRemoveBg, runLocalEnhance } = {}) {
  const keys = getSavedKeys();
  const task = o.task || 'custom';
  const custom = (o.prompt || '').trim();
  let prompt = AI_EDIT_PROMPTS[task] || (custom || AI_EDIT_PROMPTS['studio-enhance']);
  if (AI_EDIT_PROMPTS[task] && custom) prompt = `${AI_EDIT_PROMPTS[task]} Additional instruction: ${custom}`;

  // Try Gemini native image models ONLY when key exists; Free Tier limit: 0 is skipped immediately with zero delay.
  if (keys.gemini) {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 2048 / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d').drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const b64 = c.toDataURL('image/jpeg', 0.92).split(',')[1];
    c.width = c.height = 1;

    const imgCandidates = (o.quality === 'high' ? [...FREE_MODELS.geminiImage].reverse() : FREE_MODELS.geminiImage)
      .map((model) => ({ provider: 'gemini', model, key: keys.gemini }));

    try {
      progress(18, '✨ กำลังตรวจสอบสิทธิ์ Gemini Image API…');
      const res = await runWithProviderChain(
        imgCandidates,
        async (cand) => {
          const j = await callGeminiOnce(
            cand.key,
            cand.model,
            [{ type: 'text', text: prompt }, { type: 'image', data: b64, mime_type: 'image/jpeg' }],
            { timeoutMs: 120000, responseModalities: ['image'] }
          );
          const outB64 = extractGeminiImage(j);
          if (!outB64) throw new Error('Gemini did not return an edited image');
          return outB64;
        },
        { progress, pct: 24, maxRetries: 1 }
      );
      const bin = atob(res.result);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const fmt = ['jpg', 'png', 'webp'].includes(o.format) ? o.format : 'png';
      return {
        blob: new Blob([bytes], { type: `image/${fmt === 'jpg' ? 'jpeg' : fmt}` }),
        name: `${file.name.replace(/\.[^.]+$/, '')}_gemini.${fmt}`,
        note: `✨ แต่งภาพสำเร็จด้วย Gemini (${res.model})`,
      };
    } catch {
      // Fall through cleanly to 100% Free browser AI fallbacks below
    }
  }

  // Zero-error Free-Tier browser fallbacks (no paid billing, no Docker Desktop!)
  if (task === 'replace-bg' && typeof runLocalRemoveBg === 'function') {
    progress(18, '✨ สลับใช้ RMBG-1.4 ในเบราว์เซอร์ (ฟรี) เพื่อเปลี่ยนพื้นหลังสตูดิโอ…');
    const res = await runLocalRemoveBg(file, { quality: 'pro', mode: 'studio', format: o.format || 'png' }, progress);
    return {
      ...res,
      name: `${file.name.replace(/\.[^.]+$/, '')}_studio.${o.format || 'png'}`,
      note: '✨ เปลี่ยนพื้นหลังสตูดิโอฟรีในเบราว์เซอร์ (Gemini Free Tier โควต้าสร้างภาพ = 0)',
    };
  }
  if ((task === 'studio-enhance' || task === 'restore' || !custom) && typeof runLocalEnhance === 'function') {
    progress(18, '✨ สลับใช้ Real-ESRGAN Studio Pro ในเบราว์เซอร์ (ฟรี)…');
    const res = await runLocalEnhance(file, { preset: task === 'restore' ? 'auto' : (o.preset || 'studio'), upscale: '2k', format: o.format || 'png' }, progress);
    return {
      ...res,
      note: '✨ ปรับแต่งภาพระดับสตูดิโอฟรีในเบราว์เซอร์ (Gemini Free Tier โควต้าสร้างภาพ = 0)',
    };
  }

  throw Error(
    'คีย์ Free-Tier ไม่มีโควต้าสร้าง/ลบวัตถุเชิง Generative (Google จำกัด Free Tier = 0 และ HF Router ต้องมีเครดิต) — ' +
    'เลือกงาน "เปลี่ยนพื้นหลัง" หรือ "แต่งแสงสีสตูดิโอ" เพื่อใช้งานฟรีทันที 100% หรือเปิดทดลองลบวัตถุฟรีที่ Qwen-Image-Edit Space (huggingface.co/spaces/Qwen/Qwen-Image-Edit)'
  );
}

export async function testProviderKey(provider, rawKey) {
  const key = String(rawKey || '').trim();
  if (!key) throw Error('กรุณาใส่ API Key ก่อนทดสอบ');
  if (provider === 'gemini') {
    const j = await callGeminiOnce(key, 'gemini-3.1-flash-lite', 'Reply OK', { timeoutMs: 20000 });
    const txt = extractGeminiText(j);
    if (!txt) throw Error('ไม่ได้รับข้อความตอบกลับ');
    return '🟢 Gemini Free-Tier ใช้งานได้ (gemini-3.1-flash-lite)';
  }
  if (provider === 'openrouter') {
    for (const model of ['nvidia/nemotron-3.5-super-vl:free', 'openrouter/free']) {
      try {
        const txt = await callOpenRouterOnce(key, model, [{ role: 'user', content: 'Reply OK' }], { timeoutMs: 30000, maxTokens: 512 });
        if (txt) return `🟢 OpenRouter Free-Tier ใช้งานได้ (${model})`;
      } catch (e) {
        if (e?.status === 401 || e?.status === 403) throw e;
      }
    }
    throw Error('โมเดล :free ไม่ตอบข้อความกลับชั่วคราว กรุณาลองอีกครั้ง');
  }
  if (provider === 'hf') {
    const res = await fetch('https://huggingface.co/api/whoami-v2', {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw Error(`Token ไม่ถูกต้อง (HTTP ${res.status})`);
    const j = await res.json();
    return `🟢 Hugging Face เชื่อมต่อแล้ว (${j.name || 'OK'} · ฟรีสำหรับ Hub/Spaces)`;
  }
  throw Error('ไม่รู้จักผู้ให้บริการ');
}
