"""Optional Gemini AI Studio integration using cost-optimized models per task."""
from __future__ import annotations
import base64, io, os, re, time
from pathlib import Path
import fitz
import httpx
from PIL import Image, ImageOps

INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions'

GEMINI_MODELS = {
    'text_fast': 'gemini-3.1-flash-lite',        # Verified Free-Tier primary for summarize & translate
    'ocr': 'gemini-3.1-flash-lite',              # Verified Free-Tier primary (avoids gemini-4-hydrogen timeouts/503)
    'image_fast': 'gemini-3.1-flash-lite-image', # Nano Banana 2 Lite (Paid Tier required; falls back cleanly on Free Tier)
    'image_pro': 'gemini-nano-banana-2.1',       # Nano Banana 2.1 (Paid Tier required)
}

GEMINI_TEXT_FALLBACKS = ('gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-flash-lite-latest')
GEMINI_OCR_FALLBACKS = ('gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.5-flash')
_LAST_CALL_AT = 0.0

THAI_FONT_CANDIDATES = [
    '/usr/share/fonts/truetype/tlwg/Garuda.ttf',
    '/usr/share/fonts/truetype/noto/NotoSansThai-Regular.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
]

AI_EDIT_PROMPTS = {
    'remove-object': 'Remove unwanted background people, distractions, or clutter cleanly and naturally, seamlessly filling the area to match the surrounding scene. Keep the main subject unchanged.',
    'replace-bg': 'Replace the background with a clean, soft-lit professional studio backdrop while keeping the main subject sharp, natural, and unaltered.',
    'studio-enhance': 'Enhance lighting, dynamic range, sharpness, and color grading like a professional studio retouch while strictly preserving the original subject identity, facial features, and text.',
    'restore': 'Restore and clean up compression artifacts, blur, scratches, and low-light noise while keeping natural details and accurate colors.',
}

LANG_NAMES = {
    'auto': 'auto-detected language',
    'th': 'Thai',
    'en': 'English',
    'zh': 'Chinese',
    'ja': 'Japanese',
}


def resolve_api_key(override_key: str | None = None) -> str:
    key = (override_key or os.getenv('GEMINI_API_KEY') or '').strip()
    if not key:
        raise ValueError('ยังไม่ได้ตั้งค่า GEMINI_API_KEY (ตั้งค่าบนเซิร์ฟเวอร์ หรือใส่คีย์ในปุ่มตั้งค่า)')
    return key


def _parse_retry_after(resp: httpx.Response, text: str, attempt: int) -> float:
    ra = resp.headers.get('retry-after')
    if ra:
        try:
            return min(60.0, max(1.0, float(ra) + 0.8))
        except ValueError:
            pass
    m = re.search(r'retry(?:\s+in|\s+after)?\s*[:=]?\s*"?(\d+(?:\.\d+)?)\s*s', text, re.I)
    if m:
        return min(60.0, float(m.group(1)) + 1.0)
    return min(45.0, 3.5 * (2 ** attempt))


def _create_interaction(
    api_key: str,
    model: str,
    input_payload,
    timeout: float = 90.0,
    response_modalities: list[str] | None = None,
    max_retries: int = 2,
) -> dict:
    """Call Gemini Interactions API smoothly with pacing, Retry-After, and exponential backoff."""
    global _LAST_CALL_AT
    headers = {
        'Content-Type': 'application/json',
        'x-goog-api-key': api_key,
    }
    body = {
        'model': model,
        'input': input_payload,
        'store': False,
    }
    if response_modalities:
        body['response_modalities'] = response_modalities
    transport = httpx.HTTPTransport(local_address='0.0.0.0')
    last_err = ''
    for attempt in range(max_retries + 1):
        gap = 4.2 - (time.monotonic() - _LAST_CALL_AT)
        if gap > 0.05:
            time.sleep(min(gap, 5.0))
        _LAST_CALL_AT = time.monotonic()
        try:
            with httpx.Client(timeout=timeout, transport=transport) as client:
                r = client.post(INTERACTIONS_URL, json=body, headers=headers)
        except httpx.TimeoutException:
            last_err = 'Gemini API หมดเวลาในการเชื่อมต่อ กรุณาลองใหม่อีกครั้ง'
            if attempt < max_retries:
                time.sleep(min(30.0, 3.0 * (2 ** attempt)))
                continue
            raise ValueError(last_err) from None
        except httpx.HTTPError as e:
            last_err = f'เชื่อมต่อ Gemini API ไม่ได้: {e}'
            if attempt < max_retries:
                time.sleep(min(30.0, 3.0 * (2 ** attempt)))
                continue
            raise ValueError(last_err) from None

        if r.is_success:
            return r.json()

        try:
            err = r.json()
            msg = err.get('error', {}).get('message') or r.text[:200]
        except Exception:
            msg = r.text[:200]
        last_err = f'Gemini API ตอบกลับ {r.status_code}: {msg}'
        # Do not retry permanent failures or hard Free-Tier zero quotas
        if r.status_code in {400, 401, 402, 403, 404}:
            raise ValueError(last_err)
        if r.status_code == 429 and re.search(r'limit:\s*0|zero\s+quota|Free Tier', msg, re.I):
            raise ValueError(last_err)
        if r.status_code in {429, 500, 502, 503, 504, 529} and attempt < max_retries:
            time.sleep(_parse_retry_after(r, msg, attempt))
            continue
        raise ValueError(last_err)
    raise ValueError(last_err or 'Gemini API failed')


def _call_with_fallbacks(api_key: str, models: tuple[str, ...], input_payload, timeout: float = 90.0) -> dict:
    last_err: ValueError | None = None
    for m in models:
        try:
            return _create_interaction(api_key, m, input_payload, timeout=timeout)
        except ValueError as err:
            last_err = err
            if any(code in str(err) for code in ('401', '403')):
                raise
    assert last_err is not None
    raise last_err


def _iter_output_items(data: dict):
    for item in data.get('outputs') or []:
        if isinstance(item, dict):
            yield item
    for step in data.get('steps') or []:
        if isinstance(step, dict) and step.get('type') == 'model_output':
            for item in step.get('content') or []:
                if isinstance(item, dict):
                    yield item


def _extract_text(data: dict) -> str:
    if isinstance(data.get('output_text'), str) and data['output_text'].strip():
        return data['output_text'].strip()
    parts = []
    for item in _iter_output_items(data):
        if item.get('type') == 'text' and item.get('text'):
            parts.append(item['text'])
    return '\n'.join(parts).strip()


def _extract_image_b64(data: dict) -> str | None:
    out_img = data.get('output_image')
    if isinstance(out_img, dict) and out_img.get('data'):
        return out_img['data']
    for item in reversed(list(_iter_output_items(data))):
        if item.get('type') == 'image' and item.get('data'):
            return item['data']
    return None


def _find_unicode_font() -> str | None:
    for p in THAI_FONT_CANDIDATES:
        if Path(p).exists():
            return p
    return None


def gemini_summarize(text: str, sentences: int, override_key: str | None = None) -> str:
    key = resolve_api_key(override_key)
    clipped = text[:60000]
    prompt = (
        f'Summarize the following document into {sentences} clear, concise bullet points '
        'in the same primary language as the document (use Thai if the document is Thai). '
        'Preserve key figures, dates, and names accurately without inventing information.\n\n'
        f'{clipped}'
    )
    res = _call_with_fallbacks(key, GEMINI_TEXT_FALLBACKS, prompt, timeout=60.0)
    out = _extract_text(res)
    if not out:
        raise ValueError('Gemini did not return a summary')
    return out


def gemini_translate(text: str, source: str, target: str, override_key: str | None = None) -> str:
    key = resolve_api_key(override_key)
    if source not in LANG_NAMES or target not in {'th', 'en', 'zh', 'ja'}:
        raise ValueError('Unsupported language')
    if len(text) > 40000:
        raise ValueError('Translation limited to 40,000 characters per task')
    src_label = LANG_NAMES[source]
    tgt_label = LANG_NAMES[target]
    prompt = (
        f'Translate the following text from {src_label} into natural, accurate {tgt_label}. '
        'Preserve paragraph structure, numbers, and formatting. Output only the translated text.\n\n'
        f'{text}'
    )
    res = _call_with_fallbacks(key, GEMINI_TEXT_FALLBACKS, prompt, timeout=60.0)
    out = _extract_text(res)
    if not out:
        raise ValueError('Gemini did not return translated text')
    return out


def gemini_ocr_pdf(doc: fitz.Document, lang: str, override_key: str | None = None) -> bytes:
    key = resolve_api_key(override_key)
    font_path = _find_unicode_font()
    out = fitz.open()
    try:
        for i, page in enumerate(doc):
            if page.get_text().strip():
                out.insert_pdf(doc, from_page=i, to_page=i)
                continue
            scale = min(2.0, (4_000_000 / max(1.0, page.rect.width * page.rect.height)) ** 0.5)
            pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
            b64 = base64.b64encode(pix.tobytes('png')).decode('ascii')
            prompt = (
                f'Transcribe ALL text visible on this page verbatim (language hint: {lang}). '
                'Preserve reading order, headings, and table rows cleanly. Output only the transcribed text.'
            )
            payload = [
                {'type': 'text', 'text': prompt},
                {'type': 'image', 'data': b64, 'mime_type': 'image/png'},
            ]
            res = _call_with_fallbacks(key, GEMINI_OCR_FALLBACKS, payload, timeout=90.0)
            txt = _extract_text(res)
            out.insert_pdf(doc, from_page=i, to_page=i)
            if txt:
                p = out[-1]
                kwargs = {'fontsize': 9, 'render_mode': 3}
                if font_path:
                    p.insert_font(fontname='u0', fontfile=font_path)
                    kwargs['fontname'] = 'u0'
                p.insert_textbox(p.rect + (12, 12, -12, -12), txt, **kwargs)
        return out.tobytes(garbage=4, deflate=True)
    finally:
        out.close()


def gemini_edit_image(data: bytes, ext: str, o: dict, override_key: str | None = None) -> tuple[bytes, str, str]:
    key = resolve_api_key(override_key)
    fmt = o.get('format', 'png')
    if fmt not in {'jpg', 'png', 'webp'}:
        raise ValueError('Unsupported output format')
    task = o.get('task', 'custom')
    custom_prompt = str(o.get('prompt', '')).strip()
    if len(custom_prompt) > 600:
        raise ValueError('Prompt too long (max 600 chars)')

    if task in AI_EDIT_PROMPTS:
        prompt = AI_EDIT_PROMPTS[task]
        if custom_prompt:
            prompt = f'{prompt} Additional instruction: {custom_prompt}'
    elif custom_prompt:
        prompt = custom_prompt
    else:
        preset = o.get('preset', 'studio')
        prompt = (
            AI_EDIT_PROMPTS['studio-enhance']
            if preset != 'anime'
            else 'Enhance clarity, line-art sharpness, lighting, and clean up compression artifacts while preserving the exact artwork and colors.'
        )

    with Image.open(io.BytesIO(data)) as source:
        if source.width * source.height > 30_000_000 or max(source.size) > 12000:
            raise ValueError('Image dimensions too large')
        im = ImageOps.exif_transpose(source).convert('RGB')
    im.thumbnail((2048, 2048), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, format='JPEG', quality=92)
    b64 = base64.b64encode(buf.getvalue()).decode('ascii')

    model = GEMINI_MODELS['image_pro'] if o.get('quality') == 'high' else GEMINI_MODELS['image_fast']
    try:
        res = _create_interaction(
            key,
            model,
            [
                {'type': 'text', 'text': prompt},
                {'type': 'image', 'data': b64, 'mime_type': 'image/jpeg'},
            ],
            timeout=120.0,
            response_modalities=['image'],
        )
    except ValueError as err:
        msg = str(err)
        if '429' in msg or 'Free Tier' in msg or 'limit: 0' in msg:
            if task == 'replace-bg':
                from backend.background import remove_background
                return remove_background(data, {'bg': 'white', 'format': fmt})
            if task in {'studio-enhance', 'restore'} or not custom_prompt:
                from backend.enhance import enhance_image
                return enhance_image(data, ext, {'mode': 'studio', 'resolution': '2k', 'format': fmt, 'preset': o.get('preset', 'photo')})
            raise ValueError(
                'คีย์ Gemini Free Tier มีโควต้าสร้างภาพ = 0 (Google จำกัดให้ใช้ Paid Tier สำหรับโมเดลภาพ) '
                'กรุณาเปิด Billing ใน Google AI Studio หรือเลือกงาน "เปลี่ยนพื้นหลัง" / "แต่งภาพ Studio"'
            ) from None
        raise
    b64_out = _extract_image_b64(res)
    if not b64_out:
        raise ValueError('Gemini did not return an edited image')
    raw_out = base64.b64decode(b64_out)

    with Image.open(io.BytesIO(raw_out)) as res_im:
        res_im = res_im.convert('RGB' if fmt == 'jpg' else 'RGBA')
        dest = io.BytesIO()
        pil_fmt = {'jpg': 'JPEG', 'png': 'PNG', 'webp': 'WEBP'}[fmt]
        mime = {'jpg': 'image/jpeg', 'png': 'image/png', 'webp': 'image/webp'}[fmt]
        save_opts = {'quality': 95} if fmt in {'jpg', 'webp'} else {'compress_level': 1}
        res_im.save(dest, format=pil_fmt, **save_opts)
        return dest.getvalue(), fmt, mime
