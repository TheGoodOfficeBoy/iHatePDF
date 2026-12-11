FROM python:3.12-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HOME=/tmp
RUN apt-get update && apt-get install -y --no-install-recommends libreoffice-writer libreoffice-calc libreoffice-impress ghostscript tesseract-ocr tesseract-ocr-eng tesseract-ocr-tha tesseract-ocr-chi-sim fonts-noto-core fonts-liberation fonts-thai-tlwg libpango-1.0-0 libpangoft2-1.0-0 libharfbuzz-subset0 libjpeg62-turbo && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd --system --uid 10001 --no-create-home pdfuser
RUN python -c "import urllib.request,hashlib,os; os.makedirs('models'); p='models/silueta.onnx'; urllib.request.urlretrieve('https://github.com/danielgatis/rembg/releases/download/v0.0.0/silueta.onnx',p); assert hashlib.sha256(open(p,'rb').read()).hexdigest()=='75da6c8d2f8096ec743d071951be73b4a8bc7b3e51d9a6625d63644f90ffeedb'"
COPY index.html privacy.html ./
COPY assets ./assets
COPY backend ./backend
USER 10001
EXPOSE 8000
CMD ["sh", "-c", "exec uvicorn backend.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1 --no-access-log"]
