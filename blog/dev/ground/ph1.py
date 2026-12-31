# phase 1: one laser tile -> 0.5 m canopy height (dm), 2 m ground (dm), crown base and intensity
import sys,os,time,io,numpy as np,laspy,requests,rasterio
from rasterio.transform import from_origin
from scipy import ndimage as nd
from scipy.interpolate import LinearNDInterpolator
OUT='/home/claude/work/tiles/'
def dl(u):
  for i in range(6):
    try:
      r=requests.get(u,timeout=90)
      if r.status_code==200: return r.content
    except requests.RequestException: pass
    time.sleep(1+2*i)
  raise IOError(u)
def fill(z,ok):
  # mean of nearby known cells, coarse to fine
  if ok.all(): return z
  a,w=np.where(ok,z,0).astype('f8'),ok.astype('f8'); pyr=[(a,w)]
  while min(a.shape)>2 and len(pyr)<9:
    h,k=[(s+1)//2 for s in a.shape]; A=np.zeros((h*2,k*2));W=np.zeros((h*2,k*2)); A[:a.shape[0],:a.shape[1]]=a; W[:a.shape[0],:a.shape[1]]=w
    a=A.reshape(h,2,k,2).sum((1,3)); w=W.reshape(h,2,k,2).sum((1,3)); m=np.maximum(w,1e-9); a=np.where(w>0,a/m,0); w=(w>0).astype('f8'); pyr.append((a,w))
  z=pyr[-1][0]; 
  if (pyr[-1][1]==0).any(): z=np.where(pyr[-1][1]>0,z,z[pyr[-1][1]>0].mean() if (pyr[-1][1]>0).any() else 0)
  for a,w in pyr[-2::-1]:
    up=nd.zoom(z,2,order=1,grid_mode=True,mode='nearest')[:a.shape[0],:a.shape[1]]; z=np.where(w>0,a,up)
  return z
def tile(u,ds,log=False):
  name=f"{ds}_{os.path.basename(u).split('.')[0]}"; f=OUT+name+'.npz'
  if os.path.exists(f): return name,0,0
  t=[time.time()]; b=dl(u); t.append(time.time())
  l=laspy.read(io.BytesIO(b)); t.append(time.time())
  x,y,z=np.asarray(l.x),np.asarray(l.y),np.asarray(l.z,dtype='f4'); c=np.asarray(l.classification); rn=np.asarray(l.return_number); it=np.asarray(l.intensity,dtype='f4')
  x0,y0=np.floor(x.min()/2)*2,np.floor(y.min()/2)*2; w,h=[int(np.ceil((v.max()+.01-o)/2)) for v,o in((x,x0),(y,y0))]
  g=c==2; q=((y[g]-y0)/2).astype('i8')*w+((x[g]-x0)/2).astype('i8'); n=np.bincount(q,minlength=w*h); s=np.bincount(q,z[g],minlength=w*h)
  has=n.reshape(h,w)>0; dtm=fill((s/np.maximum(n,1)).reshape(h,w),has)
  # where any point fell: outside is no data
  q2=((y-y0)/2).astype('i8')*w+((x-x0)/2).astype('i8'); cov=np.bincount(q2,minlength=w*h).reshape(h,w)
  cov=nd.binary_closing(np.pad(cov>0,6),iterations=5)[6:-6,6:-6]
  gz=nd.map_coordinates(dtm,[(y-y0)/2-.5,(x-x0)/2-.5],order=1,mode='nearest'); H=z-gz
  ok=(H>-3)&(H<90)&(c!=7)&(c!=18); x,y,H,rn,it=x[ok],y[ok],np.clip(H[ok],0,None),rn[ok],it[ok]
  W5,H5=w*4,h*4; o=np.argsort(H,kind='stable'); q=((y-y0)*2).astype('i8').clip(0,H5-1)*W5+((x-x0)*2).astype('i8').clip(0,W5-1)
  chm=np.full(W5*H5,np.nan,'f4'); chm[q[o]]=H[o]; chm=chm.reshape(H5,W5)
  # empty cells inside the scan: mean of known neighbours
  for _ in range(3):
    m=np.isnan(chm)
    if not m.any(): break
    k=np.ones((3,3)); a=nd.convolve(np.where(m,0,chm),k,mode='constant'); b2=nd.convolve((~m).astype('f4'),k,mode='constant'); chm=np.where(m&(b2>=3),a/np.maximum(b2,1),chm)
  covf=np.repeat(np.repeat(cov,4,0),4,1); chm=np.where(np.isnan(chm),0,chm); 
  # crown base: 20th percentile height of returns over 1.5 m, per 2 m cell; first return brightness
  v=H>1.5; q2=((y-y0)/2).astype('i8').clip(0,h-1)*w+((x-x0)/2).astype('i8').clip(0,w-1); qv,Hv=q2[v],H[v]; o=np.lexsort((Hv,qv)); qs,Hs=qv[o],Hv[o]
  st=np.searchsorted(qs,np.arange(w*h)); cnt=np.bincount(qs,minlength=w*h); base=np.zeros(w*h,'f4'); m=cnt>0; base[m]=Hs[(st+(cnt*0.2).astype('i8')).clip(0,len(Hs)-1)[m]] if len(Hs) else 0
  fr=(rn==1); qi=q2[fr]; ni=np.bincount(qi,minlength=w*h); inten=np.bincount(qi,it[fr],minlength=w*h)/np.maximum(ni,1)
  np.savez_compressed(f,x0=x0,y0=y0,chm=np.where(covf,np.minimum(chm*5,254),255).round().astype('u1'),dtm=np.where(cov,dtm*10,-9999).round().astype('i4').astype('i2') if dtm.max()<3276 else np.where(cov,dtm*5,-9999).round().astype('i2'),dz=0.1 if dtm.max()<3276 else 0.2,base=np.minimum(base*5,255).astype('u1').reshape(h,w),inten=np.minimum(inten,65535).astype('u2').reshape(h,w),n=len(z))
  t.append(time.time())
  if log: print(name,len(b)>>20,'MB',len(z),'pts',np.diff(t).round(1),(w*2,h*2),os.path.getsize(f)>>20)
  return name,len(b),len(z)
if __name__=='__main__': tile(sys.argv[1],sys.argv[2],True)
