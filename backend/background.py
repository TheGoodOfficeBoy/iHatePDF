"""Background removal with the Silueta (U2-Net family) ONNX model on CPU."""
import io, os
from functools import lru_cache
from pathlib import Path
from PIL import Image, ImageOps, ImageColor

MODEL=Path(os.getenv('BG_MODEL') or Path(__file__).resolve().parent.parent/'models'/'silueta.onnx')
MAX_SIDE=4096  # limits memory use on small servers

@lru_cache(maxsize=1)
def session():
    if not MODEL.exists(): raise ValueError('Background removal model is not installed on the server')
    import onnxruntime as ort
    opts=ort.SessionOptions();opts.intra_op_num_threads=1;opts.enable_cpu_mem_arena=False
    return ort.InferenceSession(str(MODEL),opts,providers=['CPUExecutionProvider'])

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
    x=np.asarray(im.convert('RGB').resize((320,320),Image.Resampling.LANCZOS),dtype=np.float32)
    x/=max(float(x.max()),1.0)
    x=(x-np.array([0.485,0.456,0.406],np.float32))/np.array([0.229,0.224,0.225],np.float32)
    model=session()
    y=model.run(None,{model.get_inputs()[0].name:x.transpose(2,0,1)[None]})[0][0,0]
    y=(y-y.min())/max(float(y.max()-y.min()),1e-6)
    mask=Image.fromarray((y*255).astype(np.uint8)).resize(im.size,Image.Resampling.LANCZOS)
    # Keep transparency that the source already had.
    from PIL import ImageChops
    im.putalpha(ImageChops.multiply(im.getchannel('A'),mask))
    if mode=='color':
        flat=Image.new('RGBA',im.size,rgb+(255,));flat.alpha_composite(im);im=flat.convert('RGB')
    dest=io.BytesIO();im.save(dest,format='PNG')
    return dest.getvalue(),'png','image/png'
