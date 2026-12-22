"""Optional Gemini AI Studio integration using cost-optimized models per task."""
from __future__ import annotations
import base64, io, os
from pathlib import Path
import fitz
import httpx
from PIL import Image, ImageOps

INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions'

GEMINI_MODELS = {
    'text_fast': 'gemini-3.1-flash-lite',        # Lowest-cost, fastest model for summarize & translate
    'ocr': 'gemini-4-hydrogen',                  # Balanced multimodal model for Thai/tables OCR
    'image_fast': 'gemini-3.1-flash-lite-image', # Nano Banana 2 Lite: fast & credit-saving image edit
    'image_pro': 'gemini-nano-banana-2.1',       # Nano Banana 2.1: high-precision studio image edit
}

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


def _create_interaction(
    api_key: str,
    model: str,
    input_payload,
    timeout: float = 90.0,
    response_modalities: list[str] | None = None,
) -> dict:
    """Call Gemini Interactions API over IPv4-safe httpx (avoids Docker IPv6 ConnectTimeout)."""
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
    # Force IPv4 when running in Docker bridge networks where IPv6 stalls.
    transport = httpx.HTTPTransport(local_address='0.0.0.0')
    try:
        with httpx.Client(timeout=timeout, transport=transport) as client:
            r = client.post(INTERACTIONS_URL, json=body, headers=headers)
    except httpx.TimeoutException:
        raise ValueError('Gemini API หมดเวลาในการเชื่อมต่อ กรุณาลองใหม่อีกครั้ง') from None
    except httpx.HTTPError as e:
        raise ValueError(f'เชื่อมต่อ Gemini API ไม่ได้: {e}') from None

    if not r.is_success:
        try:
            err = r.json()
            msg = err.get('error', {}).get('message') or r.text[:200]
        except Exception:
            msg = r.text[:200]
        raise ValueError(f'Gemini API ตอบกลับ {r.status_code}: {msg}')
    return r.json()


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
    res = _create_interaction(key, GEMINI_MODELS['text_fast'], prompt, timeout=60.0)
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
    res = _create_interaction(key, GEMINI_MODELS['text_fast'], prompt, timeout=60.0)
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
            try:
                res = _create_interaction(key, GEMINI_MODELS['ocr'], payload, timeout=90.0)
            except ValueError as err:
                if '503' in str(err) or '429' in str(err):
                    res = _create_interaction(key, GEMINI_MODELS['text_fast'], payload, timeout=90.0)
                else:
                    raise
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
