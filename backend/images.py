"""Single-frame image conversion with bounded dimensions; optional HEIF decoder."""
import io
from PIL import Image, ImageOps, ImageColor
Image.MAX_IMAGE_PIXELS=30_000_000
FORMATS={'jpg':('JPEG','image/jpeg'),'png':('PNG','image/png'),'webp':('WEBP','image/webp'),'bmp':('BMP','image/bmp'),'tiff':('TIFF','image/tiff'),'gif':('GIF','image/gif'),'ico':('ICO','image/x-icon')}

def convert_image(data,ext,o):
    if ext in {'.heic','.heif'}:
        try:
            from pillow_heif import register_heif_opener
        except ImportError:
            raise ValueError('HEIC decoder missing; install pillow-heif') from None
        register_heif_opener()
    fmt=o.get('format','jpg');quality=o.get('quality',85);bg=o.get('background','#ffffff')
    if not isinstance(fmt,str) or fmt not in FORMATS: raise ValueError('Unsupported output format')
    if type(quality) not in (int,float) or not 1<=quality<=100 or quality!=int(quality): raise ValueError('Quality must be 1–100')
    if not isinstance(bg,str) or len(bg)!=7 or not bg.startswith('#'): raise ValueError('Invalid background color')
    color=ImageColor.getrgb(bg)
    with Image.open(io.BytesIO(data)) as source:
        if source.format not in {'JPEG','PNG','WEBP','BMP','GIF','AVIF','TIFF','ICO','HEIF'}: raise ValueError('Unsupported image content')
        if source.width*source.height>30_000_000 or max(source.size)>12000: raise ValueError('Image dimensions too large')
        source.seek(0)
        im=ImageOps.exif_transpose(source).convert('RGBA');im.info.clear()
        if fmt in {'jpg','bmp'}:
            flat=Image.new('RGB',im.size,color);flat.paste(im,mask=im.getchannel('A'));im=flat
        if fmt=='ico': im.thumbnail((256,256),Image.Resampling.LANCZOS)
        dest=io.BytesIO();opts={}
        if fmt in {'jpg','webp'}: opts['quality']=int(quality)
        if fmt=='ico': opts['sizes']=[im.size]
        if fmt=='tiff': opts['compression']='tiff_deflate'
        im.save(dest,format=FORMATS[fmt][0],**opts)
        return dest.getvalue(),fmt,FORMATS[fmt][1]
