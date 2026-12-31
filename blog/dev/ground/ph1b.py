import sys,os,time,io,numpy as np,laspy,numba as nb
from scipy import ndimage as nd
from ph1 import dl,fill,OUT
@nb.njit(cache=True)
def ground(x,y,z,c,x0,y0,w,h):
  s=np.zeros((h,w));n=np.zeros((h,w),nb.int32);cov=np.zeros((h,w),nb.uint8)
  for i in range(len(x)):
    a=int((x[i]-x0)/2);b=int((y[i]-y0)/2);cov[b,a]=1
    if c[i]==2: s[b,a]+=z[i];n[b,a]+=1
  return s,n,cov
@nb.njit(cache=True)
def canopy(x,y,z,c,rn,it,dtm,x0,y0,w,h):
  chm=np.full((h*4,w*4),np.float32(-1));H=np.zeros((h,w,32),nb.int32);ii=np.zeros((h,w));ni=np.zeros((h,w),nb.int32)
  for i in range(len(x)):
    if c[i]==7 or c[i]==18: continue
    u=(x[i]-x0)/2-.5;v=(y[i]-y0)/2-.5
    u=min(max(u,0.),w-1.001);v=min(max(v,0.),h-1.001);a=int(u);b=int(v);fu=u-a;fv=v-b
    a1=min(a+1,w-1);b1=min(b+1,h-1)
    g=(dtm[b,a]*(1-fu)+dtm[b,a1]*fu)*(1-fv)+(dtm[b1,a]*(1-fu)+dtm[b1,a1]*fu)*fv
    q=z[i]-g
    if q<-3 or q>90: continue
    q=max(q,0.)
    X=min(int((x[i]-x0)*2),w*4-1);Y=min(int((y[i]-y0)*2),h*4-1)
    if q>chm[Y,X]: chm[Y,X]=q
    if q>1.5: H[Y>>2,X>>2,min(int(q/1.5),31)]+=1
    if rn[i]==1: ii[Y>>2,X>>2]+=it[i];ni[Y>>2,X>>2]+=1
  base=np.zeros((h,w),nb.float32)
  for b in range(h):
    for a in range(w):
      t=0
      for k in range(32): t+=H[b,a,k]
      if t:
        m=0
        for k in range(32):
          m+=H[b,a,k]
          if m>t*.2: base[b,a]=k*1.5+.75;break
      if ni[b,a]: ii[b,a]/=ni[b,a]
  return chm,base,ii
def tile(u,ds,log=False,tag=""):
  name=f"{ds}_{os.path.basename(u).split('.')[0]}{tag}"; f=OUT+name+'.npz'
  if os.path.exists(f): return name,0,0
  t=[time.time()]; b=dl(u); t.append(time.time()); l=laspy.read(io.BytesIO(b)); 
  x,y,z=np.array(l.x),np.array(l.y),np.array(l.z).astype('f4'); c=np.array(l.classification); rn=np.array(l.return_number); it=np.array(l.intensity); del l; t.append(time.time())
  x0,y0=np.floor(x.min()/2)*2,np.floor(y.min()/2)*2; w,h=[int(np.ceil((v.max()+.01-o)/2)) for v,o in((x,x0),(y,y0))]
  s,n,cov=ground(x,y,z,c,x0,y0,w,h); dtm=fill(s/np.maximum(n,1),n>0)
  cov=nd.binary_closing(np.pad(cov>0,6),iterations=5)[6:-6,6:-6]
  chm,base,inten=canopy(x,y,z,c,rn,it,dtm,x0,y0,w,h)
  chm[chm<0]=np.nan
  for _ in range(3):
    m=np.isnan(chm)
    if not m.any(): break
    a=nd.uniform_filter(np.where(m,0,chm),3,mode='constant'); b2=nd.uniform_filter((~m).astype('f4'),3,mode='constant'); chm=np.where(m&(b2>.3),a/np.maximum(b2,1e-6),chm)
  covf=np.repeat(np.repeat(cov,4,0),4,1); chm=np.nan_to_num(chm)
  dz=.1 if dtm.max()<3276 else .2
  np.savez_compressed(f+'.part.npz',x0=x0,y0=y0,chm=np.where(covf,np.minimum(chm*5,254),255).round().astype('u1'),dtm=np.where(cov,dtm/dz,-9999).round().astype('i2'),dz=dz,base=np.minimum(base*5,255).astype('u1'),inten=np.minimum(inten,65535).astype('u2'),n=len(z)); os.rename(f+'.part.npz',f)
  t.append(time.time())
  if log: print(name,len(b)>>20,'MB',len(z),'pts',np.diff(t).round(1),os.path.getsize(f)>>20)
  return name,len(b),len(z)
if __name__=='__main__': tile(sys.argv[1],sys.argv[2],True)
