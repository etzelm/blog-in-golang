import numpy as np,os
from PIL import Image
Image.MAX_IMAGE_PIXELS=None
R='/home/claude/work/raw/photos/'
class Photo:
  # 2 m pixels, south row first, bands R G B N as floats; from the finest set that covers
  def __init__(s): s.c={}
  def tile(s,setn,m,x,y):
    k=(setn,x,y)
    if k not in s.c:
      if len(s.c)>10: s.c.pop(next(iter(s.c)))
      f=R+f'{setn}/{x}_{y}_'
      if not os.path.exists(f+'rgb.jpg'): s.c[k]=None
      else:
        a=np.dstack([np.asarray(Image.open(f+'rgb.jpg').convert('RGB')),np.asarray(Image.open(f+'nir.jpg').convert('L'))])[::-1]
        if m==1: a=(a.astype('u2').reshape(2000,2,2000,2,4).sum((1,3))/4).astype('u1')
        s.c[k]=a
    return s.c[k]
  def get(s,x0,y0,size):
    n=size//2; out=np.zeros((n,n,4),'f4'); have=np.zeros((n,n),bool)
    for setn,m in(('town1m',1),('forest2m',2)):
      S=4000*m
      for X in range(int(x0//S)*S,int(x0+size)+1,S):
        for Y in range(int(y0//S)*S,int(y0+size)+1,S):
          if X>=x0+size or Y>=y0+size: continue
          a=s.tile(setn,m,X,Y)
          if a is None: continue
          i0,j0=(X-x0)//2,(Y-y0)//2; I0,J0=max(i0,0),max(j0,0); I1,J1=min(i0+a.shape[1],n),min(j0+a.shape[0],n)
          p=a[J0-j0:J1-j0,I0-i0:I1-i0]; ok=(p[...,:3].sum(2)>0)&~have[J0:J1,I0:I1]
          out[J0:J1,I0:I1][ok]=p[ok]; have[J0:J1,I0:I1]|=ok
    return out,have
