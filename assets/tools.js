export const categories={all:'ทั้งหมด',organize:'จัดการหน้า PDF',optimize:'ปรับปรุง PDF',convert:'แปลงไฟล์',edit:'แก้ไข PDF',security:'ความปลอดภัย',ai:'PDF Intelligence',workflow:'Workflow',imageConvert:'แปลงรูปภาพ',imageOptimize:'บีบอัดและปรับขนาด',imageEdit:'แก้ไขรูปภาพ'};
const f=(id,label,type='text',value='',extra={})=>({id,label,type,value,...extra});
const sel=(id,label,value,choices)=>f(id,label,'select',value,{choices});
const num=(id,label,value,min,max)=>f(id,label,'number',value,{min,max});
const pages=f('pages','ระบุหน้า (เช่น 1,3-5)','text','',{hint:'ใช้หมายเลขหน้าเริ่มต้นที่ 1; เว้นว่าง = ทุกหน้า (เฉพาะเครื่องมือที่อนุญาต)'});
const text=f('text','ข้อความ','text','',{required:true});
const position=sel('position','ตำแหน่ง','bottom-center',[['bottom-center','ล่างกลาง'],['bottom-right','ล่างขวา'],['top-center','บนกลาง'],['center','กลางหน้า'],['top-left','บนซ้าย']]);
const images='.jpg,.jpeg,.png,.webp,.bmp,.gif,.avif';
const t=(id,name,th,category,desc,fields=[],extra={})=>({id,name,th,category,desc,fields,accept:'.pdf',mode:'local',min:1,max:1,...extra});
const server={mode:'server'};
export const tools=[
t('merge','Merge PDF','รวมไฟล์ PDF','organize','รวมเอกสารหลายไฟล์ตามลำดับที่คุณกำหนด',[],{min:2,max:30}),
t('split','Split PDF','แยกไฟล์ PDF','organize','แยกทุกหน้า หรือแบ่งเป็นช่วงหน้า แล้วรับไฟล์ ZIP',[f('ranges','ช่วงที่จะแยก เช่น 1-3;4-6','text','',{hint:'คั่นแต่ละไฟล์ด้วย ; เว้นว่างเพื่อแยกทีละหน้า'})]),
t('compress','Compress PDF','บีบอัด PDF','optimize','ลดขนาดด้วยการแปลงหน้าเป็นภาพ JPEG (ข้อความจะเลือกไม่ได้)',[sel('quality','ระดับการบีบอัด','medium',[['high','คุณภาพสูง'],['medium','สมดุล'],['low','ไฟล์เล็ก']])]),
t('pdf-word','PDF to Word','PDF เป็น Word','convert','ดึงข้อความเป็น DOCX ที่แก้ไขได้ (ไม่รักษาเลย์เอาต์เดิม)',[],server),
t('pdf-ppt','PDF to PowerPoint','PDF เป็น PowerPoint','convert','สร้างสไลด์จากภาพแต่ละหน้า (ไม่ใช่องค์ประกอบแก้ไขได้)',[],server),
t('pdf-excel','PDF to Excel','PDF เป็น Excel','convert','ดึงตารางที่ตรวจพบเป็น XLSX หรือใช้ข้อความแต่ละบรรทัด',[],server),
t('word-pdf','Word to PDF','Word เป็น PDF','convert','แปลง DOC / DOCX ด้วย LibreOffice',[],{...server,accept:'.doc,.docx,.odt'}),
t('ppt-pdf','PowerPoint to PDF','PowerPoint เป็น PDF','convert','แปลงสไลด์ PPT / PPTX เป็น PDF',[],{...server,accept:'.ppt,.pptx,.odp'}),
t('excel-pdf','Excel to PDF','Excel เป็น PDF','convert','แปลงชีต Excel ตามการตั้งค่าหน้าพิมพ์',[],{...server,accept:'.xls,.xlsx,.ods'}),
t('edit','Edit PDF','เพิ่มข้อความบน PDF','edit','เพิ่มข้อความใหม่ ไม่แก้ไขตัวอักษรเดิม',[text,pages,position,num('size','ขนาดตัวอักษร (pt)',24,8,120),f('color','สีข้อความ','color','#222222')]),
t('pdf-jpg','PDF to Image','PDF เป็นรูปภาพ','convert','สร้างรูป JPG, PNG หรือ WebP จากแต่ละหน้าเป็น ZIP',[sel('format','รูปแบบผลลัพธ์','jpg',[['jpg','JPG'],['png','PNG'],['webp','WebP']]),num('quality','คุณภาพ JPG/WebP (%)',92,1,100),sel('scale','ความละเอียด','2',[['1','72 DPI'],['2','144 DPI'],['3','216 DPI']])]),
t('jpg-pdf','Image to PDF','รูปภาพเป็น PDF','convert','รวม JPG, PNG, WebP, BMP, GIF และ AVIF (ภาพนิ่ง) เป็น PDF',[sel('paper','ขนาดกระดาษ','a4',[['a4','A4 แนวตั้ง'],['landscape','A4 แนวนอน'],['fit','ตามขนาดภาพ']]),num('margin','ขอบกระดาษ (pt)',24,0,100)],{accept:images,max:30}),
t('sign','Sign PDF','วางรูปลายเซ็น','security','ประทับภาพลายเซ็นหรือข้อความ ไม่ใช่ digital certificate',[f('text','ชื่อสำหรับลายเซ็น','text',''),f('signature','รูปภาพลายเซ็น (เลือกได้)','file','',{accept:images}),pages,position,num('size','ขนาดลายเซ็น (pt)',36,12,120)]),
t('watermark','Watermark PDF','เพิ่มลายน้ำ','edit','เพิ่มข้อความลายน้ำทุกหน้าหรือเฉพาะหน้าที่เลือก',[f('text','ข้อความลายน้ำ','text','CONFIDENTIAL',{required:true}),pages,num('size','ขนาด (pt)',48,12,120),num('opacity','ความทึบ (%)',25,5,100),f('color','สีลายน้ำ','color','#b93636')]),
t('rotate','Rotate PDF','หมุน PDF','edit','หมุนหน้าเอกสาร 90°, 180° หรือ 270°',[pages,sel('angle','มุมตามเข็มนาฬิกา','90',[['90','90°'],['180','180°'],['270','270°']])]),
t('html-pdf','HTML to PDF','HTML เป็น PDF','convert','แปลงไฟล์ HTML ที่อัปโหลด (ไม่โหลด URL หรือทรัพยากรภายนอก)',[],{...server,accept:'.html,.htm'}),
t('unlock','Unlock PDF','ปลดรหัสผ่าน PDF','security','นำรหัสผ่านออกจากไฟล์ที่คุณมีสิทธิ์เข้าถึง',[f('password','รหัสผ่านปัจจุบัน','password','',{required:true})],server),
t('protect','Protect PDF','ตั้งรหัสผ่าน PDF','security','เข้ารหัสเอกสารด้วย AES-256',[f('password','รหัสผ่านใหม่','password','',{required:true,minlength:6})],server),
t('organize','Organize PDF','จัดเรียงหน้า PDF','organize','กำหนดลำดับใหม่ เช่น 3,1,2 หรือเลือกซ้ำได้',[f('pages','ลำดับหน้าใหม่','text','',{required:true,hint:'ตัวอย่าง 3,1,2,2'})]),
t('pdfa','PDF to PDF/A','PDF สำหรับเก็บถาวร','convert','แปลงเป็น PDF/A-2b ด้วย Ghostscript (ยังต้องตรวจด้วย veraPDF)',[],server),
t('repair','Repair PDF','ซ่อม PDF','optimize','ลองเปิดและบันทึกโครงสร้างใหม่ ไม่รับประกันไฟล์เสียรุนแรง',[],server),
t('numbers','Page Numbers','เพิ่มเลขหน้า','edit','ใส่เลขหน้าที่ตำแหน่งที่กำหนด',[pages,position,num('start','เลขเริ่มต้น',1,0,99999),num('size','ขนาดตัวเลข (pt)',12,8,50)]),
t('scan','Scan to PDF','สแกนภาพเป็น PDF','organize','ใช้ภาพถ่ายเอกสารจากกล้องมือถือหรือไฟล์รูปภาพ',[sel('paper','ขนาดกระดาษ','a4',[['a4','A4'],['fit','ตามภาพ']]),num('margin','ขอบ (pt)',12,0,100)],{accept:images,max:30}),
t('ocr','OCR PDF','อ่านข้อความจากภาพ','optimize','สร้าง PDF ค้นหาข้อความได้ด้วย Tesseract',[sel('lang','ภาษา OCR','tha+eng',[['tha+eng','ไทย + อังกฤษ'],['eng','อังกฤษ'],['chi_sim+eng','จีน + อังกฤษ']])],server),
t('compare','Compare PDF','เปรียบเทียบ PDF','security','รายงานความแตกต่างของข้อความ (ไม่เปรียบเทียบกราฟิก)',[],{min:2,max:2}),
t('redact','Redact PDF','ลบข้อมูลถาวร','security','ลบข้อความหรือพื้นที่ตามพิกัดจริงด้วย PyMuPDF',[f('text','ข้อความที่ต้องการลบ (ตรงตัว)','text',''),f('rect','พื้นที่ x0,y0,x1,y1 (pt จากมุมบนซ้าย)','text','',{hint:'ระบุข้อความ หรือพื้นที่อย่างน้อยหนึ่งอย่าง'}),pages],server),
t('crop','Crop PDF','ตัดขอบ PDF','edit','ปรับ CropBox โดยไม่ลบข้อมูลภายใน (ไม่ใช่ redaction)',[pages,...['left','right','top','bottom'].map((k,i)=>num(k,['ขอบซ้าย (pt)','ขอบขวา (pt)','ขอบบน (pt)','ขอบล่าง (pt)'][i],20,0,1000))]),
t('forms','PDF Forms','สร้างช่องกรอก PDF','edit','เพิ่มช่องข้อความหรือช่องติ๊กที่กรอกได้',[f('name','ชื่อฟิลด์','text','Field1',{required:true}),sel('type','ประเภท','text',[['text','ช่องข้อความ'],['checkbox','ช่องติ๊ก']]),num('page','หน้า',1,1,500),num('x','ตำแหน่ง X จากซ้าย (pt)',60,0,2000),num('y','ตำแหน่ง Y จากบน (pt)',60,0,2000),num('width','ความกว้าง (pt)',150,10,1000),num('height','ความสูง (pt)',25,10,1000)]),
t('summarize','Document Summarizer','สรุปเอกสาร','ai','สรุปแบบเลือกประโยคสำคัญ ไม่ใช้โมเดล AI ภายนอก',[num('sentences','จำนวนประโยค',8,1,30)],server),
t('translate','Translate PDF','แปลข้อความจาก PDF','ai','ส่งข้อความไปยัง LibreTranslate ที่ผู้ดูแลกำหนด; ผลลัพธ์ TXT',[sel('source','ภาษาต้นทาง','auto',[['auto','ตรวจจับอัตโนมัติ'],['en','อังกฤษ'],['th','ไทย'],['zh','จีน']]),sel('target','ภาษาเป้าหมาย','th',[['th','ไทย'],['en','อังกฤษ'],['zh','จีน'],['ja','ญี่ปุ่น']])],server),
t('markdown','PDF to Markdown','PDF เป็น Markdown','ai','ดึงข้อความเป็น Markdown แบบพื้นฐาน แบ่งตามหน้า',[]),
t('remove','Remove Pages','ลบหน้า PDF','organize','ลบหน้าที่ไม่ต้องการออกจากเอกสาร',[{...pages,required:true}]),
t('extract','Extract Pages','ดึงหน้า PDF','organize','เลือกบางหน้าแล้วสร้างไฟล์ PDF ใหม่',[{...pages,required:true}]),
t('workflow','PDF Workflow','ทำงานหลายขั้นตอน','workflow','หมุนหน้า → เพิ่มลายน้ำ → เพิ่มเลขหน้า ในครั้งเดียว',[sel('angle','หมุนหน้า','0',[['0','ไม่หมุน'],['90','90°'],['180','180°'],['270','270°']]),f('text','ลายน้ำ (เว้นว่าง = ไม่เพิ่ม)','text',''),f('numbers','เพิ่มเลขหน้า','checkbox',true),num('size','ขนาดลายน้ำ',42,12,100)])];
const raster='.jpg,.jpeg,.png,.webp,.bmp,.gif,.avif';
const format=sel('format','รูปแบบปลายทาง','png',[['jpg','JPG / JPEG'],['png','PNG (โปร่งใสได้)'],['webp','WebP'],['bmp','BMP']]);
const quality=num('quality','คุณภาพ JPG / WebP (%)',85,1,100);
const bg=f('background','สีพื้นหลังสำหรับ JPG / BMP','color','#ffffff');
const output=[format,quality,bg];
const img=(id,name,th,category,desc,fields,extra={})=>t(id,name,th,category,desc,fields,{accept:raster,max:30,group:'image',...extra});
tools.push(
 img('image-convert','Convert Image','แปลงไฟล์รูปภาพ','imageConvert','แปลง JPG, PNG, WebP, BMP, GIF, AVIF เป็น JPG, PNG, WebP หรือ BMP (ภาพนิ่ง)',output),
 img('image-jpg','Convert to JPG','แปลงเป็น JPG','imageConvert','ปรับคุณภาพและสีพื้นหลังสำหรับภาพโปร่งใส',[quality,bg]),
 img('image-png','Convert to PNG','แปลงเป็น PNG','imageConvert','บันทึก PNG และคงความโปร่งใสถ้ามี',[]),
 img('image-webp','Convert to WebP','แปลงเป็น WebP','imageConvert','ปรับคุณภาพสำหรับภาพบนเว็บ รองรับความโปร่งใส',[quality]),
 img('image-bmp','Convert to BMP','แปลงเป็น BMP','imageConvert','ส่งออก BMP 24-bit สำหรับโปรแกรมที่ต้องการไฟล์แบบดั้งเดิม',[bg]),
 img('image-compress','Compress Image','บีบอัดรูปภาพ','imageOptimize','ลดขนาดด้วยการเข้ารหัส JPG หรือ WebP ใหม่ โดยคงจำนวนพิกเซล',[{...format,value:'webp',choices:format.choices.filter(x=>['jpg','webp'].includes(x[0]))},{...quality,value:65},bg]),
 img('image-resize','Resize Image','ปรับขนาดรูปภาพ','imageOptimize','กำหนดความกว้างและสูงเป็นพิกเซล หรือคงสัดส่วน',[num('width','ความกว้าง px (0 = อัตโนมัติ)',1200,0,12000),num('height','ความสูง px (0 = อัตโนมัติ)',0,0,12000),sel('fit','สัดส่วน','contain',[['contain','คงสัดส่วนภายในขนาดที่ระบุ'],['stretch','ยืดตามขนาดที่ระบุ']]),...output]),
 img('image-crop','Crop Image','ตัดขอบรูปภาพ','imageEdit','ระบุพิกัดจากมุมบนซ้ายและขนาดพื้นที่ที่ต้องการ',[num('x','X จากซ้าย (px)',0,0,11999),num('y','Y จากบน (px)',0,0,11999),num('width','ความกว้าง (px)',100,1,12000),num('height','ความสูง (px)',100,1,12000),...output],{max:1}),
 img('image-rotate','Rotate Image','หมุนรูปภาพ','imageEdit','หมุนตามเข็มนาฬิกา 90°, 180° หรือ 270°',[sel('angle','มุมหมุน','90',[['90','90°'],['180','180°'],['270','270°']]),...output]),
 img('image-flip','Flip Image','กลับด้านรูปภาพ','imageEdit','กลับภาพแนวนอนหรือแนวตั้ง',[sel('direction','ทิศทาง','horizontal',[['horizontal','ซ้าย–ขวา'],['vertical','บน–ล่าง']]),...output]),
 img('image-watermark','Image Watermark','เพิ่มลายน้ำรูปภาพ','imageEdit','เพิ่มข้อความลายน้ำภาษาไทยหรืออังกฤษ',[f('text','ข้อความ','text','CONFIDENTIAL',{required:true}),num('size','ขนาดตัวอักษร (px)',48,8,500),num('opacity','ความทึบ (%)',45,5,100),f('color','สีข้อความ','color','#ffffff'),sel('position','ตำแหน่ง','bottom-right',[['bottom-right','ล่างขวา'],['center','กลางภาพ']]),...output]),
 img('image-grayscale','Grayscale Image','ภาพขาวดำ','imageEdit','แปลงรูปเป็นเฉดสีเทา',output),
 img('image-metadata','Remove Metadata','ลบข้อมูล EXIF','imageEdit','สร้างภาพใหม่จากพิกเซลเพื่อตัดข้อมูล EXIF/GPS เดิม (ไม่ใช่การลบข้อมูลในภาพ)',output),
 img('image-remove-bg','Image Background Remover','ลบพื้นหลังรูปภาพ','imageEdit','ลบพื้นหลังอัตโนมัติด้วย AI บน Backend; ผลลัพธ์เป็น PNG (ด้านยาวไม่เกิน 4096 px)',[sel('mode','พื้นหลังใหม่','transparent',[['transparent','โปร่งใส'],['color','สีที่เลือก']]),f('background','สีพื้นหลัง (เมื่อเลือกสี)','color','#ffffff')],{mode:'server',accept:'.jpg,.jpeg,.png,.webp,.bmp',max:1}),
 img('image-advanced','Advanced Image Converter','แปลง HEIC / TIFF / ICO','imageConvert','แปลง HEIC, TIFF, ICO และไฟล์ภาพทั่วไปผ่าน Backend; ใช้ภาพแรกเท่านั้น',[sel('format','รูปแบบปลายทาง','jpg',[['jpg','JPG'],['png','PNG'],['webp','WebP'],['bmp','BMP'],['tiff','TIFF'],['gif','GIF (ภาพนิ่ง)'],['ico','ICO (สูงสุด 256 px)']]),quality,bg],{mode:'server',accept:raster+',.heic,.heif,.tif,.tiff,.ico',max:1})
);
export const belongs=(t,group)=>group==='image'?(t.group==='image'||['jpg-pdf','pdf-jpg','scan'].includes(t.id)):t.group!=='image';
export function icon(t){const paths={organize:'<rect x="3" y="5" width="12" height="15" rx="2"/><path d="M9 2h10a2 2 0 0 1 2 2v12M7 10h4m-4 4h4"/>',optimize:'<path d="M4 8h7V3M20 16h-7v5M11 8 4 1m9 15 7 7M4 16h5m6-8h5"/>',convert:'<path d="M4 7h15l-4-4M20 17H5l4 4M19 7l-4 4M5 17l4-4"/>',edit:'<path d="M4 4h10M4 4v16h16V10M8 16l1-4L19 2l3 3-10 10-4 1z"/>',security:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',ai:'<path d="m12 2 2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5L12 2z"/>',workflow:'<rect x="2" y="3" width="7" height="7" rx="1"/><rect x="15" y="14" width="7" height="7" rx="1"/><path d="M9 6h7a3 3 0 0 1 3 3v5m-4-3 4 4 4-4"/>'};const special={merge:'<rect x="3" y="3" width="7" height="13" rx="1"/><rect x="14" y="3" width="7" height="13" rx="1"/><path d="M6.5 16v4h11v-4M12 20v2"/>',split:'<rect x="8" y="2" width="8" height="9" rx="1"/><path d="M12 11v4M5 16v-1h14v1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="16" y="16" width="6" height="6" rx="1"/>',rotate:'<path d="M3 12a9 9 0 1 1 3 7M3 5v7h7"/><rect x="9" y="8" width="7" height="9" rx="1"/>',crop:'<path d="M6 2v16h16M2 6h16v16M10 10h4v4"/>',numbers:'<path d="M6 3h12v18H6zM9 9h6m-6 4h6m-3 3v3"/>'};return `<svg viewBox="0 0 24 24" aria-hidden="true">${special[t.id]||paths[t.category]||(t.category==='imageConvert'?paths.convert:t.category==='imageOptimize'?paths.optimize:'<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 6-6 4 4 3-3 5 5"/>')}</svg>`;}
