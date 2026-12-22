# iHatePDF

เว็บจัดการ PDF และรูปภาพ ภาษาไทยแบบ Local-first ที่พัฒนาขึ้นใหม่โดยอิสระ ได้แรงบันดาลใจจากหมวดเครื่องมือของ iLovePDF ไม่ได้ใช้ซอร์สโค้ด โลโก้ หรือทรัพย์สินของเว็บไซต์ดังกล่าว และไม่เกี่ยวข้องกับผู้ให้บริการนั้น

**52 เครื่องมือไม่ซ้ำ: 34 Local + 18 Server** (PDF 35 รายการ + เครื่องมือภาพ 17 รายการ; หมวดภาพแสดง 20 รายการเมื่อรวม 3 เครื่องมือเชื่อมกับ PDF) เป็น MVP ที่มีการประมวลผลจริงตามขอบเขตที่ระบุด้านล่าง ไม่ใช่ระบบระดับเดียวกับบริการเชิงพาณิชย์ทุกประการ

## 1. วิธีเปิดใช้งานผ่าน GitHub Pages (ฟรีสำหรับ public repository)

1. แตก ZIP แล้วสร้าง repository ชื่อ `iHatePDF` ที่ GitHub โดยให้ไฟล์ `index.html` อยู่ระดับ root ของ repository ไม่ใช่อยู่ในโฟลเดอร์ย่อยอีกชั้นหนึ่ง
2. อัปโหลดไฟล์ทั้งหมด **รวมโฟลเดอร์ซ่อน `.github`** หรือใช้คำสั่ง Git ด้านล่าง
3. เข้า **Settings → Pages → Build and deployment → Source → GitHub Actions**
4. Push ไปที่ branch `main` หรือเลือก Actions → Deploy frontend to GitHub Pages → Run workflow หลังจากตั้งค่า Pages แล้ว
5. เมื่อ workflow สำเร็จ เปิด `https://YOUR-USERNAME.github.io/iHatePDF/` (แทนชื่อบัญชีจริง) หรือ URL ที่ GitHub แสดงใน Settings → Pages

```bash
git init
git add .
git commit -m "Initial iHatePDF release"
git branch -M main
git remote add origin https://github.com/YOUR-USERNAME/iHatePDF.git
git push -u origin main
```

วิธีสำรอง: Settings → Pages → Deploy from a branch → `main` → `/ (root)`; วิธีนี้ไม่ต้องใช้ workflow pages แต่จะเผยแพร่ไฟล์ที่อยู่ใน root ด้วย (อย่าเก็บข้อมูลลับใน repo) จึงแนะนำ GitHub Actions มากกว่า

### ทดลองบนเครื่องก่อน

```bash
python -m http.server 8080
```

เปิด `http://localhost:8080` ใช้ 32 เครื่องมือ Local ได้ โดย 13 เครื่องมือภาพใหม่ไม่ต้องใช้ CDN ส่วนเครื่องมือ PDF ต้องเข้าถึง CDN ไม่ควรเปิด `index.html` โดยดับเบิลคลิกจากไฟล์โดยตรง เนื่องจาก browser restrictions ของ ES module

## 2. เปิดเครื่องมือ Server ทั้งหมดด้วย Docker

ต้องติดตั้ง Docker Desktop หรือ Docker Engine + Compose

```bash
docker compose up --build
```

### โหมด Host Pro Docker (สลับอัตโนมัติระหว่างเครื่อง Host ↔ GitHub Pages 24 ชม.)

หากเปิดใช้งานบนเครื่องคอมพิวเตอร์ของคุณด้วย Docker (20-core / RAM สูง) เพื่อใช้โมเดล AI ตัวใหญ่ (`RealESRGAN_x4plus_anime_6B`, `Real-ESRGAN_x2plus`, `silueta`) และโหมด **Studio Pro Grading** ให้รัน:

```bash
docker compose -f compose.host.yaml up --build
```

- **เมื่อเครื่อง Host เปิดอยู่:** หน้าเว็บ GitHub Pages (`https://thegoodofficeboy.github.io/iHatePDF/`) จะตรวจพบ `http://127.0.0.1:8000` อัตโนมัติภายใน 1.8 วินาที → เปลี่ยนปุ่มมุมขวาบนเป็น **`🟢 Host Docker Pro`** แล้วใช้พลังเต็มเครื่อง Host ทันที
- **เมื่อเครื่อง Host ปิดอยู่:** หน้าเว็บจะสลับกลับเป็น **`🟡 24/7 GitHub Mode`** อัตโนมัติ (Enhance Image รัน AI ในเบราว์เซอร์ฟรี 24 ชม. ไม่มีวันล่ม)
- **หากต้องการให้มือถือหรือเครื่องอื่นใช้ Host Docker ของคุณอัตโนมัติ (ฟรี 100% ผ่าน Cloudflare Tunnel + Auto-Start ตอนเปิด Windows):** รัน `powershell -ExecutionPolicy Bypass -File scripts/start-host-tunnel.ps1` (จะเปิด Docker + Cloudflare HTTPS Tunnel และซิงก์ URL ไปยัง branch `host-endpoint/host.json` ให้อุปกรณ์อื่นเชื่อมต่ออัตโนมัติโดยไม่ต้องตั้งค่าเอง) หากต้องการหยุดแชร์ชั่วคราวรัน `docker compose -f compose.host.yaml --profile tunnel down`
- สามารถปรับจูนพารามิเตอร์โหมดสี/แสงของแต่ละโปรไฟล์ได้โดยตรงที่ `backend/enhance_profiles.json`

เปิด `http://localhost:8000` ได้ทั้ง UI และ Backend ใน origin เดียวกัน ไม่ต้องตั้ง URL เพิ่ม (การแปลต้องตั้งบริการแปลแยก) หยุดด้วย `docker compose down`

หากต้องการให้หน้า GitHub Pages ใช้ Backend ให้ deploy Dockerfile บน VPS/container host ที่มี HTTPS แล้วกำหนด environment variable `ALLOWED_ORIGINS=https://YOUR-USERNAME.github.io` (ไม่มี path `/iHatePDF`) จากนั้นที่หน้าเว็บเลือก **ตั้งค่าเซิร์ฟเวอร์** → ใส่ origin ของ backend เช่น `https://pdf.example.com` → ทดสอบ → บันทึก เครื่องมือ Server จะขอความยินยอมก่อนส่งไฟล์

ตัวอย่างสำหรับทดสอบแบบไม่ใช้ Docker: `python -m venv .venv` แล้ว activate virtualenv (`.venv\Scripts\activate` บน Windows หรือ `source .venv/bin/activate` บน macOS/Linux), `pip install -r requirements.txt` แล้ว `python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000` ต้องติดตั้ง LibreOffice, Tesseract + ภาษาที่ใช้, Ghostscript, ICC sRGB และ dependencies ของ WeasyPrint แยกตามระบบปฏิบัติการ สำหรับ PDF/A ตั้ง `PDFA_ICC` หาก path ไม่ตรงกับ Debian default; สำหรับ Image Background Remover ให้ดาวน์โหลดโมเดล [Silueta ONNX](https://github.com/danielgatis/rembg/releases/download/v0.0.0/silueta.onnx) ไปไว้ที่ `models/silueta.onnx` หรือกำหนด `BG_MODEL` เป็น path ของโมเดล (Dockerfile จัดเตรียมและตรวจ SHA-256 ของโมเดลไว้ให้แล้ว)

### การแปล (ตัวเลือก)

ตั้ง `TRANSLATE_URL` เป็น origin ของ LibreTranslate ที่คุณดูแล เช่น `https://translate.example.com` และ `TRANSLATE_API_KEY` หากบริการต้องการ key; อย่าใส่ key ใน GitHub repository หรือ frontend ต้องติดตั้งโมเดลภาษาที่บริการรองรับ การแปลภาษาไทยขึ้นกับบริการที่เลือก แปลข้อความที่ดึงได้ไม่เกิน 20,000 อักขระ ส่งออก TXT ไม่รักษา layout; ต้องได้รับความยินยอมก่อนส่งข้อมูล

## 3. ตารางเปรียบเทียบฟังก์ชันและข้อจำกัด

| เครื่องมือ | โหมด | ขอบเขตเวอร์ชันนี้ |
|---|---|---|
| Merge PDF | Local | รวมตามลำดับไฟล์ |
| Split PDF | Local | แยกช่วงหรือทุกหน้าเป็น ZIP |
| Remove pages | Local | ลบตามเลขหน้า |
| Extract pages | Local | เลือกหน้าและคัดลอก |
| Organize PDF | Local | พิมพ์ลำดับหน้าใหม่ ไม่ใช่ drag thumbnails |
| Resize Pages | Local | ปรับขนาดหน้า PDF (เช่น หน้า A3 ให้เท่าหน้าอื่น ๆ ในไฟล์ หรือเปลี่ยนเป็น A4 / A3 / Letter) |
| Scan to PDF | Local | รูปถ่ายเอกสารเป็น PDF ไม่ใช่ระบบ QR sync หรือ deskew |
| Compress PDF | Local | Rasterize JPEG 3 ระดับ; อาจใหญ่ขึ้นและสูญเสีย selectable text, links, forms |
| Repair PDF | Server | เปิดแล้วเขียนโครงสร้างใหม่ ไม่รับประกันไฟล์เสียทุกชนิด |
| OCR PDF | Server | ไทย อังกฤษ จีน; เฉพาะหน้าที่ไม่พบข้อความเดิม |
| Image to PDF | Local | JPG/PNG/WebP/BMP/GIF/AVIF ที่เบราว์เซอร์อ่านได้, A4 หรือขนาดภาพ |
| Word to PDF | Server | LibreOffice; ฟอนต์/การจัดหน้าอาจแตกต่าง |
| Excel to PDF | Server | ตาม print layout ของ workbook |
| PowerPoint to PDF | Server | LibreOffice; animation ไม่คงอยู่ |
| HTML to PDF | Server | อัปโหลด HTML เท่านั้น ไม่รับ URL, บล็อก resource fetch |
| PDF to Image | Local | JPG/PNG/WebP, 72/144/216 DPI, ปรับคุณภาพ JPG/WebP, ภาพทั้งหน้า ZIP |
| PDF to Word | Server | DOCX จากข้อความ ไม่รักษา layout/รูป |
| PDF to Excel | Server | ตรวจตารางหรือข้อความแยกบรรทัด; ไม่มี OCR อัตโนมัติ |
| PDF to PowerPoint | Server | ภาพหนึ่งหน้าต่อหนึ่ง slide; แก้ไขเนื้อหาภาพไม่ได้ |
| PDF to PDF/A | Server | Ghostscript PDF/A-2b; ต้องตรวจ conformance ด้วย veraPDF เพิ่ม |
| Rotate PDF | Local | หมุนตามหน้าที่เลือก |
| Page numbers | Local | เลขเริ่มต้น ขนาด ตำแหน่ง |
| Watermark | Local | ข้อความแบบภาพ ขนาด สี ความทึบ |
| Crop PDF | Local | เปลี่ยน CropBox เท่านั้น ไม่ลบเนื้อหาที่ถูกตัด |
| Edit PDF | Local | เพิ่มข้อความแบบภาพ ไม่แก้ไขเนื้อหาเดิม |
| PDF Forms | Local | เพิ่ม text field/checkbox ทีละช่อง |
| Protect PDF | Server | AES-256 |
| Unlock PDF | Server | ต้องมีรหัสผ่านที่ถูกต้อง |
| Sign PDF | Local | ประทับรูป/ชื่อเท่านั้น ไม่ใช่ certificate-based signature หรือขอผู้อื่นลงนาม |
| Redact PDF | Server | ลบข้อความ/พื้นที่; ตรวจผลทุกหน้าก่อนเผยแพร่ ไม่รับประกันลบข้อมูลทุกชั้น/ทุกวัตถุ |
| Compare PDF | Local | เปรียบเทียบข้อความรายหน้าและส่งออก Markdown ไม่ใช่ pixel diff |
| Summarizer | Server | Extractive summary ไม่ใช่ generative AI; ไทยอาจมีข้อจำกัดจากการแบ่งคำ |
| Translate PDF | Server | TXT ผ่าน LibreTranslate ที่ตั้งค่าไว้ |
| PDF to Markdown | Local | ข้อความรายหน้า ไม่คงตาราง/โครงสร้างเต็มรูปแบบ |
| Workflow | Local | หมุน → ลายน้ำ → เลขหน้า แบบลำดับคงที่ |

ไม่มีบัญชีผู้ใช้, ชำระเงิน, Google Drive/Dropbox, cloud storage, multi-user e-signature, mobile sync, visual page editor, full layout reconstruction หรือระบบ AI ระดับบริการเชิงพาณิชย์

### ใหม่ใน Version 2.0 — เครื่องมือรูปภาพ

หน้าแรกมีตัวเลือก PDF และรูปภาพ พร้อมเมนูค้นหาและหมวดย่อยแยกกัน ลิงก์ตรง `#pdf-tools` และ `#image-tools` ใช้ได้บน GitHub Pages

| เครื่องมือภาพใหม่ | โหมด | รายละเอียด |
|---|---|---|
| Convert Image | Local | JPG/PNG/WebP/BMP/GIF/AVIF → JPG/PNG/WebP/BMP |
| Convert to JPG | Local | คุณภาพ 1–100%, เลือกสีพื้นหลัง |
| Convert to PNG | Local | รองรับ alpha transparency |
| Convert to WebP | Local | ปรับคุณภาพและรองรับ alpha |
| Convert to BMP | Local | BMP 24-bit, เลือกสีพื้นหลัง |
| Compress Image | Local | JPG/WebP, คงจำนวนพิกเซล, แสดง % ขนาดก่อน/หลัง |
| Resize Image | Local | ขนาด px, คงสัดส่วนหรือยืดภาพ |
| Crop Image | Local | พิกัด X/Y และความกว้างสูงเป็น px |
| Rotate Image | Local | 90/180/270 องศา |
| Flip Image | Local | แนวนอน/แนวตั้ง |
| Image Watermark | Local | ข้อความ ขนาด สี ตำแหน่ง ความทึบ |
| Grayscale Image | Local | เฉดเทา |
| Remove Metadata | Local | สร้างภาพจากพิกเซลใหม่ ไม่คัดลอก EXIF/GPS เดิม |
| Image Background Remover | Server (Host Pro 1024px / Cloud) | Host Docker ใช้โมเดล BRIA RMBG-1.4 (1024px) + Guided Alpha Matting + ลบขอบสีอัตโนมัติ (fallback ไป Render `u2netp` เมื่อ Host ปิด); เลือกความเนียนขอบและพื้นหลังโปร่งใสหรือสีทึบ |
| Enhance Image | Local (AI WebGPU/WASM) | ปรับแสง สี ลบ noise และขยายความละเอียด 1080p / 2K / 4K ด้วย AI Real-ESRGAN v3 ONNX ในเบราว์เซอร์ (ฟรี 24 ชม. ไม่อัปโหลดภาพ) พร้อมแถบเทียบก่อน–หลังและซูม 2.5× (มีตัวเลือก ✨ AI Studio Gemini เสริม) |
| AI Edit (Gemini) | Server | ใช้ ✨ AI Studio (Gemini Nano Banana 2 Lite / 2.1) ลบวัตถุ เปลี่ยนพื้นหลัง ซ่อมภาพ หรือแต่งภาพตาม Prompt (ต้องตั้ง `GEMINI_API_KEY` บน Backend หรือใส่คีย์ในปุ่มตั้งค่า) |
| Advanced Image Converter | Server | รับ HEIC/HEIF/TIFF/ICO และไฟล์ภาพทั่วไป; ส่งออก JPG/PNG/WebP/BMP/TIFF/GIF/ICO |

- เครื่องมือภาพ Local ใช้ Canvas/createImageBitmap และ ZIP STORE ที่เขียนไว้ในโปรเจกต์ ไม่มี CDN หรือการส่งไฟล์ภาพไป Backend; รองรับการเลือกหลายไฟล์สูงสุด 30 ไฟล์ (ยกเว้น Crop และ Advanced ครั้งละ 1 ไฟล์) และดาวน์โหลด ZIP อัตโนมัติเมื่อมีหลายไฟล์
- Image Background Remover ทำงานบน Backend ที่ผู้ใช้กำหนดและขอความยินยอมก่อนอัปโหลดภาพ ใช้ Silueta ONNX บน CPU; จำกัดด้านภาพที่ใช้ประมวลผลไว้ที่ 4,096 px และคง alpha เดิมของภาพไว้เมื่อสร้าง mask
- จำกัดขนาดไฟล์รวม 100 MB, ภาพแต่ละด้านไม่เกิน 12,000 px และไม่เกิน 30 MP, ผลลัพธ์ภาพรวมไม่เกิน 150 MB; หน่วยความจำเบราว์เซอร์อาจจำกัดต่ำกว่านี้
- GIF/AVIF เคลื่อนไหวและ TIFF หลายหน้าใช้เฉพาะภาพแรก; การอ่าน AVIF/BMP/GIF ขึ้นกับเบราว์เซอร์; ไม่รองรับการสร้างภาพเคลื่อนไหวหรือส่งออก HEIC; HEIC/HEIF ต้องติดตั้ง pillow-heif ใน Backend (รวมใน requirements.txt แล้ว)
- JPEG/BMP ไม่รองรับความโปร่งใส ระบบจะเติมพื้นหลังตามสีที่เลือก; PNG/WebP รองรับ alpha; การเข้ารหัสใหม่อาจเปลี่ยนสี โปรไฟล์สี หรือความละเอียด DPI; ไม่รับประกันว่าไฟล์จะเล็กลงทุกครั้ง
- ยังไม่มี OCR ภาพโดยตรงหรือการครอปแบบลากกรอบ; การลบ metadata ไม่ได้ลบข้อความหรือข้อมูลส่วนบุคคลที่มองเห็นอยู่ในภาพ

## 4. โครงสร้างและเทคโนโลยี

```
index.html                    หน้าเว็บและ workspace
privacy.html                  ข้อมูล privacy
assets/style.css              responsive UI
assets/tools.js               50 tool definitions
assets/app.js                 router, search, options, upload/download
assets/local.js               PDF processing (browser)
assets/images.js              Native Canvas, BMP encoder, ZIP, image processing
assets/logo.svg               โลโก้ที่สร้างใหม่
backend/main.py               FastAPI + processing engine
backend/images.py             Pillow / HEIF conversion
backend/enhance.py            Real-ESRGAN v3 ONNX 4K super-resolution & Pillow/NumPy enhancement
backend/background.py         Silueta ONNX background removal
Dockerfile / compose.yaml     ตัวอย่าง self-host
requirements.txt              Python dependencies
.github/workflows/pages.yml   GitHub Pages deployment
.github/workflows/tests.yml   CI
 tests/                       smoke tests
```

Frontend: HTML/CSS/ES modules, pdf-lib 1.17.1, PDF.js 4.10.38, JSZip 3.10.1 ผ่าน jsDelivr (ครั้งแรกต้องเข้าถึง CDN) Backend: FastAPI, PyMuPDF, LibreOffice, Tesseract, Ghostscript, WeasyPrint, python-docx, openpyxl, python-pptx, Pillow, pillow-heif, NumPy, ONNX Runtime.

API: `GET /api/health` และ `POST /api/process/{tool}` แบบ multipart: `files` (ไฟล์เดียว), `options` (JSON string) ส่งผลลัพธ์เป็น attachment

## 5. การทดสอบและข้อควรระวังก่อนเปิดสาธารณะ

```bash
pip install -r requirements.txt pytest
python -m pytest -q
npm test
```

- จำกัดไฟล์รวม 100 MB, 200 หน้าต่อ PDF และ 500 หน้าสำหรับการรวมแบบ Local เป็นค่าตั้งต้น; อุปกรณ์มือถืออาจรับไฟล์ได้น้อยกว่า
- ไฟล์ที่เข้ารหัสต้อง Unlock ก่อนใช้เครื่องมืออื่น; การแก้ PDF อาจทำให้ลายเซ็นดิจิทัลเดิมใช้ไม่ได้; การ stamp/crop บนหน้าที่หมุนหรือมี CropBox พิเศษอาจต้องปรับตำแหน่งและตรวจผลเอง
- Backend เป็น reference implementation สำหรับ self-host ไม่ใช่ production hardened: ไม่มี authentication, rate limiting, request-body streaming limit ก่อน multipart parser, sandbox แยกต่อ job, antivirus หรือ job queue; CORS ไม่ใช่การยืนยันตัวตน ควรใช้ reverse proxy ที่จำกัด body/เวลาและ rate, auth, container isolation, egress restrictions (Office/HTML/PDF parser อาจพบไฟล์อันตราย), resource caps, TLS และตรวจสอบ dependency vulnerabilities ก่อนเปิดอินเทอร์เน็ต ไม่ควรเปิดรับไฟล์ที่ไม่น่าเชื่อถือในระบบองค์กรโดยไม่เพิ่มการป้องกัน
- CDN เป็น dependency ที่ทำงานในหน้าเว็บ; สำหรับข้อมูลลับควร self-host library ที่ตรวจสอบแล้ว และทดสอบ browser จริงบนอุปกรณ์เป้าหมาย
- PyMuPDF/Ghostscript มีเงื่อนไข AGPL หรือ commercial licensing; ตรวจสอบข้อผูกพันของ dependencies และกำหนด license ให้เหมาะสมก่อนเผยแพร่สาธารณะ/เชิงพาณิชย์ โปรเจกต์นี้ยังไม่ได้เลือก license สำหรับโค้ดของผู้ใช้ และไม่มีการอ้างสิทธิ์ในแบรนด์ iLovePDF ควรตรวจสอบเครื่องหมายการค้า iHatePDF ก่อนนำไปใช้เชิงพาณิชย์

อ้างอิงการวิเคราะห์ฟังก์ชัน: https://www.ilovepdf.com/ และ https://www.ilovepdf.com/pricing

### ผลทดสอบในสภาพแวดล้อมที่สร้างไฟล์

- Python backend: 12 tests passed (รวม AES-256 round trip, redaction, repair, Office export, DOCX → PDF, HTML → PDF, PDF/A metadata และ OCR ภาษาอังกฤษ)
- JavaScript: 6 tests passed (PDF page ranges, registry, image categories, resize/crop geometry, BMP/ZIP headers and CRC32) และ syntax check ผ่านทั้ง 4 modules
- ยังไม่ได้ทดสอบการประมวลผล Local แบบ end-to-end เนื่องจากสภาพแวดล้อมนี้บล็อก browser navigation และไม่สามารถ resolve CDN ได้; ยังไม่ได้ build Docker image หรือ deploy GitHub Pages จริง และยังไม่ได้ทดสอบ LibreTranslate หรือ HEIC จริง; ทดสอบ Backend PNG → JPG/PNG/WebP/BMP/TIFF/GIF/ICO ผ่าน API แล้ว แต่ยังไม่ได้ยืนยันการแปลงรูปภาพผ่านหน้าเว็บจริง
