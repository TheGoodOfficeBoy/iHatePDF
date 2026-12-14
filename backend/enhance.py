"""Memory-bounded & Host-Pro AI image enhancement (Real-ESRGAN ONNX + Studio Perceptual Grading)."""
from __future__ import annotations
import io, json, os
from functools import lru_cache
from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter, ImageOps

Image.MAX_IMAGE_PIXELS = 30_000_000
MAX_SIDE = 4096
MAX_4K_SIDE = 3840
MAX_WORK_PIXELS = 8_500_000  # Supports full UHD 4K (3840x2160 = 8.29 MP).

# Render Free Tier (~0.1 vCPU) safe input caps vs Local Host Pro (multi-core Docker) full-power caps.
AI_INPUT_CAPS = {
    'anime': {'1': 140_000, '2': 180_000, '1080p': 140_000, '2k': 200_000, '4k': 260_000},
    'general': {'1': 100_000, '2': 130_000, '1080p': 100_000, '2k': 140_000, '4k': 175_000},
}
HOST_PRO_INPUT_CAP = 2_400_000

MODELS_DIR = Path(__file__).resolve().parent.parent / 'models'
SR_ANIME_MODEL = Path(os.getenv('SR_ANIME_MODEL') or MODELS_DIR / 'realesr-animevideov3.onnx')
SR_GENERAL_MODEL = Path(os.getenv('SR_GENERAL_MODEL') or MODELS_DIR / 'realesr-general-x4v3.onnx')
SR_PRO_ANIME_MODEL = Path(os.getenv('SR_PRO_ANIME_MODEL') or MODELS_DIR / 'RealESRGAN_x4plus_anime_6B.onnx')
SR_PRO_PHOTO_MODEL = Path(os.getenv('SR_PRO_PHOTO_MODEL') or MODELS_DIR / 'Real-ESRGAN_x2plus.onnx')

FORMATS = {
    'jpg': ('JPEG', 'image/jpeg'),
    'png': ('PNG', 'image/png'),
    'webp': ('WEBP', 'image/webp'),
}

PROFILES_PATH = Path(__file__).resolve().parent / 'enhance_profiles.json'
PRESETS = json.loads(PROFILES_PATH.read_text(encoding='utf-8'))

STRENGTHS = {'light': 0.6, 'medium': 1.0, 'strong': 1.35}
DENOISE_LEVELS = {'off', 'auto', 'strong'}
UPSCALE_MODES = {'1', '2', '1080p', '2k', '4k'}
RESOLUTION_SIDES = {'1080p': 1920, '2k': 2560, '4k': 3840}


def is_host_pro() -> bool:
    return os.getenv('HOST_PRO', '').strip().lower() in {'1', 'true', 'yes', 'on'}


def available_sr_models() -> list[str]:
    found = []
    for p in (SR_PRO_ANIME_MODEL, SR_PRO_PHOTO_MODEL, SR_ANIME_MODEL, SR_GENERAL_MODEL):
        if p.exists():
            found.append(p.name)
    return found


def _sr_model_path(preset: str) -> Path | None:
    if is_host_pro():
        candidates = (
            (SR_PRO_ANIME_MODEL, SR_ANIME_MODEL, SR_PRO_PHOTO_MODEL, SR_GENERAL_MODEL)
            if preset in {'anime', 'document'}
            else (SR_PRO_PHOTO_MODEL, SR_GENERAL_MODEL, SR_PRO_ANIME_MODEL, SR_ANIME_MODEL)
        )
    else:
        candidates = (
            (SR_ANIME_MODEL, SR_GENERAL_MODEL)
            if preset in {'anime', 'document'}
            else (SR_GENERAL_MODEL, SR_ANIME_MODEL)
        )
    for p in candidates:
        if p.exists():
            return p
    return None


@lru_cache(maxsize=1)
def sr_session(model_path: str):
    """Keep at most one SR ONNX session resident; scale threads cleanly for Host Pro vs Render."""
    import onnxruntime as ort
    opts = ort.SessionOptions()
    if is_host_pro():
        threads = int(os.getenv('SR_THREADS') or min(12, max(2, (os.cpu_count() or 4) // 2)))
        opts.intra_op_num_threads = threads
        opts.inter_op_num_threads = 2
        opts.enable_cpu_mem_arena = True
    else:
        opts.intra_op_num_threads = 2
        opts.inter_op_num_threads = 1
        opts.enable_cpu_mem_arena = False
    return ort.InferenceSession(model_path, opts, providers=['CPUExecutionProvider'])


def _detect_model_scale(sess, inp_name: str, use_fp16: bool, model_name: str) -> int:
    lower = model_name.lower()
    if 'x2plus' in lower or '_x2' in lower:
        return 2
    if 'x4' in lower or 'animevideov3' in lower:
        return 4
    probe = np.zeros((1, 3, 16, 16), dtype=np.float16 if use_fp16 else np.float32)
    out = sess.run(None, {inp_name: probe})[0]
    return max(1, int(out.shape[2] // 16))


def _run_ai_sr(im: Image.Image, model_path: Path, tile: int | None = None, pad: int = 8, progress=None) -> Image.Image:
    """Tiled Real-ESRGAN ONNX inference with automatic 2x/4x scale support and per-tile progress."""
    sess = sr_session(str(model_path))
    inp = sess.get_inputs()[0]
    use_fp16 = 'float16' in getattr(inp, 'type', 'tensor(float)')
    scale = _detect_model_scale(sess, inp.name, use_fp16, model_path.name)

    if tile is None:
        tile = 320 if is_host_pro() else 256
    arr = np.asarray(im, dtype=np.float32) / 255.0
    h, w, _ = arr.shape
    out = np.empty((h * scale, w * scale, 3), dtype=np.uint8)

    ys = list(range(0, h, tile))
    xs = list(range(0, w, tile))
    total = len(ys) * len(xs)
    done = 0
    label = 'Host Pro AI' if is_host_pro() else 'AI'

    for y0 in ys:
        y1 = min(h, y0 + tile)
        py0 = max(0, y0 - pad)
        py1 = min(h, y1 + pad)
        for x0 in xs:
            x1 = min(w, x0 + tile)
            px0 = max(0, x0 - pad)
            px1 = min(w, x1 + pad)

            patch = arr[py0:py1, px0:px1]
            tensor = np.ascontiguousarray(patch.transpose(2, 0, 1)[None])
            if use_fp16:
                tensor = tensor.astype(np.float16)
            res = sess.run(None, {inp.name: tensor})[0][0].astype(np.float32)
            res = np.clip(res.transpose(1, 2, 0) * 255.0, 0.0, 255.0)
            res_u8 = np.rint(res).astype(np.uint8)

            cy0 = (y0 - py0) * scale
            cy1 = cy0 + (y1 - y0) * scale
            cx0 = (x0 - px0) * scale
            cx1 = cx0 + (x1 - x0) * scale
            out[y0 * scale:y1 * scale, x0 * scale:x1 * scale] = res_u8[cy0:cy1, cx0:cx1]

            done += 1
            if progress:
                pct = 15 + int(75 * done / max(1, total))
                progress(pct, f'{label} กำลังเพิ่มความคมชัด ({done}/{total} ส่วน)…')

    return Image.fromarray(out)


def _fit_work_bounds(im: Image.Image) -> Image.Image:
    w, h = im.size
    scale = min(1.0, MAX_SIDE / max(w, h), (MAX_WORK_PIXELS / max(1, w * h)) ** 0.5)
    if scale < 1.0:
        im = im.resize(
            (max(1, round(w * scale)), max(1, round(h * scale))),
            Image.Resampling.LANCZOS,
        )
    return im


def _target_upscale_size(w: int, h: int, upscale_mode: str) -> tuple[int, int]:
    if upscale_mode == '1':
        return w, h
    if upscale_mode == '2':
        scale = min(2.0, MAX_SIDE / max(w, h), (MAX_WORK_PIXELS / max(1, w * h)) ** 0.5)
    else:
        target_side = RESOLUTION_SIDES[upscale_mode]
        scale = min(6.0, target_side / max(w, h), (MAX_WORK_PIXELS / max(1, w * h)) ** 0.5)
    if scale <= 1.01:
        return w, h
    return max(1, round(w * scale)), max(1, round(h * scale))


def _edge_preserving_denoise(im: Image.Image, level: str, clean_chroma: bool = False) -> Image.Image:
    if level == 'off':
        return im
    radius = 0.9 if level == 'auto' else 1.6
    strength = 0.48 if level == 'auto' else 0.80

    if clean_chroma:
        y, cb, cr = im.convert('YCbCr').split()
        cb_r = 1.1 if level == 'auto' else 1.8
        cb = cb.filter(ImageFilter.GaussianBlur(radius=cb_r))
        cr = cr.filter(ImageFilter.GaussianBlur(radius=cb_r))
        im = Image.merge('YCbCr', (y, cb, cr)).convert('RGB')

    smooth = im.filter(ImageFilter.GaussianBlur(radius=radius))
    if level == 'strong':
        smooth = smooth.filter(ImageFilter.MedianFilter(size=3))
    orig_arr = np.asarray(im, dtype=np.float32)
    smooth_arr = np.asarray(smooth, dtype=np.float32)
    lum = (
        0.299 * orig_arr[:, :, 0]
        + 0.587 * orig_arr[:, :, 1]
        + 0.114 * orig_arr[:, :, 2]
    )
    gx = np.abs(np.diff(lum, axis=1, prepend=lum[:, :1]))
    gy = np.abs(np.diff(lum, axis=0, prepend=lum[:1, :]))
    edge = np.clip((gx + gy) / 26.0, 0.0, 1.0)[..., None]
    blend = (1.0 - edge) * strength
    out = orig_arr * (1.0 - blend) + smooth_arr * blend
    return Image.fromarray(np.rint(np.clip(out, 0, 255)).astype(np.uint8))


def _auto_white_balance(rgb: np.ndarray, weight: float) -> np.ndarray:
    if weight <= 0:
        return rgb
    cmax = rgb.max(axis=2)
    cmin = rgb.min(axis=2)
    sat = np.where(cmax > 1e-4, (cmax - cmin) / np.maximum(cmax, 1e-4), 0.0)
    lum = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    neutral = (sat < 0.25) & (lum > 0.15) & (lum < 0.94)
    if int(neutral.sum()) < max(256, int(rgb.shape[0] * rgb.shape[1] * 0.02)):
        return rgb
    means = np.array([rgb[:, :, c][neutral].mean() for c in range(3)], dtype=np.float32)
    avg = float(means.mean())
    if avg <= 1e-4 or np.any(means <= 1e-4):
        return rgb
    gains = np.clip(avg / means, 0.90, 1.10)
    gains = 1.0 + (gains - 1.0) * min(weight, 1.0)
    return np.clip(rgb * gains[None, None, :], 0.0, 1.0)


def _luminance_clahe(lum: np.ndarray, strength: float, grid: int = 4, clip_limit: float = 2.2) -> np.ndarray:
    """Fast pure-NumPy CLAHE on luminance for studio-grade local contrast & lighting depth."""
    if strength <= 0 or min(lum.shape) < 32:
        return lum
    h, w = lum.shape
    u8 = np.rint(np.clip(lum, 0.0, 1.0) * 255.0).astype(np.uint8)
    gh, gw = min(grid, max(1, h // 16)), min(grid, max(1, w // 16))
    luts = np.zeros((gh, gw, 256), dtype=np.float32)
    ys = np.linspace(0, h, gh + 1, dtype=int)
    xs = np.linspace(0, w, gw + 1, dtype=int)

    for gy in range(gh):
        for gx in range(gw):
            patch = u8[ys[gy]:ys[gy + 1], xs[gx]:xs[gx + 1]]
            hist = np.bincount(patch.ravel(), minlength=256).astype(np.float32)
            limit = max(1.0, clip_limit * (patch.size / 256.0))
            excess = np.maximum(hist - limit, 0.0).sum()
            hist = np.minimum(hist, limit) + excess / 256.0
            cdf = np.cumsum(hist)
            cdf = (cdf - cdf[0]) / max(1e-5, cdf[-1] - cdf[0])
            luts[gy, gx] = cdf

    # Bilinear interpolation across tile centers
    cy = np.linspace(0.5 / gh, 1.0 - 0.5 / gh, gh)
    cx = np.linspace(0.5 / gw, 1.0 - 0.5 / gw, gw)
    py = np.linspace(0.0, 1.0, h, dtype=np.float32)
    px = np.linspace(0.0, 1.0, w, dtype=np.float32)

    if gh == 1:
        y0 = y1 = np.zeros(h, dtype=int)
        wy = np.zeros(h, dtype=np.float32)
    else:
        y_pos = np.clip((py - cy[0]) / max(1e-6, cy[-1] - cy[0]) * (gh - 1), 0.0, gh - 1.0001)
        y0 = y_pos.astype(int)
        y1 = np.minimum(gh - 1, y0 + 1)
        wy = y_pos - y0

    if gw == 1:
        x0 = x1 = np.zeros(w, dtype=int)
        wx = np.zeros(w, dtype=np.float32)
    else:
        x_pos = np.clip((px - cx[0]) / max(1e-6, cx[-1] - cx[0]) * (gw - 1), 0.0, gw - 1.0001)
        x0 = x_pos.astype(int)
        x1 = np.minimum(gw - 1, x0 + 1)
        wx = x_pos - x0

    v00 = luts[y0[:, None], x0[None, :], u8]
    v01 = luts[y0[:, None], x1[None, :], u8]
    v10 = luts[y1[:, None], x0[None, :], u8]
    v11 = luts[y1[:, None], x1[None, :], u8]
    top = v00 * (1.0 - wx[None, :]) + v01 * wx[None, :]
    bot = v10 * (1.0 - wx[None, :]) + v11 * wx[None, :]
    eq = top * (1.0 - wy[:, None]) + bot * wy[:, None]
    blend = min(0.55, strength)
    return np.clip(lum * (1.0 - blend) + eq * blend, 0.0, 1.0)


def _enhance_tone_and_color(im: Image.Image, cfg: dict, factor: float) -> Image.Image:
    rgb = np.asarray(im, dtype=np.float32) / 255.0

    # 1. Neutral-zone auto white balance
    rgb = _auto_white_balance(rgb, cfg.get('wb', 0.0) * min(factor, 1.15))

    # 2. Luminance-preserving perceptual studio tone curve
    lum = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    new_lum = lum.copy()

    gamma = 1.0 + (cfg.get('gamma', 1.0) - 1.0) * factor
    if abs(gamma - 1.0) > 1e-3:
        new_lum = np.power(np.clip(new_lum, 0.0, 1.0), 1.0 / max(0.5, gamma))

    # Shadow lift without blowing out highlights
    shadow = min(0.75, cfg.get('shadow', 0.0) * factor)
    if shadow > 0:
        new_lum = np.clip(new_lum + shadow * ((1.0 - new_lum) ** 2) * new_lum, 0.0, 1.0)

    # Filmic highlight roll-off (protects bright skin/sky detail like editorial studio grading)
    rolloff = min(0.35, cfg.get('highlight_rolloff', 0.0) * factor)
    if rolloff > 0:
        hi_mask = np.clip((new_lum - 0.72) / 0.28, 0.0, 1.0)
        new_lum = np.clip(new_lum - rolloff * (hi_mask ** 2) * (1.0 - new_lum * 0.65), 0.0, 1.0)

    # Local adaptive contrast (CLAHE)
    clahe_amt = cfg.get('clahe', 0.0) * min(factor, 1.2)
    if clahe_amt > 0:
        new_lum = _luminance_clahe(new_lum, clahe_amt)

    contrast = min(1.0, cfg.get('contrast', 0.0) * factor)
    if contrast > 0:
        lo, hi = np.percentile(new_lum, (1.0, 99.0))
        if hi - lo > 0.05:
            stretched = np.clip((new_lum - lo) / (hi - lo), 0.0, 1.0)
            new_lum = new_lum * (1.0 - contrast * 0.55) + stretched * (contrast * 0.55)

    s_amt = min(0.35, 0.14 * contrast)
    if s_amt > 0:
        s_curve = new_lum - s_amt * np.sin(2.0 * np.pi * new_lum) / (2.0 * np.pi)
        new_lum = np.clip(s_curve, 0.0, 1.0)

    whiten = min(0.7, cfg.get('whiten_bg', 0.0) * factor)
    if whiten > 0:
        bright_mask = np.clip((new_lum - 0.72) / 0.28, 0.0, 1.0)
        new_lum = np.clip(new_lum + bright_mask * (1.0 - new_lum) * whiten, 0.0, 1.0)

    clarity = min(0.5, cfg.get('clarity', 0.0) * factor)
    if clarity > 0 and min(im.size) >= 16:
        lum_img = Image.fromarray(np.rint(new_lum * 255.0).astype(np.uint8))
        blur_r = max(2.0, min(14.0, min(im.size) / 80.0))
        blur_lum = np.asarray(lum_img.filter(ImageFilter.GaussianBlur(radius=blur_r)), dtype=np.float32) / 255.0
        detail = np.clip(new_lum - blur_lum, -0.10, 0.10)
        new_lum = np.clip(new_lum + detail * clarity, 0.0, 1.0)

    ratio = np.where(lum > 1e-4, new_lum / np.maximum(lum, 1e-4), 1.0)
    ratio = np.clip(ratio, 0.25, 3.0)
    rgb = np.clip(rgb * ratio[..., None], 0.0, 1.0)
    dark_lift = np.where(lum <= 1e-4, new_lum, 0.0)
    if np.any(dark_lift > 0):
        rgb = np.clip(rgb + dark_lift[..., None], 0.0, 1.0)

    # 3. Skin-protected vibrance + optional subtle studio warmth
    vibrance = min(0.65, cfg.get('vibrance', 0.0) * factor)
    if vibrance > 0:
        cmax = rgb.max(axis=2)
        cmin = rgb.min(axis=2)
        sat = np.where(cmax > 1e-4, (cmax - cmin) / np.maximum(cmax, 1e-4), 0.0)
        # Dampen saturation boost gently on skin-like warm hues (R > G > B) to keep portraits natural.
        skin_mask = ((rgb[:, :, 0] > rgb[:, :, 1]) & (rgb[:, :, 1] > rgb[:, :, 2]) & (sat > 0.12) & (sat < 0.55)).astype(np.float32)
        eff_vib = vibrance * (1.0 - 0.45 * skin_mask)
        boost = 1.0 + eff_vib * (1.0 - sat)
        gray = (0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2])[..., None]
        rgb = np.clip(gray + (rgb - gray) * boost[..., None], 0.0, 1.0)

    warmth = min(0.08, cfg.get('warmth', 0.0) * factor)
    if warmth > 0:
        mid_mask = 4.0 * new_lum * (1.0 - new_lum)  # Peaks in midtones, zero in pure black/white
        rgb[:, :, 0] = np.clip(rgb[:, :, 0] + warmth * mid_mask * 0.5, 0.0, 1.0)
        rgb[:, :, 2] = np.clip(rgb[:, :, 2] - warmth * mid_mask * 0.35, 0.0, 1.0)

    return Image.fromarray(np.rint(rgb * 255.0).astype(np.uint8))


def _sharpen_luminance_anti_ring(
    y_img: Image.Image,
    radius: float,
    amount: float,
    threshold: float,
    line_boost: float = 0.0,
) -> Image.Image:
    """Strip-based edge-guided luminance sharpening with anti-ringing clamp (low peak RAM at 4K)."""
    w, h = y_img.size
    blur_img = y_img.filter(ImageFilter.GaussianBlur(radius=radius))
    min_img = y_img.filter(ImageFilter.MinFilter(size=3))
    max_img = y_img.filter(ImageFilter.MaxFilter(size=3))

    y_u8 = np.asarray(y_img)
    blur_u8 = np.asarray(blur_img)
    min_u8 = np.asarray(min_img)
    max_u8 = np.asarray(max_img)
    out = np.empty((h, w), dtype=np.uint8)

    margin = 6.0 + 4.0 * line_boost
    inv_span = 1.0 / max(1.0, threshold * 2.0)
    strip = 512

    for y0 in range(0, h, strip):
        y1 = min(h, y0 + strip)
        y = y_u8[y0:y1].astype(np.float32)
        diff = y - blur_u8[y0:y1].astype(np.float32)

        mask = np.abs(diff)
        mask -= threshold
        mask *= inv_span
        np.clip(mask, 0.0, 1.0, out=mask)
        mask *= amount
        mask *= diff
        y += mask
        del mask

        if line_boost > 0:
            np.negative(diff, out=diff)
            diff -= threshold
            np.clip(diff, 0.0, 60.0, out=diff)
            diff *= line_boost
            y -= diff
        del diff

        lo = min_u8[y0:y1].astype(np.float32)
        lo -= margin
        np.maximum(lo, 0.0, out=lo)
        hi = max_u8[y0:y1].astype(np.float32)
        hi += margin
        np.minimum(hi, 255.0, out=hi)
        np.clip(y, lo, hi, out=y)
        del lo, hi

        np.rint(y, out=y)
        out[y0:y1] = y.astype(np.uint8)
        del y

    return Image.fromarray(out)


def _progressive_super_resolve(
    im: Image.Image,
    target_size: tuple[int, int],
    factor: float,
    line_boost: float,
) -> Image.Image:
    """Fallback progressive 2x + single-channel Y Iterative Back-Projection when ONNX SR is unavailable."""
    src_size = im.size
    if target_size == src_size:
        return im

    y_src, cb_src, cr_src = im.convert('YCbCr').split()
    cb_hr = cb_src.resize(target_size, Image.Resampling.BICUBIC)
    cr_hr = cr_src.resize(target_size, Image.Resampling.BICUBIC)

    y_cur = y_src
    tw, th = target_size
    while y_cur.width * 2 < tw and y_cur.height * 2 < th:
        next_size = (y_cur.width * 2, y_cur.height * 2)
        y_cur = y_cur.resize(next_size, Image.Resampling.LANCZOS)
        y_cur = _sharpen_luminance_anti_ring(
            y_cur, radius=1.0, amount=0.45 * min(factor, 1.2), threshold=3.0, line_boost=line_boost * 0.5
        )

    y_hr = y_cur.resize(target_size, Image.Resampling.LANCZOS)
    del y_cur

    src_y_arr = np.asarray(y_src, dtype=np.float32)
    hr_y_arr = np.asarray(y_hr, dtype=np.float32)
    del y_hr
    iterations = 4 if max(target_size) >= 2500 else 3
    step_gain = 0.65 * min(1.2, factor)

    for _ in range(iterations):
        sim_lr = Image.fromarray(np.rint(hr_y_arr).astype(np.uint8)).resize(
            src_size, Image.Resampling.LANCZOS
        )
        err_lr = src_y_arr - np.asarray(sim_lr, dtype=np.float32)
        del sim_lr
        err_u8 = np.rint(np.clip(err_lr + 128.0, 0, 255)).astype(np.uint8)
        del err_lr
        err_img = Image.fromarray(err_u8).resize(target_size, Image.Resampling.BICUBIC)
        del err_u8
        err_hr = np.asarray(err_img, dtype=np.float32)
        del err_img
        err_hr -= 128.0
        err_hr *= step_gain
        hr_y_arr += err_hr
        del err_hr
        np.clip(hr_y_arr, 0.0, 255.0, out=hr_y_arr)

    y_ibp = Image.fromarray(np.rint(hr_y_arr).astype(np.uint8))
    del hr_y_arr, src_y_arr

    y_sharp = _sharpen_luminance_anti_ring(
        y_ibp,
        radius=1.15 if max(target_size) >= 2500 else 1.0,
        amount=0.85 * min(factor, 1.3),
        threshold=2.5,
        line_boost=line_boost,
    )
    return Image.merge('YCbCr', (y_sharp, cb_hr, cr_hr)).convert('RGB')


def enhance_image(data: bytes, ext: str, o: dict, progress=None) -> tuple[bytes, str, str]:
    if ext in {'.heic', '.heif'}:
        try:
            from pillow_heif import register_heif_opener
        except ImportError:
            raise ValueError('HEIC decoder missing; install pillow-heif') from None
        register_heif_opener()

    preset = o.get('preset', 'studio')
    strength = o.get('strength', 'medium')
    denoise = o.get('denoise', 'auto')
    upscale_raw = str(o.get('upscale', '4k')).lower()
    fmt = o.get('format', 'jpg')
    quality = o.get('quality', 95)

    if not isinstance(preset, str) or preset not in PRESETS:
        raise ValueError('Unsupported enhancement preset')
    if not isinstance(strength, str) or strength not in STRENGTHS:
        raise ValueError('Unsupported enhancement strength')
    if not isinstance(denoise, str) or denoise not in DENOISE_LEVELS:
        raise ValueError('Unsupported denoise level')
    if upscale_raw not in UPSCALE_MODES:
        raise ValueError('Upscale must be 1080p, 2k, 4k, 1, or 2')
    if not isinstance(fmt, str) or fmt not in FORMATS:
        raise ValueError('Unsupported output format')
    if type(quality) not in (int, float) or not 1 <= quality <= 100 or quality != int(quality):
        raise ValueError('Quality must be 1–100')

    cfg = PRESETS[preset]
    factor = STRENGTHS[strength]
    host_pro = is_host_pro()

    if progress:
        progress(8, 'กำลังอ่านและเตรียมรูปภาพ…')

    with Image.open(io.BytesIO(data)) as source:
        if source.format not in {'JPEG', 'PNG', 'WEBP', 'BMP', 'GIF', 'AVIF', 'TIFF', 'HEIF'}:
            raise ValueError('Unsupported image content')
        if source.width * source.height > 30_000_000 or max(source.size) > 12000:
            raise ValueError('Image dimensions too large')
        source.seek(0)
        transposed = ImageOps.exif_transpose(source).convert('RGBA')
        transposed.info.clear()

    transposed = _fit_work_bounds(transposed)
    alpha = transposed.getchannel('A')
    has_alpha = alpha.getextrema()[0] < 255
    rgb_im = transposed.convert('RGB')
    del transposed

    target_size = _target_upscale_size(rgb_im.width, rgb_im.height, upscale_raw)
    model_path = _sr_model_path(preset)

    if model_path is not None:
        sr_input = rgb_im
        if host_pro:
            ai_cap = HOST_PRO_INPUT_CAP
        else:
            cap_group = 'anime' if model_path in (SR_ANIME_MODEL, SR_PRO_ANIME_MODEL) else 'general'
            ai_cap = AI_INPUT_CAPS[cap_group].get(upscale_raw, 160_000)

        if sr_input.width * sr_input.height > ai_cap:
            s = (ai_cap / (sr_input.width * sr_input.height)) ** 0.5
            sr_input = sr_input.resize(
                (max(1, round(sr_input.width * s)), max(1, round(sr_input.height * s))),
                Image.Resampling.LANCZOS,
            )

        if preset != 'anime':
            ai_cfg = {**cfg, 'clarity': 0.0}
            sr_input = _enhance_tone_and_color(sr_input, ai_cfg, factor * 0.92)

        if progress:
            progress(14, f'กำลังเริ่มโมเดล {"Host Pro AI" if host_pro else "AI"} ({model_path.stem})…')
        sr_im = _run_ai_sr(sr_input, model_path, progress=progress)
        del sr_input

        if progress:
            progress(92, 'กำลังปรับขนาดปลายทางและเก็บรายละเอียด…')
        if sr_im.size != target_size:
            sr_im = sr_im.resize(target_size, Image.Resampling.LANCZOS)

        # On Host Pro, add a subtle anti-ringing micro-detail polish for studio/photo/document modes.
        if host_pro and preset in {'studio', 'photo', 'document'}:
            y, cb, cr = sr_im.convert('YCbCr').split()
            y = _sharpen_luminance_anti_ring(y, radius=0.9, amount=0.35 * factor, threshold=3.5, line_boost=cfg.get('line_boost', 0.0) * 0.5)
            sr_im = Image.merge('YCbCr', (y, cb, cr)).convert('RGB')

        rgb_im = sr_im
        if has_alpha:
            alpha = alpha.resize(target_size, Image.Resampling.LANCZOS)
    else:
        if progress:
            progress(25, 'กำลังปรับแสง สี และลดจุดรบกวน…')
        effective_denoise = denoise
        if denoise == 'auto' and preset == 'lowlight':
            effective_denoise = 'strong'
        rgb_im = _edge_preserving_denoise(
            rgb_im,
            effective_denoise,
            clean_chroma=(upscale_raw != '1' or preset == 'anime'),
        )
        rgb_im = _enhance_tone_and_color(rgb_im, cfg, factor)

        if target_size != rgb_im.size:
            if progress:
                progress(55, 'กำลังขยายความละเอียดและเพิ่มความคมชัด…')
            rgb_im = _progressive_super_resolve(rgb_im, target_size, factor, cfg.get('line_boost', 0.0) * factor)
            if has_alpha:
                alpha = alpha.resize(target_size, Image.Resampling.LANCZOS)
        else:
            y, cb, cr = rgb_im.convert('YCbCr').split()
            y = _sharpen_luminance_anti_ring(
                y,
                radius=cfg.get('sharp_radius', 1.2),
                amount=(cfg.get('sharp_percent', 110) / 150.0) * factor,
                threshold=float(cfg.get('sharp_threshold', 3)),
                line_boost=cfg.get('line_boost', 0.0) * factor,
            )
            rgb_im = Image.merge('YCbCr', (y, cb, cr)).convert('RGB')

    if progress:
        progress(96, 'กำลังสร้างไฟล์ผลลัพธ์…')

    if has_alpha and fmt in {'png', 'webp'}:
        out_im = rgb_im.convert('RGBA')
        out_im.putalpha(alpha)
    elif has_alpha and fmt == 'jpg':
        out_rgba = rgb_im.convert('RGBA')
        out_rgba.putalpha(alpha)
        out_im = Image.new('RGB', out_rgba.size, (255, 255, 255))
        out_im.paste(out_rgba, mask=alpha)
    else:
        out_im = rgb_im

    dest = io.BytesIO()
    opts = {}
    if fmt in {'jpg', 'webp'}:
        opts['quality'] = int(quality)
    if fmt == 'jpg':
        opts['subsampling'] = 0 if quality >= 90 else 2
    elif fmt == 'png':
        opts['compress_level'] = 1
    elif fmt == 'webp':
        opts['method'] = 2
    out_im.save(dest, format=FORMATS[fmt][0], **opts)
    return dest.getvalue(), fmt, FORMATS[fmt][1]
