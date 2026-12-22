import io,json,shutil
import fitz,pytest
from fastapi.testclient import TestClient
from backend.main import app
from docx import Document
from openpyxl import load_workbook
from pptx import Presentation
client=TestClient(app)
@pytest.fixture
def pdf():
    with fitz.open() as d:
        p=d.new_page();p.insert_text((70,70),'Hello world. SECRET123. The document is useful.');d.new_page().insert_text((70,70),'Second page of the test document.');return d.tobytes()
def post(tool,data,opts=None,name='input.pdf'):
    return client.post('/api/process/'+tool,files={'files':(name,data,'application/octet-stream')},data={'options':json.dumps(opts or {})})
def ok(r):
    assert r.status_code==200,r.text[:300];assert 'attachment' in r.headers['content-disposition'];return r.content
def test_health():
    assert client.get('/api/health').json()['service']=='iHatePDF';assert client.get('/').status_code==200

def test_password_roundtrip(pdf):
    enc=ok(post('protect',pdf,{'password':'Test1234'}))
    with fitz.open(stream=enc,filetype='pdf') as d: assert d.needs_pass
    assert post('unlock',enc,{'password':'incorrect'}).status_code==400
    dec=ok(post('unlock',enc,{'password':'Test1234'}))
    with fitz.open(stream=dec,filetype='pdf') as d: assert not d.needs_pass and len(d)==2

def test_redact(pdf):
    result=ok(post('redact',pdf,{'text':'SECRET123'}))
    with fitz.open(stream=result,filetype='pdf') as d:
        assert 'SECRET123' not in d[0].get_text();assert 'Hello' in d[0].get_text()
    assert post('redact',pdf,{'text':'not-found'}).status_code==400

def test_repair(pdf):
    with fitz.open(stream=ok(post('repair',pdf)),filetype='pdf') as d: assert len(d)==2

def test_office_exports(pdf):
    doc=Document(io.BytesIO(ok(post('pdf-word',pdf))));assert any('Hello' in p.text for p in doc.paragraphs)
    book=load_workbook(io.BytesIO(ok(post('pdf-excel',pdf))));assert 'Hello' in str(book['Page 1']['A1'].value)
    deck=Presentation(io.BytesIO(ok(post('pdf-ppt',pdf))));assert len(deck.slides)==2

def test_summary(pdf):
    assert b'Hello' in ok(post('summarize',pdf,{'sentences':5}))

def test_html():
    data=ok(post('html-pdf',b'<h1>Hello HTML</h1>',name='input.html'))
    with fitz.open(stream=data,filetype='pdf') as d: assert 'Hello HTML' in d[0].get_text()

def test_errors(pdf):
    assert post('unknown',pdf).status_code==404;assert post('protect',pdf,{'password':'x'}).status_code==400
    assert post('repair',b'bad').status_code==422;assert post('repair',pdf,name='x.exe').status_code==400

@pytest.mark.skipif(not shutil.which('soffice'),reason='LibreOffice unavailable')
def test_word_to_pdf():
    d=Document();d.add_paragraph('Office conversion smoke test');s=io.BytesIO();d.save(s)
    with fitz.open(stream=ok(post('word-pdf',s.getvalue(),name='test.docx')),filetype='pdf') as x: assert 'Office conversion' in x[0].get_text()

@pytest.mark.skipif(not shutil.which('gs'),reason='Ghostscript unavailable')
def test_pdfa(pdf):
    with fitz.open(stream=ok(post('pdfa',pdf)),filetype='pdf') as d:
        assert len(d)==2;assert 'pdfaid:part' in d.get_xml_metadata()

@pytest.mark.skipif(not shutil.which('tesseract'),reason='Tesseract unavailable')
def test_ocr(pdf):
    with fitz.open(stream=pdf,filetype='pdf') as original,fitz.open() as scanned:
        p=original[0];image=p.get_pixmap(matrix=fitz.Matrix(2,2));scanned.new_page(width=p.rect.width,height=p.rect.height).insert_image(p.rect,pixmap=image);data=scanned.tobytes()
    with fitz.open(stream=ok(post('ocr',data,{'lang':'eng'})),filetype='pdf') as d: assert 'Hello' in d[0].get_text()

def test_image_formats():
    from PIL import Image
    img=Image.new('RGBA',(40,20),(255,0,0,100));b=io.BytesIO();img.save(b,format='PNG')
    for fmt,expected in [('jpg','JPEG'),('png','PNG'),('webp','WEBP'),('bmp','BMP'),('tiff','TIFF'),('gif','GIF'),('ico','ICO')]:
        result=ok(post('image-advanced',b.getvalue(),{'format':fmt},name='input.png'))
        with Image.open(io.BytesIO(result)) as out: assert out.format==expected and out.size==(40,20)
    assert post('image-advanced',b.getvalue(),{'format':'bad'},name='input.png').status_code==400

def test_image_background_remover_preserves_source_alpha(monkeypatch):
    import numpy as np
    from PIL import Image
    from types import SimpleNamespace

    class Model:
        def get_inputs(self): return [SimpleNamespace(name='image')]
        def run(self,*args): return [np.array([[[[0,0],[1,1]]]],dtype=np.float32)]

    monkeypatch.setattr('backend.background.session',lambda:Model())
    source=Image.new('RGBA',(2,2),(200,30,20,128));stream=io.BytesIO();source.save(stream,format='PNG')
    result=ok(post('image-remove-bg',stream.getvalue(),{'mode':'transparent'},name='input.png'))
    with Image.open(io.BytesIO(result)) as out:
        assert out.format=='PNG' and out.mode=='RGBA' and out.size==(2,2)
        assert out.getchannel('A').getpixel((0,0))==0
        assert out.getchannel('A').getpixel((0,1))==128

def test_image_background_remover_color_mode_and_validation(monkeypatch):
    import numpy as np
    from PIL import Image
    from types import SimpleNamespace

    class Model:
        def get_inputs(self): return [SimpleNamespace(name='image')]
        def run(self,*args): return [np.array([[[[0,0],[1,1]]]],dtype=np.float32)]

    monkeypatch.setattr('backend.background.session',lambda:Model())
    source=Image.new('RGB',(2,2),(200,30,20));stream=io.BytesIO();source.save(stream,format='PNG')
    result=ok(post('image-remove-bg',stream.getvalue(),{'mode':'color','background':'#123456'},name='input.png'))
    with Image.open(io.BytesIO(result)) as out:
        assert out.format=='PNG' and out.mode=='RGB'
        assert out.getpixel((0,0))==(18,52,86)
    assert post('image-remove-bg',stream.getvalue(),{'mode':'invalid'},name='input.png').status_code==400
    # Verify trim=True crops transparent margins tightly
    trimmed=ok(post('image-remove-bg',stream.getvalue(),{'mode':'transparent','trim':True},name='input.png'))
    with Image.open(io.BytesIO(trimmed)) as out_t:
        assert out_t.format=='PNG' and out_t.size==(2,1)

def test_mask_removes_low_confidence_and_isolated_patches():
    import numpy as np
    from backend.background import refine_mask
    y=np.zeros((12,12),np.float32)
    y[2:6,2:6]=1
    y[6,2:6]=0.1
    y[9:11,8:11]=0.4
    alpha=refine_mask(y)
    assert np.all(alpha[2:6,2:6]==1)
    assert not alpha[6:].any()

def test_mask_keeps_thin_parts_and_soft_edges():
    import numpy as np
    from backend.background import refine_mask
    y=np.zeros((40,40),np.float32)
    y[2:8,2:8]=1
    y[8:38,3]=0.3
    for i in range(1,10): y[7+i,7+i]=0.4
    y[3,8:11]=[0.75,0.5,0.25]
    alpha=refine_mask(y)
    assert np.all(alpha[8:38,3]>0.15)
    assert all(alpha[7+i,7+i]>0 for i in range(1,10))
    assert 1>alpha[3,8]>alpha[3,9]>alpha[3,10]>0

def test_image_background_remover_soft_edge_times_source_alpha(monkeypatch):
    import numpy as np
    from PIL import Image
    from types import SimpleNamespace

    y=np.array([[0,0.5,1,1]]*4,dtype=np.float32)

    class Model:
        def get_inputs(self): return [SimpleNamespace(name='image')]
        def run(self,*args): return [y[None,None]]

    monkeypatch.setattr('backend.background.session',lambda:Model())
    source=Image.new('RGBA',(4,4),(200,30,20,128));stream=io.BytesIO();source.save(stream,format='PNG')
    with Image.open(io.BytesIO(ok(post('image-remove-bg',stream.getvalue(),name='input.png')))) as out:
        alpha=out.getchannel('A')
        assert alpha.getpixel((0,0))==0
        assert abs(alpha.getpixel((1,0))-64)<=1
        assert alpha.getpixel((2,0))==128

@pytest.mark.parametrize('name,side,low',[('u2netp.onnx',320,-2.2),('silueta.onnx',320,-2.2),('isnet-general-use.onnx',1024,-0.51),('rmbg-1.4.onnx',1024,-0.51)])
def test_background_holes_stay_cut_and_thin_parts_survive(monkeypatch,name,side,low):
    import numpy as np
    from pathlib import Path
    from PIL import Image
    from types import SimpleNamespace
    y=np.zeros((side,side),np.float32)
    q=side//8
    y[q:4*q,q:6*q]=1
    y[2*q:3*q,2*q:3*q]=0
    y[4*q:7*q,q:q+3]=0.4

    class Model:
        def get_inputs(self): return [SimpleNamespace(name='image')]
        def run(self,_,feed):
            x=feed['image']
            assert x.shape==(1,3,side,side) and abs(x[0,0].min()-low)<0.1
            return [y[None,None]]

    monkeypatch.setattr('backend.background.session',lambda:Model())
    monkeypatch.setattr('backend.background.MODEL',Path(name))
    source=Image.new('RGB',(side,side),(0,0,0));source.putpixel((0,0),(255,255,255))
    stream=io.BytesIO();source.save(stream,format='PNG')
    with Image.open(io.BytesIO(ok(post('image-remove-bg',stream.getvalue(),name='input.png')))) as out:
        alpha=np.asarray(out.getchannel('A'))
    assert not alpha[2*q+2:3*q-2,2*q+2:3*q-2].any()
    assert np.all(alpha[q+2:2*q-2,q+2:6*q-2]==255)
    assert np.all(alpha[4*q+2:7*q-2,q+1]>60)

def test_image_enhance_presets_upscale_and_alpha():
    import numpy as np
    from PIL import Image
    # Dark low-contrast RGBA image
    arr=np.zeros((40,30,4),dtype=np.uint8)
    arr[:,:,:3]=40
    arr[10:30,8:22,:3]=80
    arr[:,:,3]=180
    src=Image.fromarray(arr,mode='RGBA');buf=io.BytesIO();src.save(buf,format='PNG')
    raw=buf.getvalue()

    # Low-light PNG should brighten dark tones and keep alpha
    res=ok(post('image-enhance',raw,{'preset':'lowlight','strength':'medium','denoise':'auto','upscale':'1','format':'png'},name='dark.png'))
    with Image.open(io.BytesIO(res)) as out:
        assert out.format=='PNG' and out.mode=='RGBA' and out.size==(30,40)
        out_arr=np.asarray(out)
        assert out_arr[:,:,:3].mean()>arr[:,:,:3].mean()
        assert int(out_arr[0,0,3])==180

    # 2x upscale to JPG flattens alpha and doubles size
    res2=ok(post('image-enhance',raw,{'preset':'photo','strength':'strong','denoise':'off','upscale':'2','format':'jpg','quality':90},name='dark.png'))
    with Image.open(io.BytesIO(res2)) as out2:
        assert out2.format=='JPEG' and out2.mode=='RGB' and out2.size==(60,80)

    # All presets and webp output succeed
    for preset in ('studio','auto','anime','portrait','document'):
        r=ok(post('image-enhance',raw,{'preset':preset,'format':'webp','quality':88},name='dark.png'))
        with Image.open(io.BytesIO(r)) as out3:
            assert out3.format=='WEBP' and out3.size==(30,40)

    # 1080p / 2K / 4K super-resolution upscales cleanly with bounded aspect ratio
    for mode in ('1080p','2k','4k'):
        res_sr=ok(post('image-enhance',raw,{'preset':'anime','upscale':mode,'format':'png'},name='dark.png'))
        with Image.open(io.BytesIO(res_sr)) as out_sr:
            assert out_sr.format=='PNG' and out_sr.size==(180,240)

    # Validation errors return HTTP 400
    assert post('image-enhance',raw,{'preset':'bad'},name='dark.png').status_code==400
    assert post('image-enhance',raw,{'strength':'ultra'},name='dark.png').status_code==400
    assert post('image-enhance',raw,{'denoise':'max'},name='dark.png').status_code==400
    assert post('image-enhance',raw,{'upscale':'4'},name='dark.png').status_code==400
    assert post('image-enhance',raw,{'format':'bmp'},name='dark.png').status_code==400
    assert post('image-enhance',raw,{'quality':101},name='dark.png').status_code==400

def test_image_enhance_ai_sr_tiled_onnx(monkeypatch,tmp_path):
    import numpy as np
    from PIL import Image
    from types import SimpleNamespace

    fake_model=tmp_path/'realesr-animevideov3.onnx'
    fake_model.write_bytes(b'stub')

    class SRModel:
        def get_inputs(self): return [SimpleNamespace(name='input',type='tensor(float)')]
        def run(self,_,feed):
            x=feed['input']
            return [np.repeat(np.repeat(x,4,axis=2),4,axis=3)]

    monkeypatch.setattr('backend.enhance.SR_ANIME_MODEL',fake_model)
    monkeypatch.setattr('backend.enhance.sr_session',lambda path:SRModel())

    src=Image.new('RGBA',(20,10),(120,180,240,200));buf=io.BytesIO();src.save(buf,format='PNG')
    res=ok(post('image-enhance',buf.getvalue(),{'preset':'anime','upscale':'4k','format':'png'},name='tiny.png'))
    with Image.open(io.BytesIO(res)) as out:
        assert out.format=='PNG' and out.mode=='RGBA' and out.size==(120,60)
        assert out.getchannel('A').getpixel((0,0))==200

    # Verify async job endpoints (/api/enhance/start -> status -> result)
    import time
    start=client.post('/api/enhance/start',files={'files':('tiny.png',buf.getvalue(),'image/png')},data={'options':json.dumps({'preset':'anime','upscale':'4k','format':'png'})})
    assert start.status_code==200
    jid=start.json()['job_id']
    for _ in range(50):
        st=client.get('/api/enhance/status/'+jid).json()
        if st['status']=='done': break
        assert st['status']=='running'
        time.sleep(0.05)
    assert st['status']=='done' and st['progress']==100
    dl=client.get('/api/enhance/result/'+jid)
    assert dl.status_code==200 and 'attachment' in dl.headers['content-disposition']
    with Image.open(io.BytesIO(dl.content)) as out2:
        assert out2.format=='PNG' and out2.size==(120,60)

def test_gemini_ai_studio_routes_with_mock(monkeypatch,pdf):
    import base64
    from types import SimpleNamespace
    from PIL import Image

    # Missing key returns clean HTTP 400
    monkeypatch.delenv('GEMINI_API_KEY',raising=False)
    assert post('summarize',pdf,{'engine':'gemini'}).status_code==400

    called=[]
    img_buf=io.BytesIO();Image.new('RGB',(16,16),(10,20,30)).save(img_buf,format='PNG')
    b64_out=base64.b64encode(img_buf.getvalue()).decode('ascii')

    class FakeInteractions:
        def create(self,**kwargs):
            called.append(kwargs['model'])
            if 'image' in kwargs['model'] or 'banana' in kwargs['model']:
                return SimpleNamespace(output_image=SimpleNamespace(data=b64_out),output_text='')
            return SimpleNamespace(output_text='Gemini mock output',output_image=None)

    monkeypatch.setattr('backend.gemini_ai._client',lambda key:SimpleNamespace(interactions=FakeInteractions()))
    # Summarize uses gemini-3.1-flash-lite
    r_sum=client.post('/api/process/summarize',files={'files':('in.pdf',pdf,'application/pdf')},data={'options':json.dumps({'engine':'gemini','sentences':3})},headers={'X-Gemini-Key':'test-key'})
    assert r_sum.status_code==200 and b'Gemini mock output' in r_sum.content
    # Translate uses gemini-3.1-flash-lite
    r_tr=client.post('/api/process/translate',files={'files':('in.pdf',pdf,'application/pdf')},data={'options':json.dumps({'engine':'gemini','source':'en','target':'th'})},headers={'X-Gemini-Key':'test-key'})
    assert r_tr.status_code==200 and b'Gemini mock output' in r_tr.content
    # AI Edit uses gemini-3.1-flash-lite-image (fast) and gemini-nano-banana-2.1 (high)
    r_ed=client.post('/api/process/image-ai-edit',files={'files':('in.png',img_buf.getvalue(),'image/png')},data={'options':json.dumps({'task':'remove-object','quality':'fast','format':'png'})},headers={'X-Gemini-Key':'test-key'})
    assert r_ed.status_code==200
    r_ed2=client.post('/api/process/image-ai-edit',files={'files':('in.png',img_buf.getvalue(),'image/png')},data={'options':json.dumps({'task':'studio-enhance','quality':'high','format':'jpg'})},headers={'X-Gemini-Key':'test-key'})
    assert r_ed2.status_code==200
    assert called==['gemini-3.1-flash-lite','gemini-3.1-flash-lite','gemini-3.1-flash-lite-image','gemini-nano-banana-2.1']
