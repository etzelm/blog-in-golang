# the slope maps of the mountains, smoothed where forest covers the ground: crowns hide what is finer than about 40 m there
import numpy as np,subprocess,sys,os; from PIL import Image; from scipy import ndimage as nd
B='/home/claude/blog-in-golang/blog/public/terrain/'; O='/home/claude/work/g/'
def mask(w,h):
  a=np.fromfile(O+'canopy75.raw','u1').reshape(416,363)/255.; m=np.clip((nd.gaussian_filter(a,.7)-.25)/.45,0,1); return np.asarray(Image.fromarray(m.astype('f4')).resize((w,h),1))
for n,s in(('t3',2.6),('t2',1.3)):
  a=np.asarray(Image.open(B+f'detail/terrain-detail-{n}.jpg').convert('RGB')).astype('f4'); h,w=a.shape[:2]; m=mask(w,h)[...,None]; b=np.stack([nd.gaussian_filter(a[...,k],s) for k in range(3)],-1); o=a*(1-m)+b*m
  I=Image.fromarray(np.clip(o.round(),0,255).astype('u1')); print(n,w,h,'forest share',m.mean().round(2)); I.save(O+f'd_{n}.png')
  for q in(88,90,92): I.save(O+f'd_{n}_{q}.jpg',quality=q,subsampling=0,optimize=True); e=np.asarray(Image.open(O+f'd_{n}_{q}.jpg')).astype('f4')-o; print(q,os.path.getsize(O+f'd_{n}_{q}.jpg'),'rms',np.sqrt((e**2).mean()).round(2))
