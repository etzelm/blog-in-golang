# forest.bin from tree arrays: x,n km, h m, area m2, kind
from pyr import *
import struct
def order(w,h):
  o=[]
  def go(x,y,s):
    if x>=w or y>=h: return
    if s==1: o.append((x,y)); return
    for dx,dy in((0,0),(1,0),(0,1),(1,1)): go(x+dx*s//2,y+dy*s//2,s//2)
  go(0,0,64); return o
WIDTH=[.7,1,1.35]
def expect(h): return 1.2+.17*h
def prep(x,n,h,area,kind,every=None):
  k=(h>=3)&(x>=X0)&(x<X0+UW/400)&(n>=N0)&(n<N0+UH/400); x,n,h,area,kind=[a[k] for a in(x,n,h,area,kind)]
  ix=((x-X0)*400).astype('i8');iy=((n-N0)*400).astype('i8'); lev=levels(ix,iy,h); g=grids(ix,iy,lev)
  hh=np.clip(h.round(),3,63).astype('i8'); wide=np.digitize(2*np.sqrt(area/np.pi)/expect(h),WIDTH).astype('i8')
  # the crowns of a cell count every tree in it, also those left out of the file
  if every is not None: ex,en,ea=every; k=(ex>=X0)&(ex<X0+UW/400)&(en>=N0)&(en<N0+UH/400); cx=((ex[k]-X0)*400).astype('i8');cy=((en[k]-N0)*400).astype('i8');ca=ea[k]
  else: cx,cy,ca=ix,iy,area
  cov=[np.clip(np.ceil(np.minimum(cover(cx,cy,ca,k),1)*8).astype('i8')-1,0,7) for k in range(1,6)]
  return ix,iy,lev,g,hh,kind.astype('i8'),wide,cov
@nb.njit
def onewith(p0,l,bx,by,g,cov,ix,iy,h,kind,wide,B=128):
  e=Enc(CN,B*B*40+64); e.p[:]=p0
  block(e,l,bx*B,by*B,B,g,cov,ix,iy,h,kind,wide)
  if l==1: block(e,0,bx*B*2,by*B*2,B*2,g,cov,ix,iy,h,kind,wide)
  return e.end(),e.p.copy()
def pack(x,n,h,area,kind,every=None):
  ix,iy,lev,g,hh,kd,wide,cov=prep(x,n,h,area,kind,every); g=nb.typed.List(g); cov=nb.typed.List(cov)
  BL=[(l,bx,by) for l in(4,3,2,1) for bx,by in order(5<<(4-l),4<<(4-l))]
  full=[(l,bx,by) for l,bx,by in BL if g[l][by*128:by*128+128,bx*128:bx*128+128].any()]
  p0=np.full(CN,2048,'u2')
  for r in range(2):
    # first guesses: how the contexts end up, averaged over the blocks by their size
    s=np.zeros(CN);w=np.zeros(CN)
    for b in full:
      d,p=onewith(p0,*b,g,cov,ix,iy,hh,kd,wide); m=p!=p0; s[m]+=p[m]*1.;w[m]+=1
    p0=np.clip(np.where(w>0,s/np.maximum(w,1),p0)//16*16+8,24,4072).astype('u2')
  D={b:onewith(p0,*b,g,cov,ix,iy,hh,kd,wide)[0] for b in full}
  # a block with nothing to add below its parent is empty
  e=Enc(1024,20000)
  for v in p0: e.tree(0,int(v)>>4,8)
  body=[]
  for b in BL:
    d=D.get(b,b''); assert len(d)<65536; e.tree(256,len(d)>>8,8); e.tree(512,len(d)&255,8); body.append(bytes(d))
  head=bytes(e.end()); out=b'TRE1'+struct.pack('<H',len(head)+6)+head+b''.join(body)
  st={'head':len(head)+6,'bytes':len(out),'kept':int((lev>=0).sum()),'dropped':int((lev<0).sum())}
  for l in(4,3,2,1): st[f'L{l}']=[len([1 for b in full if b[0]==l]),sum(len(D[b]) for b in full if b[0]==l)]
  return out,st,(ix,iy,lev,hh,kd,wide)
