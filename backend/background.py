"""Background removal with U2NetP, Silueta, or ISNet ONNX models on CPU."""
import io, os
from functools import lru_cache
from pathlib import Path
from PIL import Image, ImageOps, ImageColor

MODEL=Path(os.getenv('BG_MODEL') or Path(__file__).resolve().parent.parent/'models'/'u2netp.onnx')
MAX_SIDE=4096  # limits memory use on small servers

@lru_cache(maxsize=1)
def session():
    if not MODEL.exists(): raise ValueError('Background removal model is not installed on the server')
    import onnxruntime as ort
    opts=ort.SessionOptions();opts.intra_op_num_threads=1;opts.enable_cpu_mem_arena=False
    return ort.InferenceSession(str(MODEL),opts,providers=['CPUExecutionProvider'])

# Confidence levels: LOW and below is background, HIGH and above is solid.
LOW,SEED,HIGH=0.15,0.6,0.85

def refine_mask(y):
    """Drop weak regions not connected to a confident one; keep soft edges."""
    import numpy as np
    weak=y>LOW;keep=y>=SEED
    while True:
        grown=keep.copy()
        grown[1:]|=keep[:-1];grown[:-1]|=keep[1:]
        side=grown.copy()
        side[:,1:]|=grown[:,:-1];side[:,:-1]|=grown[:,1:]
        side&=weak;side|=keep
        if np.array_equal(side,keep): break
        keep=side
    return (np.clip((y-LOW)/(HIGH-LOW),0,1)*keep).astype(np.float32)

def remove_background(data,o):
    import numpy as np
    mode=o.get('mode','transparent');color=o.get('background','#ffffff')
    if mode not in ('transparent','color'): raise ValueError('Invalid background mode')
    if not isinstance(color,str) or len(color)!=7 or not color.startswith('#'): raise ValueError('Invalid background color')
    rgb=ImageColor.getrgb(color)
    with Image.open(io.BytesIO(data)) as source:
        if source.format not in {'JPEG','PNG','WEBP','BMP'}: raise ValueError('Unsupported image content')
        if source.width*source.height>30_000_000 or max(source.size)>12000: raise ValueError('Image dimensions too large')
        im=ImageOps.exif_transpose(source).convert('RGBA')
    im.thumbnail((MAX_SIDE,MAX_SIDE),Image.Resampling.LANCZOS);im.info.clear()
    # ISNet and the U2-Net family (Silueta) need different input size and scaling.
    isnet=MODEL.name.startswith('isnet')
    side=1024 if isnet else 320
    mean,std=((0.5,)*3,(1.0,)*3) if isnet else ((0.485,0.456,0.406),(0.229,0.224,0.225))
    model_image=im.convert('RGB').resize((side,side),Image.Resampling.LANCZOS)
    x=np.asarray(model_image,dtype=np.float32)
    x/=max(float(x.max()),1.0)
    x=(x-np.array(mean,np.float32))/np.array(std,np.float32)
    model=session()
    y=model.run(None,{model.get_inputs()[0].name:x.transpose(2,0,1)[None]})[0][0,0]
    y=(y-y.min())/max(float(y.max()-y.min()),1e-6)
    alpha=refine_mask(y)
    mask=Image.fromarray(alpha).resize(im.size,Image.Resampling.BILINEAR)
    mask=Image.fromarray(np.rint(np.asarray(mask)*255).clip(0,255).astype(np.uint8))
    # Keep transparency that the source already had.
    from PIL import ImageChops
    im.putalpha(ImageChops.multiply(im.getchannel('A'),mask))
    if mode=='color':
        flat=Image.new('RGBA',im.size,rgb+(255,));flat.alpha_composite(im);im=flat.convert('RGB')
    dest=io.BytesIO();im.save(dest,format='PNG')
    return dest.getvalue(),'png','image/png'
