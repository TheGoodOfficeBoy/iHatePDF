FROM python:3.12-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HOME=/tmp
RUN apt-get update && apt-get install -y --no-install-recommends libreoffice-writer libreoffice-calc libreoffice-impress ghostscript tesseract-ocr tesseract-ocr-eng tesseract-ocr-tha tesseract-ocr-chi-sim fonts-noto-core fonts-liberation fonts-thai-tlwg libpango-1.0-0 libpangoft2-1.0-0 libharfbuzz-subset0 libjpeg62-turbo && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd --system --uid 10001 --no-create-home pdfuser
# u2netp (default, lowest memory), silueta, isnet-general-use (1024px), or rmbg-1.4 (1024px studio-grade for Host Pro)
ARG BG_MODEL_NAME=u2netp
ENV BG_MODEL=/app/models/${BG_MODEL_NAME}.onnx
RUN python -c "import urllib.request,hashlib,os; n=os.environ['BG_MODEL_NAME']; m={'u2netp':('https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx','309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8'),'silueta':('https://github.com/danielgatis/rembg/releases/download/v0.0.0/silueta.onnx','75da6c8d2f8096ec743d071951be73b4a8bc7b3e51d9a6625d63644f90ffeedb'),'isnet-general-use':('https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx','60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a'),'rmbg-1.4':('https://huggingface.co/briaai/RMBG-1.4/resolve/main/onnx/model.onnx?download=true','8cafcf770b06757c4eaced21b1a88e57fd2b66de01b8045f35f01535ba742e0f')}[n]; os.makedirs('models',exist_ok=True); p=os.environ['BG_MODEL']; urllib.request.urlretrieve(m[0],p); assert hashlib.sha256(open(p,'rb').read()).hexdigest()==m[1]"
# Lightweight Real-ESRGAN v3 ONNX models for 2x / 4K AI Super-Resolution (2.4 MB + 4.7 MB, ~55 MB tiled RAM)
ENV SR_ANIME_MODEL=/app/models/realesr-animevideov3.onnx SR_GENERAL_MODEL=/app/models/realesr-general-x4v3.onnx
RUN python -c "import urllib.request,hashlib,os; os.makedirs('models',exist_ok=True); items=[('models/realesr-animevideov3.onnx','https://huggingface.co/tidus2102/Real-ESRGAN/resolve/main/RealESR-AnimeVideo-v3_x4.onnx?download=true','00ece3ac21c43ee31459216b5174b2cea0c5325044c5142aeb840f4890e175ff'),('models/realesr-general-x4v3.onnx','https://huggingface.co/Heliosoph/realesrgan-onnx/resolve/main/realesr-general-x4v3.onnx?download=true','09b757accd747d7e423c1d352b3e8f23e77cc5742d04bae958d4eb8082b76fa4')]; [urllib.request.urlretrieve(u,p) for p,u,_ in items]; assert all(hashlib.sha256(open(p,'rb').read()).hexdigest()==h for p,_,h in items)"
# Optional Heavy Pro RRDBNet model for Local Host Docker (build with --build-arg ENHANCE_TIER=pro)
ARG ENHANCE_TIER=lite
ENV SR_PRO_ANIME_MODEL=/app/models/RealESRGAN_x4plus_anime_6B.onnx
RUN if [ "$ENHANCE_TIER" = "pro" ]; then python -c "import urllib.request,hashlib; p='models/RealESRGAN_x4plus_anime_6B.onnx'; urllib.request.urlretrieve('https://huggingface.co/deepghs/imgutils-models/resolve/main/real_esrgan/RealESRGAN_x4plus_anime_6B.onnx',p); assert hashlib.sha256(open(p,'rb').read()).hexdigest()=='2648cab4c4343541c1aa291c6754e9e8edbe7a813fffc2a677423dd12cb6b7f7'"; fi
COPY index.html privacy.html ./
COPY assets ./assets
COPY backend ./backend
USER 10001
EXPOSE 8000
CMD ["sh", "-c", "exec uvicorn backend.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1 --no-access-log"]
