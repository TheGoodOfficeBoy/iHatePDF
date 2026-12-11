FROM python:3.12-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HOME=/tmp
RUN apt-get update && apt-get install -y --no-install-recommends libreoffice-writer libreoffice-calc libreoffice-impress ghostscript tesseract-ocr tesseract-ocr-eng tesseract-ocr-tha tesseract-ocr-chi-sim fonts-noto-core fonts-liberation fonts-thai-tlwg libpango-1.0-0 libpangoft2-1.0-0 libharfbuzz-subset0 libjpeg62-turbo && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd --system --uid 10001 --no-create-home pdfuser
# u2netp (default, lowest memory), silueta (better masks), or isnet-general-use (needs about 2 GB RAM)
ARG BG_MODEL_NAME=u2netp
ENV BG_MODEL=/app/models/${BG_MODEL_NAME}.onnx
RUN python -c "import urllib.request,hashlib,os; n=os.environ['BG_MODEL_NAME']; h={'u2netp':'309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8','silueta':'75da6c8d2f8096ec743d071951be73b4a8bc7b3e51d9a6625d63644f90ffeedb','isnet-general-use':'60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a'}[n]; os.makedirs('models'); p=os.environ['BG_MODEL']; urllib.request.urlretrieve('https://github.com/danielgatis/rembg/releases/download/v0.0.0/'+n+'.onnx',p); assert hashlib.sha256(open(p,'rb').read()).hexdigest()==h"
COPY index.html privacy.html ./
COPY assets ./assets
COPY backend ./backend
USER 10001
EXPOSE 8000
CMD ["sh", "-c", "exec uvicorn backend.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1 --no-access-log"]
