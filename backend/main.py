"""iHatePDF reference backend. Deploy behind authentication/resource controls."""
from __future__ import annotations
import io, json, os, re, shutil, subprocess, tempfile, threading, time, uuid
from collections import Counter
from pathlib import Path
import fitz
from .images import convert_image
from .background import remove_background, MODEL as BG_MODEL_PATH
from .enhance import enhance_image, is_host_pro, available_sr_models
from .gemini_ai import GEMINI_MODELS, gemini_summarize, gemini_translate, gemini_ocr_pdf, gemini_edit_image
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response, FileResponse
from fastapi.staticfiles import StaticFiles

ROOT=Path(__file__).resolve().parent.parent
MAX_BYTES=100*1024*1024
MAX_OUTPUT=150*1024*1024
MAX_PAGES=200
SERVICES={'word-pdf':{'.doc','.docx','.odt'},'ppt-pdf':{'.ppt','.pptx','.odp'},'excel-pdf':{'.xls','.xlsx','.ods'},'html-pdf':{'.html','.htm'},**{x:{'.pdf'} for x in ['pdf-word','pdf-ppt','pdf-excel','protect','unlock','repair','ocr','pdfa','redact','summarize','translate']}}
SERVICES['image-advanced']={'.jpg','.jpeg','.png','.webp','.bmp','.gif','.avif','.heic','.heif','.tif','.tiff','.ico'}
SERVICES['image-remove-bg']={'.jpg','.jpeg','.png','.webp','.bmp'}
SERVICES['image-enhance']={'.jpg','.jpeg','.png','.webp','.bmp','.gif','.avif','.heic','.heif','.tif','.tiff'}
SERVICES['image-ai-edit']={'.jpg','.jpeg','.png','.webp','.bmp','.heic','.heif','.tif','.tiff'}
app=FastAPI(title='iHatePDF API',version='2.0.0',docs_url=None,redoc_url=None)
origins=[x.strip() for x in os.environ.get('ALLOWED_ORIGINS','').split(',') if x.strip()]
if is_host_pro() and not origins:
    origins=['https://thegoodofficeboy.github.io','http://localhost:8080','http://127.0.0.1:8080','http://localhost:8000','http://127.0.0.1:8000']
if origins: app.add_middleware(CORSMiddleware,allow_origins=origins,allow_methods=['GET','POST','OPTIONS'],allow_headers=['Content-Type','X-Gemini-Key'],expose_headers=['Content-Disposition'],allow_credentials=False)
@app.middleware('http')
async def pna_header(request,call_next):
    origin=request.headers.get('origin','')
    if request.method=='OPTIONS' and origin in origins:
        return Response(status_code=204,headers={
            'Access-Control-Allow-Origin':origin,
            'Access-Control-Allow-Methods':'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers':request.headers.get('access-control-request-headers','Content-Type, X-Gemini-Key'),
            'Access-Control-Allow-Private-Network':'true',
            'Access-Control-Max-Age':'600',
            'Vary':'Origin, Access-Control-Request-Method, Access-Control-Request-Headers, Access-Control-Request-Private-Network',
        })
    res=await call_next(request)
    if request.headers.get('access-control-request-private-network')=='true' or is_host_pro():
        res.headers['Access-Control-Allow-Private-Network']='true'
    return res
lock=threading.BoundedSemaphore(4 if is_host_pro() else 2)
enhance_jobs={}
enhance_jobs_lock=threading.Lock()

def _prune_enhance_jobs():
    now=time.monotonic()
    with enhance_jobs_lock:
        for jid in [k for k,v in enhance_jobs.items() if now-v['updated']>300]:
            enhance_jobs.pop(jid,None)

@app.get('/api/health')
def health():
    return {'service':'iHatePDF','version':'2.0.0','tier':'host-pro' if is_host_pro() else 'cloud','bg_model':BG_MODEL_PATH.name,'models':available_sr_models(),'gemini':bool(os.getenv('GEMINI_API_KEY')),'gemini_models':GEMINI_MODELS,'translation':bool(translate_url()),'tools':sorted(SERVICES)}

def fail(msg): raise ValueError(msg)
def translate_url(): return os.getenv('TRANSLATE_URL') or 'https://ihatepdf-translate.onrender.com'
def optstr(o,key,default='',limit=1000):
    value=o.get(key,default)
    if not isinstance(value,str) or len(value)>limit: fail(f'Invalid option: {key}')
    return value

def optint(o,key,default,lo,hi):
    v=o.get(key,default)
    if isinstance(v,bool) or not isinstance(v,(int,float)) or int(v)!=v or not lo<=v<=hi: fail(f'Invalid option: {key}')
    return int(v)

def open_pdf(data,password=None):
    doc=fitz.open(stream=data,filetype='pdf')
    try:
        if doc.needs_pass:
            if password is None or not doc.authenticate(password): fail('PDF is password protected or password is incorrect')
        if not 1<=len(doc)<=MAX_PAGES: fail(f'PDF must have 1–{MAX_PAGES} pages')
        return doc
    except Exception: doc.close(); raise

def pdf_bytes(doc,**kwargs): return doc.tobytes(garbage=4,deflate=True,**kwargs)
def selected_pages(raw,n):
    if not raw.strip(): return list(range(n))
    result=set()
    for tok in raw.split(','):
        m=re.fullmatch(r'\s*(\d+)\s*(?:-\s*(\d+)\s*)?',tok)
        if not m: fail('Invalid page range')
        a,b=int(m[1]),int(m[2] or m[1])
        if not 1<=a<=b<=n: fail('Page range outside document')
        result.update(range(a-1,b))
    return sorted(result)

def process_cmd(args,timeout=120,**kwargs):
    try: subprocess.run(args,check=True,timeout=timeout,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,**kwargs)
    except FileNotFoundError: fail('Required server executable is not installed')
    except subprocess.TimeoutExpired: fail('Conversion timed out')
    except subprocess.CalledProcessError: fail('Conversion failed. Check source file and server dependencies.')

def office(data,ext,tmp):
    src=tmp/('input'+ext);src.write_bytes(data)
    profile=(tmp/'lo-profile').as_uri()
    process_cmd(['soffice',f'-env:UserInstallation={profile}','--headless','--nologo','--nodefault','--norestore','--convert-to','pdf','--outdir',str(tmp),str(src)])
    dest=tmp/'input.pdf'
    if not dest.exists(): fail('Office conversion produced no file')
    if dest.stat().st_size>MAX_OUTPUT: fail('Output exceeds size limit')
    return dest.read_bytes()

def html_pdf(data):
    from weasyprint import HTML
    from bs4 import BeautifulSoup
    soup=BeautifulSoup(data,'html.parser')
    for tag in soup(['script','iframe','object','embed','link','base','svg','form']): tag.decompose()
    def denied(*args,**kwargs): raise ValueError('External resources disabled')
    return HTML(string=str(soup),url_fetcher=denied).write_pdf()

def pdfa(data,tmp):
    icc=Path(os.getenv('PDFA_ICC','/usr/share/color/icc/ghostscript/srgb.icc'))
    if not icc.exists(): fail('ICC profile not available')
    src=tmp/'input.pdf';src.write_bytes(data);dest=tmp/'output.pdf';prefix=tmp/'pdfa.ps'
    # Explicit output intent using a trusted local ICC profile.
    safe=str(icc).replace('\\','\\\\').replace('(','\\(').replace(')','\\)')
    prefix.write_text(f'''%!PS
[/_objdef {{icc_PDFA}} /type /stream /OBJ pdfmark
[{{icc_PDFA}} << /N 3 >> /PUT pdfmark
[{{icc_PDFA}} ({safe}) (r) file /PUT pdfmark
[/_objdef {{OutputIntent_PDFA}} /type /dict /OBJ pdfmark
[{{OutputIntent_PDFA}} << /Type /OutputIntent /S /GTS_PDFA1 /DestOutputProfile {{icc_PDFA}} /OutputConditionIdentifier (sRGB) /Info (sRGB) >> /PUT pdfmark
[{{Catalog}} << /OutputIntents [{{OutputIntent_PDFA}}] >> /PUT pdfmark
''')
    process_cmd(['gs','-dSAFER',f'--permit-file-read={icc}','-dBATCH','-dNOPAUSE','-dPDFA=2','-dPDFACompatibilityPolicy=1','-sDEVICE=pdfwrite','-sColorConversionStrategy=RGB',f'-sOutputFile={dest}',str(prefix),str(src)])
    if not dest.exists() or dest.stat().st_size>MAX_OUTPUT: fail('PDF/A conversion failed or output too large')
    return dest.read_bytes()

def ocr_pdf(doc,o,tmp):
    lang=optstr(o,'lang','tha+eng',30)
    if lang not in {'tha+eng','eng','chi_sim+eng'}: fail('Unsupported OCR language')
    out=fitz.open()
    try:
        for i,page in enumerate(doc):
            # Keep existing searchable text when available.
            if page.get_text().strip(): out.insert_pdf(doc,from_page=i,to_page=i);continue
            scale=min(2.5,(18_000_000/max(1,page.rect.width*page.rect.height))**0.5)
            pix=page.get_pixmap(matrix=fitz.Matrix(scale,scale),alpha=False)
            png=tmp/'ocr.png';pix.save(str(png));base=tmp/'ocr-page'
            process_cmd(['tesseract',str(png),str(base),'-l',lang,'--dpi',str(max(1,round(72*scale))),'pdf'],timeout=25)
            with fitz.open(str(base)+'.pdf') as page_doc: out.insert_pdf(page_doc)
            (tmp/'ocr-page.pdf').unlink(missing_ok=True)
        return pdf_bytes(out)
    finally: out.close()

def docx_from(doc):
    from docx import Document
    d=Document()
    for i,p in enumerate(doc):
        if i: d.add_page_break()
        for line in p.get_text(sort=True).splitlines(): d.add_paragraph(line)
    stream=io.BytesIO();d.save(stream);return stream.getvalue()

def excel_from(doc):
    from openpyxl import Workbook
    w=Workbook();w.remove(w.active)
    for i,p in enumerate(doc):
        sheet=w.create_sheet(f'Page {i+1}')
        tables=p.find_tables().tables
        if tables:
            for t in tables:
                for row in t.extract():
                    sheet.append([str(x) if x is not None else '' for x in row]);
                    # Never interpret extracted text as a spreadsheet formula.
                    for c in sheet[sheet.max_row]: c.data_type='s'
                sheet.append([])
        else:
            for line in p.get_text(sort=True).splitlines():
                c=sheet.cell(sheet.max_row+1 if sheet['A1'].value is not None else 1,1,line);c.data_type='s'
    stream=io.BytesIO();w.save(stream);return stream.getvalue()

def ppt_from(doc):
    from pptx import Presentation
    from pptx.util import Inches
    r=Presentation();r.slide_width=Inches(13.333);r.slide_height=Inches(7.5)
    for p in doc:
        scale=min(1.5,(12_000_000/max(1,p.rect.width*p.rect.height))**0.5)
        pix=p.get_pixmap(matrix=fitz.Matrix(scale,scale),alpha=False)
        s=r.slides.add_slide(r.slide_layouts[6]);ratio=min(r.slide_width/pix.width,r.slide_height/pix.height);w,h=int(pix.width*ratio),int(pix.height*ratio)
        s.shapes.add_picture(io.BytesIO(pix.tobytes('png')),(r.slide_width-w)//2,(r.slide_height-h)//2,w,h)
    stream=io.BytesIO();r.save(stream);return stream.getvalue()

def summary(text,count):
    # Extractive ranking, not a generative AI model.
    sentences=[s.strip() for s in re.split(r'(?<=[.!?。！？])\s+|\n+',text) if len(s.strip())>10]
    if not sentences: return text.strip()
    words=lambda s: re.findall(r'[^\W_]+',s.casefold())
    freq=Counter(w for w in words(text) if len(w)>2)
    score=lambda s: sum(freq[w] for w in set(words(s)))/max(1,len(words(s)))**0.5
    best=sorted(sorted(range(len(sentences)),key=lambda i:score(sentences[i]),reverse=True)[:count])
    return '\n\n'.join('- '+sentences[i] for i in best)

def translate(text,o):
    import httpx
    url=translate_url()
    source=optstr(o,'source','auto',10);target=optstr(o,'target','th',10)
    if source not in {'auto','en','th','zh'} or target not in {'th','en','zh','ja'}: fail('Unsupported language')
    if len(text)>20000: fail('Translation limited to 20,000 extracted characters per task')
    payload={'q':text,'source':source,'target':target,'format':'text'}
    if os.getenv('TRANSLATE_API_KEY'): payload['api_key']=os.environ['TRANSLATE_API_KEY']
    try:
        r=httpx.post(url.rstrip('/')+'/translate',json=payload,timeout=90,follow_redirects=False);r.raise_for_status();return r.json()['translatedText']
    except Exception: fail('Translation service unavailable or language not supported')

def process(tool,data,ext,o,tmp,gemini_key=None):
    if tool=='image-remove-bg': return remove_background(data,o)
    if tool=='image-ai-edit': return gemini_edit_image(data,ext,o,gemini_key)
    if tool=='image-enhance':
        if o.get('engine')=='gemini': return gemini_edit_image(data,ext,o,gemini_key)
        return enhance_image(data,ext,o)
    if tool=='image-advanced': return convert_image(data,ext,o)
    if tool in {'word-pdf','ppt-pdf','excel-pdf'}: return office(data,ext,tmp),'pdf','application/pdf'
    if tool=='html-pdf': return html_pdf(data),'pdf','application/pdf'
    password=optstr(o,'password',limit=127) if tool=='unlock' else None
    with open_pdf(data,password) as doc:
        if tool=='unlock': return pdf_bytes(doc,encryption=fitz.PDF_ENCRYPT_NONE),'pdf','application/pdf'
        if tool=='protect':
            pw=optstr(o,'password',limit=127)
            if len(pw)<6 or len(pw.encode())>127: fail('Password must have at least 6 characters and at most 127 UTF-8 bytes')
            return pdf_bytes(doc,encryption=fitz.PDF_ENCRYPT_AES_256,user_pw=pw,owner_pw=pw),'pdf','application/pdf'
        if tool=='repair': return pdf_bytes(doc),'pdf','application/pdf'
        if tool=='pdfa': return pdfa(data,tmp),'pdf','application/pdf'
        if tool=='ocr':
            if o.get('engine')=='gemini': return gemini_ocr_pdf(doc,optstr(o,'lang','tha+eng',30),gemini_key),'pdf','application/pdf'
            return ocr_pdf(doc,o,tmp),'pdf','application/pdf'
        if tool=='pdf-word': return docx_from(doc),'docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        if tool=='pdf-excel': return excel_from(doc),'xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        if tool=='pdf-ppt': return ppt_from(doc),'pptx','application/vnd.openxmlformats-officedocument.presentationml.presentation'
        if tool=='redact':
            text=optstr(o,'text',limit=300);raw=optstr(o,'rect',limit=100);hits=0
            if not text.strip() and not raw.strip(): fail('Enter text or a rectangle to redact')
            rect=None
            if raw.strip():
                try:
                    vals=[float(x) for x in raw.split(',')];rect=fitz.Rect(*vals)
                    if rect.is_empty or rect.is_infinite or not rect.is_valid: fail('Invalid rectangle')
                except (TypeError,ValueError): fail('Rectangle must be x0,y0,x1,y1')
            for i in selected_pages(optstr(o,'pages'),len(doc)):
                page=doc[i];matches=page.search_for(text) if text.strip() else []
                if rect is not None:
                    rr=rect & page.rect
                    if not rr.is_empty: matches.append(rr)
                for r in matches: page.add_redact_annot(r,fill=(0,0,0));hits+=1
                if matches: page.apply_redactions(images=2,graphics=1,text=0)
            if not hits: fail('No matching text or area found')
            # Drop metadata and attachments as additional hygiene (not forensic assurance).
            doc.set_metadata({});doc.del_xml_metadata()
            for name in doc.embfile_names(): doc.embfile_del(name)
            return pdf_bytes(doc),'pdf','application/pdf'
        text='\n\n'.join(p.get_text(sort=True) for p in doc)
        if not text.strip(): fail('No selectable text. Run OCR first.')
        if tool=='summarize':
            if o.get('engine')=='gemini': return gemini_summarize(text,optint(o,'sentences',8,1,30),gemini_key).encode(),'txt','text/plain; charset=utf-8'
            return summary(text,optint(o,'sentences',8,1,30)).encode(),'txt','text/plain; charset=utf-8'
        if tool=='translate':
            if o.get('engine')=='gemini': return gemini_translate(text,optstr(o,'source','auto',10),optstr(o,'target','th',10),gemini_key).encode(),'txt','text/plain; charset=utf-8'
            return translate(text,o).encode(),'txt','text/plain; charset=utf-8'
    fail('Unsupported tool')

@app.post('/api/process/{tool}')
def process_endpoint(tool:str,files:list[UploadFile]=File(...),options:str=Form('{}'),x_gemini_key:str|None=Header(default=None)):
    if tool not in SERVICES: raise HTTPException(404,'Unknown tool')
    if len(files)!=1: raise HTTPException(400,'This tool accepts exactly one file')
    if len(options)>10000: raise HTTPException(400,'Options too large')
    try:
        o=json.loads(options)
        if not isinstance(o,dict): fail('Options must be a JSON object')
    except (ValueError,TypeError): raise HTTPException(400,'Invalid options')
    f=files[0];ext=Path(f.filename or '').suffix.lower()
    if ext not in SERVICES[tool]: raise HTTPException(400,'Unsupported file extension')
    if not lock.acquire(blocking=False): raise HTTPException(503,'Server busy, try again')
    try:
        data=f.file.read(MAX_BYTES+1)
        if not data or len(data)>MAX_BYTES: raise HTTPException(413,'Empty file or maximum 100 MB exceeded')
        with tempfile.TemporaryDirectory(prefix='ihatepdf-') as folder:
            result,suffix,mime=process(tool,data,ext,o,Path(folder),gemini_key=x_gemini_key)
        if len(result)>MAX_OUTPUT: raise HTTPException(413,'Output exceeds 150 MB')
        return Response(result,media_type=mime,headers={'Content-Disposition':f'attachment; filename="iHatePDF-{tool}.{suffix}"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
    except HTTPException: raise
    except ValueError as e: raise HTTPException(400,str(e)) from None
    except Exception: raise HTTPException(422,'Unable to process this document. Check file format and server dependencies.') from None
    finally: lock.release();f.file.close()

@app.post('/api/enhance/start')
def enhance_start(files:list[UploadFile]=File(...),options:str=Form('{}'),x_gemini_key:str|None=Header(default=None)):
    _prune_enhance_jobs()
    if len(files)!=1: raise HTTPException(400,'This tool accepts exactly one file')
    if len(options)>10000: raise HTTPException(400,'Options too large')
    try:
        o=json.loads(options)
        if not isinstance(o,dict): fail('Options must be a JSON object')
    except (ValueError,TypeError): raise HTTPException(400,'Invalid options')
    f=files[0];ext=Path(f.filename or '').suffix.lower()
    if ext not in SERVICES['image-enhance']: raise HTTPException(400,'Unsupported file extension')
    try:
        data=f.file.read(MAX_BYTES+1)
    finally:
        f.file.close()
    if not data or len(data)>MAX_BYTES: raise HTTPException(413,'Empty file or maximum 100 MB exceeded')
    if not lock.acquire(blocking=False): raise HTTPException(503,'Server busy, try again')
    jid=uuid.uuid4().hex
    with enhance_jobs_lock:
        enhance_jobs[jid]={'status':'running','progress':5,'message':'เริ่มประมวลผลบนเซิร์ฟเวอร์…','updated':time.monotonic(),'result':None,'error':None}
    def worker():
        def on_progress(pct,msg):
            with enhance_jobs_lock:
                if jid in enhance_jobs:
                    enhance_jobs[jid].update({'progress':pct,'message':msg,'updated':time.monotonic()})
        try:
            res=gemini_edit_image(data,ext,o,x_gemini_key) if o.get('engine')=='gemini' else enhance_image(data,ext,o,progress=on_progress)
            if len(res[0])>MAX_OUTPUT: raise ValueError('Output exceeds 150 MB')
            with enhance_jobs_lock:
                if jid in enhance_jobs:
                    enhance_jobs[jid].update({'status':'done','progress':100,'message':'เสร็จเรียบร้อย','result':res,'updated':time.monotonic()})
        except ValueError as e:
            with enhance_jobs_lock:
                if jid in enhance_jobs:
                    enhance_jobs[jid].update({'status':'error','error':str(e),'updated':time.monotonic()})
        except Exception:
            with enhance_jobs_lock:
                if jid in enhance_jobs:
                    enhance_jobs[jid].update({'status':'error','error':'Unable to process this image. Check file format and server dependencies.','updated':time.monotonic()})
        finally:
            lock.release()
    threading.Thread(target=worker,daemon=True).start()
    return {'job_id':jid}

@app.get('/api/enhance/status/{job_id}')
def enhance_status(job_id:str):
    _prune_enhance_jobs()
    with enhance_jobs_lock:
        job=enhance_jobs.get(job_id)
        if not job: raise HTTPException(404,'Job not found or expired')
        return {'status':job['status'],'progress':job['progress'],'message':job['message'],'error':job['error']}

@app.get('/api/enhance/result/{job_id}')
def enhance_result(job_id:str):
    with enhance_jobs_lock:
        job=enhance_jobs.get(job_id)
        if not job or job['status']!='done' or not job['result']:
            raise HTTPException(404,'Result not ready or expired')
        result,suffix,mime=job['result']
        enhance_jobs.pop(job_id,None)
    return Response(result,media_type=mime,headers={'Content-Disposition':f'attachment; filename="iHatePDF-image-enhance.{suffix}"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})

@app.get('/')
def index(): return FileResponse(ROOT/'index.html')
@app.get('/privacy.html')
def privacy(): return FileResponse(ROOT/'privacy.html')
app.mount('/assets',StaticFiles(directory=ROOT/'assets'),name='assets')
