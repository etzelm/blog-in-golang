"""patch-heights.py APPDIR... : test copies only. Mesa's software card rounds a filtered 8-bit texel to 8 bits, so the ground's
two-byte heights come out as torn squares that no real card (and not SwiftShader) shows; here they go up as floats."""
import sys,re
R=re.compile(r"(\w+)\.texImage2D\(\1\.TEXTURE_2D,0,\1\.RGBA,(\w+)\.w,\2\.h,0,\1\.RGBA,\1\.UNSIGNED_BYTE,(\w+)\(\2\)\);")
for d in sys.argv[1:]:
    p=d+'/public/js/terrain/gl.js';s=open(p).read()
    if 'RGBA32F' in s: continue
    s,n=R.subn(r"\1.getExtension('OES_texture_float_linear');\1.texImage2D(\1.TEXTURE_2D,0,\1.RGBA32F,\2.w,\2.h,0,\1.RGBA,\1.FLOAT,Float32Array.from(\3(\2),v=>v/255));",s)
    assert n==1,n; open(p,'w').write(s)
