import {tools,categories,icon,belongs} from './tools.js';
import {runLocal,previewFile} from './local.js';
import {runImage,previewImage} from './images.js';
import {runLocalEnhance} from './enhance-local.js';
import {runLocalRemoveBg} from './bg-local.js';
import {createPostCropper} from './cropper.js';
import {
  GEMINI_KEY_STORAGE,
  OPENROUTER_KEY_STORAGE,
  HF_KEY_STORAGE,
  getSavedKeys,
  resetKeyHealth,
  summarizePdfSmooth,
  translatePdfSmooth,
  ocrPdfSmooth,
  editImageSmooth,
  testProviderKey,
} from './ai-router.js';

const $=id=>document.getElementById(id);
let group='pdf',selected='all',current=null,files=[],busy=false,outputUrl=null,beforeUrl=null,croppedUrl=null,cropCleanup=null,epoch=0;
const MAX=100*1024*1024;
const el=(tag,cls,txt)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(txt!==undefined)n.textContent=txt;return n};
const size=n=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KB':(n/1048576).toFixed(2)+' MB';
const DEFAULT_API='https://ihatepdf-4lhs.onrender.com',API_KEY='ihatepdf-api-v2',PASS_HASH='a666e2da5e32d32ec1d287afd5193dfab97e392f56b9815c0db812d357a8488e';

function apiBase(value){
  const s=(value??localStorage.getItem(API_KEY)??'').trim()||DEFAULT_API;
  const url=new URL(s);
  if(url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))throw Error('ใช้ HTTPS หรือ HTTP บน localhost เท่านั้น');
  if(url.username||url.password||url.search||url.hash||url.pathname!=='/')throw Error('ระบุเฉพาะ origin เช่น https://pdf.example.com');
  return url.origin;
}

function updateModeBadge(){
  const btn=$('settings');
  if(!btn)return;
  const keys=getSavedKeys();
  const readyCount=[keys.gemini,keys.openrouter,keys.hf].filter(Boolean).length;
  btn.innerHTML=readyCount
    ? `<span class="status-dot online"></span> 24/7 Free-Tier AI (${readyCount})`
    : '<span class="status-dot fallback"></span> 24/7 Local Mode';
  if(current)updateToolNote();
}

function updateToolNote(){
  if(!current)return;
  const keys=getSavedKeys();
  const hasAI=!!(keys.gemini||keys.openrouter);
  if(current.id==='image-enhance'){
    $('modeNote').textContent='⚡ โหมด 24/7 ในเบราว์เซอร์ — รัน Real-ESRGAN WebGPU/WASM ฟรี (ไม่ต้องใช้ Docker Desktop, ไม่อัปโหลดภาพ)';
  }else if(current.id==='image-remove-bg'){
    $('modeNote').textContent='⚡ โหมด 24/7 ในเบราว์เซอร์ — รันโมเดล RMBG-1.4 (เก็บเส้นผม + ลบขอบสี) ฟรี ไม่ต้องใช้ Docker Desktop (ดาวน์โหลดโมเดลครั้งแรกครั้งเดียว)';
  }else if(['summarize','translate','ocr'].includes(current.id)){
    $('modeNote').textContent=hasAI
      ? '✨ พร้อมรัน Free-Tier AI (Gemini 3.1/3.5 Flash-Lite'+(keys.openrouter?' + OpenRouter สำรอง':'')+') แบบเว้นจังหวะ Token อัตโนมัติกัน Error — ไม่ใช้ Docker Desktop'
      : 'ℹ️ ยังไม่ได้ใส่ Gemini/OpenRouter Key — OCR จะใช้ Tesseract.js และสรุปเอกสารจะใช้ Extractive ฟรีในเบราว์เซอร์แทน (คลิกปุ่มสถานะมุมขวาบนเพื่อเพิ่มคีย์ฟรี)';
  }else if(current.id==='image-ai-edit'){
    $('modeNote').textContent='✨ เปลี่ยนพื้นหลังสตูดิโอ / แต่งแสงสี / ซ่อมภาพ ทำงานฟรี 24/7 ในเบราว์เซอร์ (หากใช้ Gemini Key แบบ Free-Tier โควต้าสร้างภาพ = 0 ระบบจะสลับใช้ AI ในเบราว์เซอร์ให้อัตโนมัติ)';
  }else if(current.mode==='server'){
    $('modeNote').textContent='☁️ ใช้ Cloud Backend สำหรับงานแปลงไฟล์ Office / PDF โครงสร้างลึก (ไม่ต้องเปิด Docker Desktop)';
  }else if(current.group==='image'){
    $('modeNote').textContent='รูปภาพประมวลผลบนเครื่อง ไม่ใช้ CDN · GIF/AVIF แบบเคลื่อนไหวใช้ภาพแรก · EXIF เดิมไม่คงอยู่';
  }else{
    $('modeNote').textContent='ไฟล์จะอยู่ในเบราว์เซอร์ของคุณ (โหลดไลบรารีจาก CDN เมื่อใช้งานครั้งแรก)';
  }
  if(current.id==='compress')$('modeNote').textContent+=' · การบีบอัดแบบภาพจะทำให้ข้อความ ลิงก์ ฟอร์ม และลายเซ็นดิจิทัลเดิมไม่คงอยู่';
  if(current.mode==='local'&&['rotate','crop','numbers','edit','sign','watermark','workflow'].includes(current.id))$('modeNote').textContent+=' · เอกสารที่หมุนหรือมี CropBox อาจวางข้อความไม่ตรงกับมุมมอง; ตรวจผลลัพธ์ก่อนใช้';
}

function renderCards(){
  const q=$('search').value.trim().toLowerCase();
  const matches=tools.filter(t=>belongs(t,group)&&(selected==='all'||t.category===selected)&&[t.name,t.th,t.desc,categories[t.category]].join(' ').toLowerCase().includes(q));
  $('count').textContent=`${matches.length} เครื่องมือ`;
  const host=$('cards');
  host.replaceChildren();
  for(const t of matches){
    const a=el('a','tool-card cat-'+t.category);
    a.href='#'+t.id;
    const top=el('div','card-top'),ic=el('div','tool-icon');
    ic.innerHTML=icon(t);
    const badge=t.mode==='server'?'CLOUD/AI':'LOCAL/24H';
    top.append(ic,el('span','mode'+(t.mode==='server'?' server':''),badge));
    a.append(top,el('h3','',t.name),el('div','th',t.th),el('p','',t.desc),el('span','card-arrow','↗'));
    host.append(a);
  }
  if(!matches.length)host.append(el('p','empty','ไม่พบเครื่องมือที่ค้นหา'));
}

function setGroup(next){
  group=next;selected='all';
  $('groupTitle').textContent=group==='pdf'?'เครื่องมือ PDF':'เครื่องมือรูปภาพ';
  $('search').value='';
  $('pdfHub').classList.toggle('selected',group==='pdf');
  $('imageHub').classList.toggle('selected',group==='image');
  $('pdfHub').setAttribute('aria-current',group==='pdf'?'true':'false');
  $('imageHub').setAttribute('aria-current',group==='image'?'true':'false');
  $('filters').replaceChildren();
  const allowed=new Set(tools.filter(t=>belongs(t,group)).map(t=>t.category));
  for(const [key,label] of Object.entries(categories)){
    if(key!=='all'&&!allowed.has(key))continue;
    const b=el('button','filter'+(key==='all'?' active':''),group==='image'&&key==='convert'?'เชื่อมกับ PDF':group==='image'&&key==='organize'?'สแกนเป็น PDF':label);
    b.type='button';
    b.setAttribute('aria-pressed',String(key==='all'));
    b.onclick=()=>{
      selected=key;
      for(const n of $('filters').children){n.classList.toggle('active',n===b);n.setAttribute('aria-pressed',String(n===b))}
      renderCards();
    };
    $('filters').append(b);
  }
  renderCards();
}

$('pdfTotal').textContent=tools.filter(t=>belongs(t,'pdf')).length+' เครื่องมือ';
$('imageTotal').textContent=tools.filter(t=>belongs(t,'image')).length+' เครื่องมือ';
$('search').addEventListener('input',renderCards);
setGroup('pdf');

function clearResult(){
  if(cropCleanup){cropCleanup();cropCleanup=null}
  if(outputUrl)URL.revokeObjectURL(outputUrl);
  if(beforeUrl)URL.revokeObjectURL(beforeUrl);
  if(croppedUrl)URL.revokeObjectURL(croppedUrl);
  outputUrl=null;beforeUrl=null;croppedUrl=null;
  $('result').replaceChildren();
  $('progress').hidden=true;
}

function error(msg){$('result').replaceChildren(el('div','result-box error',msg));$('progress').hidden=true}

function field(f){
  const l=el('label','',f.label),n=el(f.type==='select'?'select':f.type==='textarea'?'textarea':'input');
  n.id='field-'+f.id;n.name=f.id;
  if(n.tagName==='INPUT')n.type=f.type;
  if(f.type==='select'){for(const [value,title] of f.choices){const opt=el('option','',title);opt.value=value;n.append(opt)}}
  if(f.type==='checkbox')n.checked=!!f.value;
  else if(f.type!=='file')n.value=f.value??'';
  for(const key of ['min','max','minlength','accept'])if(f[key]!==undefined)n.setAttribute(key,f[key]);
  if(f.required||f.type==='number')n.required=true;
  l.append(n);
  if(f.hint)l.append(el('small','',f.hint));
  return l;
}

function route(){
  const id=decodeURIComponent(location.hash.slice(1));
  if(['tools','pdf-tools','image-tools'].includes(id)){
    epoch++;current=null;busy=false;files=[];clearResult();
    $('workspace').hidden=true;$('home').hidden=false;
    setGroup(id==='image-tools'?'image':id==='pdf-tools'?'pdf':group);
    requestAnimationFrame(()=>$('tools').scrollIntoView());
    return;
  }
  const t=tools.find(x=>x.id===id);
  epoch++;current=t||null;files=[];busy=false;$('run').disabled=false;
  clearResult();$('preview').hidden=true;$('preview').replaceChildren();
  $('home').hidden=!!t;$('workspace').hidden=!t;
  if(!t){setGroup(group);window.scrollTo(0,0);return}
  if(t.group==='image')group='image';
  $('toolIcon').className='tool-icon';
  document.querySelector('.backlink').href=group==='image'?'#image-tools':'#pdf-tools';
  $('toolIcon').innerHTML=icon(t);
  $('toolTitle').textContent=t.name+' · '+t.th;
  $('toolDescription').textContent=t.desc;
  $('toolMode').textContent=t.mode==='local'
    ? 'LOCAL / FREE-TIER 24H · ไม่ต้องเปิด Docker Desktop'
    : 'CLOUD / FREE-TIER AI · ไม่ต้องเปิด Docker Desktop';
  $('fileHint').textContent=`${t.accept} · ${t.min===t.max?t.min:t.min+'–'+t.max} ไฟล์ · รวมไม่เกิน 100 MB`;
  $('files').accept=t.accept;$('files').multiple=t.max>1;$('files').value='';
  $('fields').replaceChildren(...t.fields.map(field));
  if(t.mode==='server'){
    const l=el('label'),c=el('input');c.type='checkbox';c.id='serverConsent';c.checked=t.id==='image-ai-edit';
    l.append(c,document.createTextNode(t.id==='image-ai-edit'?'ยินยอมส่งภาพไปยัง API AI เมื่อใช้โหมดคลาวด์ (งานเปลี่ยนพื้นหลัง/สตูดิโอรันในเบราว์เซอร์อัตโนมัติ)':'ยินยอมส่งไฟล์ไปยัง Cloud Backend ที่กำหนด'));
    $('fields').append(l);
  }
  updateToolNote();
  renderFiles();
  window.scrollTo(0,0);
}

function renderFiles(){
  const host=$('fileList');host.replaceChildren();
  $('previewBtn').hidden=!files.length||!(/\.(pdf|jpg|jpeg|png|webp|bmp|gif|avif)$/i.test(files[0].name));
  files.forEach((f,i)=>{
    const row=el('div','file-row'),info=el('div','file-info');
    info.append(el('strong','',`${i+1}. ${f.name}`),el('small','',size(f.size)));
    row.append(info);
    const button=(txt,label,fn,disabled=false)=>{const b=el('button','',txt);b.type='button';b.setAttribute('aria-label',label);b.disabled=disabled||busy;b.onclick=fn;row.append(b)};
    if(files.length>1){button('↑','เลื่อนขึ้น',()=>move(i,-1),i===0);button('↓','เลื่อนลง',()=>move(i,1),i===files.length-1)}
    button('✕','ลบไฟล์',()=>{files.splice(i,1);changed()});
    host.append(row);
  });
}

function changed(){clearResult();$('preview').hidden=true;$('preview').replaceChildren();renderFiles()}
function move(i,d){if(busy)return;[files[i],files[i+d]]=[files[i+d],files[i]];changed()}
function add(list){
  if(!current||busy)return;
  const allowed=current.accept.split(',');const fresh=[...list];if(!fresh.length)return;
  const bad=fresh.find(f=>!allowed.some(s=>f.name.toLowerCase().endsWith(s))||f.size===0);
  if(bad){error('ประเภทไฟล์ไม่รองรับหรือไฟล์ว่าง: '+bad.name);return}
  const next=current.max===1?fresh.slice(0,1):[...files,...fresh];
  if(next.length>current.max){error(`เลือกได้ไม่เกิน ${current.max} ไฟล์`);return}
  if(next.reduce((a,f)=>a+f.size,0)>MAX){error('ขนาดไฟล์รวมเกิน 100 MB');return}
  files=next;changed();
}

$('files').onchange=e=>{add(e.target.files);e.target.value=''};
$('drop').onclick=e=>{if(e.target!==$('files')&&!busy)$('files').click()};
$('drop').onkeydown=e=>{if(e.target===$('drop')&&['Enter',' '].includes(e.key)){e.preventDefault();if(!busy)$('files').click()}};
for(const name of ['dragenter','dragover'])$('drop').addEventListener(name,e=>{e.preventDefault();$('drop').classList.add('over')});
for(const name of ['dragleave','drop'])$('drop').addEventListener(name,e=>{e.preventDefault();$('drop').classList.remove('over')});
$('drop').addEventListener('drop',e=>add(e.dataTransfer.files));

$('previewBtn').onclick=async()=>{
  const ticket=epoch;
  try{
    $('previewBtn').disabled=true;$('preview').hidden=false;$('preview').textContent='กำลังโหลดตัวอย่าง…';
    const host=document.createElement('div');
    await (/\.pdf$/i.test(files[0].name)?previewFile(files[0],host):previewImage(files[0],host));
    if(ticket===epoch)$('preview').replaceChildren(host);
  }catch(e){if(ticket===epoch)$('preview').textContent=e.message}
  finally{$('previewBtn').disabled=false}
};

function options(t){
  const o={};
  for(const f of t.fields){
    const n=$('field-'+f.id);if(!n.reportValidity())throw Error('กรุณาตรวจสอบตัวเลือก');
    o[f.id]=f.type==='checkbox'?n.checked:f.type==='number'?Number(n.value):f.type==='file'?n.files[0]:n.value;
    if(f.type==='file'&&o[f.id]&&o[f.id].size>10*1024*1024)throw Error('รูปลายเซ็นต้องไม่เกิน 10 MB');
  }
  return o;
}

async function imageDims(blob){try{const bm=await createImageBitmap(blob);const d={w:bm.width,h:bm.height};bm.close();return d}catch{return null}}

function makeCompare(beforeSrc,afterSrc,checker=false){
  const wrap=el('div','compare-wrap'),bar=el('div','compare-bar'),hint=el('span','compare-hint','ลากแถบเพื่อเทียบ ก่อน / หลัง'),zoomBtn=el('button','outline zoom-btn','🔍 ซูมดูขอบเส้น 2.5×');
  zoomBtn.type='button';bar.append(hint,zoomBtn);
  const stage=el('div','compare-stage'+(checker?' checker':''));stage.style.setProperty('--pos','50%');
  const imgAfter=el('img','cmp-img cmp-after');imgAfter.src=afterSrc;imgAfter.alt='ภาพหลังปรับ';
  const clip=el('div','cmp-clip'),imgBefore=el('img','cmp-img cmp-before');imgBefore.src=beforeSrc;imgBefore.alt='ภาพก่อนปรับ';clip.append(imgBefore);
  const div=el('div','cmp-divider');div.innerHTML='<span>◀ ▶</span>';
  const tagB=el('span','cmp-tag before','ก่อนปรับ'),tagA=el('span','cmp-tag after','หลังปรับ');
  const range=el('input','cmp-range');range.type='range';range.min='0';range.max='100';range.value='50';range.setAttribute('aria-label','เลื่อนเปรียบเทียบก่อนและหลัง');
  range.oninput=()=>stage.style.setProperty('--pos',range.value+'%');
  let zoomed=false;
  zoomBtn.onclick=()=>{zoomed=!zoomed;stage.classList.toggle('zoomed',zoomed);zoomBtn.textContent=zoomed?'↩ กลับมุมมองปกติ':'🔍 ซูมดูขอบเส้น 2.5×'};
  stage.append(imgAfter,clip,div,tagB,tagA,range);
  wrap.append(bar,stage);
  return wrap;
}

async function runServer(t,chosen,o,progress,ticket,overrideBase){
  const base=overrideBase||apiBase();
  const form=new FormData();
  for(const f of chosen)form.append('files',f);
  form.append('options',JSON.stringify(o));
  const keys=getSavedKeys();
  const headers=keys.gemini?{'X-Gemini-Key':keys.gemini}:{};
  const signal=AbortSignal.timeout(240000);
  let res;
  try{
    progress(20,'☁️ กำลังส่งไฟล์ไปยัง Cloud Backend…');
    res=await fetch(base+'/api/process/'+t.id,{method:'POST',body:form,headers,signal});
  }catch{
    throw Error('ติดต่อ Cloud Backend ไม่ได้ในขณะนี้ (Render อาจกำลังหลับหรือยังไม่ถูก Deploy) กรุณาลองใหม่หรือตรวจ URL ในเมนูตั้งค่า');
  }
  if(res.status===502||res.status===503){
    const routing=res.headers.get('x-render-routing')||'';
    throw Error(routing==='no-deploy'
      ? 'Cloud Backend บน Render ยังไม่ได้ Deploy (HTTP 502 no-deploy) — งาน PDF/รูปภาพ/AI/OCR ยังใช้งานบนเบราว์เซอร์ได้ปกติ 100%'
      : `Cloud Backend ตอบกลับ ${res.status} (กำลังตื่นหรือใช้งานหนาแน่น) กรุณารอสักครู่แล้วลองใหม่`);
  }
  if(!res.ok){
    const err=await res.json().catch(()=>({}));
    throw Error(typeof err.detail==='string'?err.detail:`Cloud Backend ตอบกลับ ${res.status}`);
  }
  const blob=await res.blob();
  const disposition=res.headers.get('content-disposition')||'';
  const match=disposition.match(/filename="?([A-Za-z0-9_.-]+)"?/i);
  if(!match)throw Error('Backend ไม่ได้ส่งไฟล์ผลลัพธ์ที่ถูกต้อง');
  return {blob,name:match[1]};
}

async function executeTool(t,chosen,o,progress,ticket){
  if(t.id==='image-remove-bg')return runLocalRemoveBg(chosen[0],o,progress);
  if(t.id==='image-enhance'){
    if(o.engine==='gemini')return editImageSmooth(chosen[0],o,progress,{runLocalRemoveBg,runLocalEnhance});
    return runLocalEnhance(chosen[0],o,progress);
  }
  if(t.id==='image-ai-edit')return editImageSmooth(chosen[0],o,progress,{runLocalRemoveBg,runLocalEnhance});
  if(t.id==='summarize')return summarizePdfSmooth(chosen[0],o,progress);
  if(t.id==='translate')return translatePdfSmooth(chosen[0],o,progress);
  if(t.id==='ocr')return ocrPdfSmooth(chosen[0],o,progress);
  if(t.mode==='local')return t.group==='image'?runImage(t.id,chosen,o,progress):runLocal(t.id,chosen,o,progress);
  return runServer(t,chosen,o,progress,ticket,apiBase());
}

$('run').onclick=async()=>{
  if(busy||!current)return;
  clearResult();
  const t=current,ticket=epoch;
  try{
    if(files.length<t.min||files.length>t.max)throw Error(`กรุณาเลือก ${t.min===t.max?t.min:t.min+'–'+t.max} ไฟล์`);
    const o=options(t);
    if(t.mode==='server'&&!$('serverConsent').checked)throw Error('กรุณายินยอมก่อนประมวลผล');
    if(t.id==='sign'&&!o.text?.trim()&&!o.signature)throw Error('กรุณาใส่ชื่อหรือเลือกรูปลายเซ็น');
    busy=true;$('run').disabled=true;renderFiles();
    const progress=(p,msg)=>{if(ticket!==epoch)return;$('progress').hidden=false;$('bar').style.width=p+'%';$('progressText').textContent=msg};
    progress(8,'กำลังเตรียมระบบประมวลผล 24/7…');
    const start=performance.now(),chosen=[...files];
    const result=await executeTool(t,chosen,o,progress,ticket);
    if(ticket!==epoch||!result)return;
    progress(100,'เสร็จเรียบร้อย');
    outputUrl=URL.createObjectURL(result.blob);
    const box=el('div','result-box');
    const summaryP=el('p','',`${result.name} · ${size(result.blob.size)} · ${((performance.now()-start)/1000).toFixed(1)} วินาที`);
    box.append(el('strong','','✓ ประมวลผลสำเร็จ'),summaryP);
    if(result.note)box.append(el('p','',result.note));
    if(t.id==='compress'){
      const ratio=(1-result.blob.size/chosen[0].size)*100;
      box.append(el('p','',ratio>=0?`ลดขนาด ${ratio.toFixed(1)}%`:`ไฟล์ใหญ่ขึ้น ${(-ratio).toFixed(1)}%`));
    }
    const previewSlot=el('div','result-visual');let dimPill=null;
    if(result.blob.type.startsWith('image/')){
      const canCompare=chosen.length===1&&/\.(jpg|jpeg|png|webp|bmp|gif|avif)$/i.test(chosen[0].name)&&!(t.id==='image-remove-bg'&&o.trim);
      const [d0,d1]=await Promise.all([imageDims(chosen[0]),imageDims(result.blob)]);
      if(d0&&d1){
        const mult=d1.w/Math.max(1,d0.w);
        dimPill=el('div','dim-pill',`📐 ${d0.w} × ${d0.h} px → ${d1.w} × ${d1.h} px`+(mult>1.05?` (${mult.toFixed(1)}× คมชัดขึ้น)`:''));
        box.append(dimPill);
      }
      if(canCompare){
        beforeUrl=URL.createObjectURL(chosen[0]);
        previewSlot.append(makeCompare(beforeUrl,outputUrl,t.id==='image-remove-bg'&&o.mode==='transparent'));
      }else{
        const img=el('img','result-preview'+(t.id==='image-remove-bg'&&o.mode==='transparent'?' checker':''));
        img.src=outputUrl;img.alt='ตัวอย่างผลลัพธ์';previewSlot.append(img);
      }
      box.append(previewSlot);
    }
    const a=el('a','primary','ดาวน์โหลดผลลัพธ์ ↓');a.href=outputUrl;a.download=result.name;
    if(t.id==='image-remove-bg'&&result.blob.type.startsWith('image/')){
      const cropToggle=el('button','outline crop-toggle-btn','✂️ ครอปภาพหลังลบพื้นหลัง');
      cropToggle.type='button';const cropHost=el('div','cropper-host');cropHost.hidden=true;let cropReady=false;
      const origVisualNodes=()=>[...previewSlot.childNodes];let savedCompare=null;
      cropToggle.onclick=async()=>{
        cropHost.hidden=!cropHost.hidden;
        cropToggle.textContent=cropHost.hidden?'✂️ ครอปภาพหลังลบพื้นหลัง':'✕ ซ่อนเครื่องมือครอป';
        if(!cropHost.hidden&&!cropReady){
          cropReady=true;savedCompare=origVisualNodes();
          const cp=await createPostCropper(result.blob,result.name,{
            checker:o.mode==='transparent',
            onApply:(blob,name,rect)=>{
              if(croppedUrl)URL.revokeObjectURL(croppedUrl);
              croppedUrl=URL.createObjectURL(blob);a.href=croppedUrl;a.download=name;a.textContent='ดาวน์โหลดภาพที่ครอป ↓';
              summaryP.textContent=`${name} · ${size(blob.size)} · ครอปแล้ว ${rect.w} × ${rect.h} px`;
              if(dimPill)dimPill.textContent=`✂️ ครอปแล้ว: ${rect.w} × ${rect.h} px`;
              const cImg=el('img','result-preview'+(o.mode==='transparent'?' checker':''));cImg.src=croppedUrl;cImg.alt='ภาพที่ครอปแล้ว';
              previewSlot.replaceChildren(cImg);cropHost.hidden=true;cropToggle.textContent='✂️ แก้ไขการครอปอีกครั้ง';
            },
            onReset:()=>{
              if(croppedUrl){URL.revokeObjectURL(croppedUrl);croppedUrl=null}
              a.href=outputUrl;a.download=result.name;a.textContent='ดาวน์โหลดผลลัพธ์ ↓';
              summaryP.textContent=`${result.name} · ${size(result.blob.size)} · คืนค่าเต็มภาพ`;
              if(savedCompare?.length)previewSlot.replaceChildren(...savedCompare);
            },
          });
          cropCleanup=cp.cleanup;cropHost.replaceChildren(cp.element);
        }
      };
      box.append(cropToggle,cropHost);
    }
    box.append(a);$('result').replaceChildren(box);
  }catch(e){
    if(ticket===epoch)error(e.message||'ประมวลผลไม่สำเร็จ');
  }finally{
    if(ticket===epoch){busy=false;$('run').disabled=false;renderFiles()}
  }
};

function updateStatusSummary(){
  const sum=$('statusSummary');if(!sum)return;
  const k=getSavedKeys();
  const parts=[
    '🟢 โหมด 24/7 บนเบราว์เซอร์ (ยกเลิก Docker Desktop แล้ว)',
    k.gemini?'✨ Gemini Free-Tier: พร้อม':null,
    k.openrouter?'🔄 OpenRouter :free: พร้อม':null,
    k.hf?'🤗 HF Token: พร้อม':null,
  ].filter(Boolean);
  sum.textContent=parts.join(' · ');
}

function updateGeminiStatus(){
  const elStatus=$('geminiStatus');if(!elStatus)return;
  const k=getSavedKeys();
  if(k.gemini||k.openrouter||k.hf){
    elStatus.textContent=`✨ คีย์ Free-Tier ที่บันทึกไว้ในเบราว์เซอร์: ${[k.gemini?'Gemini':null,k.openrouter?'OpenRouter':null,k.hf?'Hugging Face':null].filter(Boolean).join(', ')}`;
  }else{
    elStatus.textContent='ℹ️ ยังไม่มีคีย์ AI — OCR ใช้ Tesseract.js, สรุปใช้ Extractive, ลบพื้นหลัง/ขยายภาพ 4K ทำงานฟรีในเบราว์เซอร์ได้ทันที';
  }
}

$('settings').onclick=()=>{
  updateStatusSummary();updateGeminiStatus();
  for(const [id,key] of [['geminiKey',GEMINI_KEY_STORAGE],['openrouterKey',OPENROUTER_KEY_STORAGE],['hfKey',HF_KEY_STORAGE]]){
    $(id).type='password';
    $(id).value=localStorage.getItem(key)||'';
  }
  $('apiUrl').value=localStorage.getItem(API_KEY)||DEFAULT_API;
  lockConfig(true);$('configStatus').textContent='';$('config').showModal();$('apiPass').focus();
};

function bindKeyControls(inputId,storageKey,toggleId,testId,saveId,provider,label){
  $(toggleId).onclick=()=>{$(inputId).type=$(inputId).type==='password'?'text':'password'};
  $(saveId).onclick=()=>{
    const v=$(inputId).value.trim();
    if(v)localStorage.setItem(storageKey,v);else localStorage.removeItem(storageKey);
    resetKeyHealth();updateGeminiStatus();updateStatusSummary();updateModeBadge();
    $('configStatus').textContent=v?`✨ บันทึก ${label} ลงเบราว์เซอร์แล้ว`:`ล้าง ${label} แล้ว`;
  };
  $(testId).onclick=async()=>{
    try{
      $('configStatus').textContent=`กำลังทดสอบ ${label}…`;
      const msg=await testProviderKey(provider,$(inputId).value);
      $('configStatus').textContent=msg;
    }catch(e){
      $('configStatus').textContent=`${label}: ${e.message}`;
    }
  };
}

bindKeyControls('geminiKey',GEMINI_KEY_STORAGE,'toggleGemini','testGemini','saveGemini','gemini','Gemini Key');
bindKeyControls('openrouterKey',OPENROUTER_KEY_STORAGE,'toggleOpenRouter','testOpenRouter','saveOpenRouter','openrouter','OpenRouter Key');
bindKeyControls('hfKey',HF_KEY_STORAGE,'toggleHf','testHf','saveHf','hf','Hugging Face Token');

$('saveApi').onclick=()=>{
  try{
    apiBase($('apiUrl').value);
    const v=$('apiUrl').value.trim();
    if(v&&apiBase(v)!==DEFAULT_API)localStorage.setItem(API_KEY,v);else localStorage.removeItem(API_KEY);
    $('config').close();
  }catch(e){$('configStatus').textContent=e.message}
};

$('checkApi').onclick=async()=>{
  try{
    $('configStatus').textContent='กำลังตรวจสอบ Cloud Backend…';
    const r=await fetch(apiBase($('apiUrl').value)+'/api/health',{signal:AbortSignal.timeout(30000)});
    if(r.status===502||r.status===503)throw Error(`HTTP ${r.status} (${r.headers.get('x-render-routing')||'เซิร์ฟเวอร์ยังไม่พร้อม'})`);
    if(!r.ok)throw Error('ไม่พบ Backend');
    const j=await r.json();
    if(j.service!=='iHatePDF')throw Error('URL ไม่ใช่ iHatePDF Backend');
    $('configStatus').textContent='เชื่อมต่อ Cloud Backend สำเร็จ · '+j.version;
  }catch(e){$('configStatus').textContent='เชื่อมต่อไม่สำเร็จ: '+e.message}
};

function lockConfig(locked){
  $('settingsPanel').hidden=locked;$('unlockBox').hidden=!locked;
  $('configTitle').textContent=locked?'สถานะระบบ 24/7':'ตั้งค่า Free-Tier AI API Keys';
  for(const id of ['apiUrl','geminiKey','openrouterKey','hfKey'])$(id).readOnly=locked;
  for(const id of ['saveApi','saveGemini','saveOpenRouter','saveHf','testGemini','testOpenRouter','testHf'])$(id).disabled=locked;
  $('apiPass').value='';
  if(locked){for(const id of ['geminiKey','openrouterKey','hfKey'])$(id).type='password'}
}

async function unlock(){
  try{
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode($('apiPass').value));
    const hex=[...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,'0')).join('');
    if(hex!==PASS_HASH){$('configStatus').textContent='รหัสผ่านไม่ถูกต้อง';return}
    lockConfig(false);$('configStatus').textContent='';$('geminiKey').focus();
  }catch{$('configStatus').textContent='ปลดล็อกได้เฉพาะเมื่อเปิดผ่าน HTTPS หรือ localhost'}
}

$('unlockApi').onclick=unlock;
$('apiPass').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();unlock()}};
$('apiUrl').onkeydown=e=>{if(e.key==='Enter')e.preventDefault()};

window.addEventListener('hashchange',route);
route();
updateModeBadge();
