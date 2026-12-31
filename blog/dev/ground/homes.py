# homes.bin: the measured boxes, coded by place
import sys;sys.path.insert(0,'/home/claude/work/src')
import numpy as np,numba as nb,struct
from rc import Enc; from geo import *; from pack import order
from pyr import X0,N0
B=2048; NB=(20,16)   # blocks of 2.56 km, places to 1.25 m
C_CNT=0;C_DIR=C_CNT+16*16;C_LEN=C_DIR+3*64;C_DEP=C_LEN+3*64;C_WALL=C_DEP+8*16;C_RISE=C_WALL+3*4*32;C_COL=C_RISE+3*4*8;HN=C_COL+3*8*8
@nb.njit
def split(e,x,y,ix,x0,y0,s,ax,out,no,low):
  n=len(ix)
  if n==0: return no
  if s==1<<low and ax==0:
    # as fine as this class is kept
    for i in ix: out[no]=i; no+=1
    return no
  m=np.array([ (x[i]-x0)>=s//2 for i in ix]) if ax==0 else np.array([(y[i]-y0)>=s//2 for i in ix])
  a,b=ix[~m],ix[m]; k=len(a)
  if n<16: e.tree(C_CNT+n*16,k,4)
  else: e.pick(k,n+1)
  if ax==0: no=split(e,x,y,a,x0,y0,s,1,out,no,low); return split(e,x,y,b,x0+s//2,y0,s,1,out,no,low)
  no=split(e,x,y,a,x0,y0,s//2,0,out,no,low); return split(e,x,y,b,x0,y0+s//2,s//2,0,out,no,low)
@nb.njit
def code(p0,cl,x,y,Q):
  e=Enc(HN,len(x)*40+200); e.p[:]=p0; n=len(x); e.raw(n,14); out=np.zeros(n,nb.int64); split(e,x,y,np.arange(n),0,0,B,0,out,0,0 if cl==0 else 1)
  a0=0;c0=0
  for i in out:
    a,L,D,W,R,c=Q[i]; e.tree(C_DIR+cl*64,(a-a0)%48,6); a0=a; e.tree(C_LEN+cl*64,L,6); e.tree(C_DEP+min(7,L//3)*16,D,3); lb=min(3,L//6); e.tree(C_WALL+(cl*4+lb)*32,W,5); e.tree(C_RISE+(cl*4+lb)*8,R,3); e.tree(C_COL+(cl*8+c0)*8,c,3); c0=c
  return e.end(),e.p.copy()
LS=np.log(1.13)
def quant(o,pal):
  lo,la=Ti.transform(o[:,0],o[:,1]); x=(lo-LON0)*K*math.cos(LAT0*math.pi/180)/1000; n=(la-LAT0)*K/1000
  # grid north of the map against UTM north: turn the walls with it
  d=1e-3; l2=Ti.transform(o[:,0]+100*np.cos(o[:,4]),o[:,1]+100*np.sin(o[:,4])); dx=(l2[0]-lo)*math.cos(LAT0*math.pi/180); dy=l2[1]-la; a=np.arctan2(dy,dx)%np.pi
  ux=((x-X0)*800).astype('i8'); uy=((n-N0)*800).astype('i8')
  L=np.clip(np.round(np.log(np.maximum(o[:,2],4)/4)/LS),0,63).astype('i8'); D=np.clip(np.round(o[:,3]/o[:,2]*10)-2,0,7).astype('i8')
  W=np.clip(np.round((o[:,5]-2)/.8),0,31).astype('i8'); R=np.clip(np.round(o[:,6]/.9),0,7).astype('i8')
  c=np.argmin(((o[:,8:11][:,None]-pal[None])**2).sum(2),1); c[o[:,8]<0]=0
  cl=np.where(o[:,11]>=330,0,np.where(o[:,11]>=62,1,2))
  return ux,uy,np.round(a/np.pi*48).astype('i8')%48,L,D,W,R,c,cl
def pack(o,pal):
  ux,uy,a,L,D,W,R,c,cl=quant(o,pal); ok=(ux>=0)&(uy>=0)&(ux<NB[0]*B)&(uy<NB[1]*B); q=np.column_stack([a,L,D,W,R,c]); bl=[(k,x,y) for k in range(3) for x,y in order(*NB)]
  key=cl*1000000+(ux//B)*1000+uy//B; S={b:np.nonzero(ok&(key==b[0]*1000000+b[1]*1000+b[2]))[0] for b in bl}; p0=np.full(HN,2048,'u2')
  for r in range(2):
    s=np.zeros(HN);w=np.zeros(HN)
    for b,i in S.items():
      if len(i): d,p=code(p0,b[0],ux[i]%B,uy[i]%B,q[i]); m=p!=p0; s[m]+=p[m].astype(float)*len(i); w[m]+=len(i)
    p0=np.clip(np.where(w>0,s/np.maximum(w,1),p0)//16*16+8,24,4072).astype('u2')
  e=Enc(1024,20000)
  for v in p0: e.tree(0,int(v)>>4,8)
  body=[]
  for b in bl:
    d=bytes(code(p0,b[0],ux[S[b]]%B,uy[S[b]]%B,q[S[b]])[0]) if len(S[b]) else b''; e.tree(256,len(d)>>8,8); e.tree(512,len(d)&255,8); body.append(d)
  h=bytes(e.end()); return b'HOM1'+struct.pack('<H',len(h)+6)+h+b''.join(body),{'head':len(h)+6,**{f'class{k}':(int((cl==k).sum()),sum(len(d) for b,d in zip(bl,body) if b[0]==k)) for k in range(3)}},(ux,uy,q,cl,ok)
def palette(o,k=8):
  c=o[o[:,8]>=0][:,8:11]; r=np.random.default_rng(0); m=c[r.choice(len(c),k,replace=False)]
  for _ in range(40): i=np.argmin(((c[:,None]-m[None])**2).sum(2),1); m=np.array([c[i==j].mean(0) if (i==j).any() else m[j] for j in range(k)])
  return m[np.argsort(m.sum(1))]
if __name__=='__main__':
  o=np.load('/home/claude/work/bld.npy'); pal=palette(o); print(pal.round()); d,s,q=pack(o,pal); print(s,len(d)); open('/home/claude/work/t/homes.bin','wb').write(d); np.save('/home/claude/work/pal.npy',pal)
  ux,uy,Q,cl,ok=q; np.savetxt('/home/claude/work/t/hwant.txt',np.column_stack([cl,ux,uy,Q])[ok],fmt='%d')
