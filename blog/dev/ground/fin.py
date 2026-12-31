# measured trees against the 2024 photos, one square kilometre at a time: which still stand, what the photo shows where the scan has a gap
import sys;sys.path.insert(0,'/home/claude/work/src')
import os,re,glob,pickle,numpy as np,pandas as pd,shapely,pyarrow.parquet as pq
from scipy import ndimage as nd; from scipy.spatial import cKDTree
from rasterio import features; from affine import Affine
from win import Tiles; from geo import *; from clf3 import align
from multiprocessing import Pool
W='/home/claude/work/'
def outlines():
  f=W+'g/outl.pkl'
  if not os.path.exists(f):
    g=shapely.from_wkb(pq.read_table(W+'bld.parquet',columns=['geometry']).to_pandas().geometry.values); g=shapely.transform(g,lambda c:np.column_stack(T.transform(c[:,0],c[:,1]))); g=g[shapely.area(g)>20]; pickle.dump(g,open(f,'wb'))
  g=pickle.load(open(f,'rb')); return g,shapely.STRtree(g)
G=None;TT=None
def cell(c):
  global G,TT
  x0,y0=c; o=f'{W}fin/{x0}_{y0}.npz'
  if os.path.exists(o): return c,-1,-1,-1
  if G is None: G=outlines(); TT=Tiles()
  f=f'{W}trees/{x0}_{y0}.csv'; t=pd.read_csv(f).to_numpy('f8') if os.path.exists(f) else np.zeros((0,5))
  t=t[(t[:,0]>=x0)&(t[:,0]<x0+1000)&(t[:,1]>=y0)&(t[:,1]<y0+1000)]
  ch,_=TT.get(x0,y0,1000); cov=(~np.isnan(ch)).reshape(40,50,40,50).mean((1,3))>.3 if ch.shape==(2000,2000) else np.zeros((40,40),bool)
  # roofs: a measured "tree" on one is the roof
  B=G[0][G[1].query(shapely.box(x0-5,y0-5,x0+1005,y0+1005))]; bm=features.rasterize([g.buffer(.8) for g in B],out_shape=(1000,1000),transform=Affine(1,0,x0,0,1,y0))>0 if len(B) else np.zeros((1000,1000),bool)
  xi=lambda a,s=1,n=1000:np.clip(((a[:,0]-x0)/s).astype(int),0,n-1); yi=lambda a,s=1,n=1000:np.clip(((a[:,1]-y0)/s).astype(int),0,n-1)
  roof=bm[yi(t),xi(t)]
  p=f'{W}ph/{x0}_{y0}.npz'; ev=np.full(len(t),np.nan); cr=np.zeros((0,26)); mt=np.zeros((0,2)); s=0
  if os.path.exists(p):
    d=np.load(p); s=int(d['s']); P=d['P']/255.; n=P.shape[0]; have=np.unpackbits(d['have'])[:n*n].reshape(n,n)>0; cr=d['cr']; sh=np.zeros((10,10,2)); ok=np.zeros((10,10),bool)
    if len(t):
      # the crowns as discs, then the lean of the photo per 100 m
      M=np.zeros((n,n),'f4'); r=np.sqrt(t[:,3]/np.pi)/s; k=~roof
      for q in range(1,6):
        m=k&(np.round(r).clip(1,5)==q)
        if m.any(): a=np.zeros((n,n),'f4'); a[yi(t[m],s,n),xi(t[m],s,n)]=1; yy,xx=np.ogrid[-q:q+1,-q:q+1]; M=np.maximum(M,nd.maximum_filter(a,footprint=yy*yy+xx*xx<=q*q))
      w=100//s; R=8//s; Ps=nd.gaussian_filter(P,1/s)
      for J in range(10):
        for K in range(10):
          S=(slice(J*w,J*w+w),slice(K*w,K*w+w)); m=M[S]
          if .03<m.mean()<.93 and have[S].all():
            g,dj,di=align(m,Ps[S],R)
            if g>.35 and max(abs(dj),abs(di))<R: sh[J,K]=dj,di; ok[J,K]=1
      md=np.median(sh[ok],0) if ok.any() else np.zeros(2); sh[~ok]=md
      J,K=yi(t,100,10),xi(t,100,10); Q=nd.maximum_filter(Ps,2*max(1,round(1.5/s))+1); j=np.clip(yi(t,s,n)+sh[J,K,0].round().astype(int),0,n-1); i=np.clip(xi(t,s,n)+sh[J,K,1].round().astype(int),0,n-1); ev=np.where(have[j,i],Q[j,i],np.nan)
      # photo crowns against laser trees, for learning
      if len(cr):
        J,K=yi(cr,100,10),xi(cr,100,10); c2=np.column_stack([cr[:,0]-sh[J,K,1]*s,cr[:,1]-sh[J,K,0]*s]); kt=t[k]; mt=np.zeros((len(cr),2)); mt[:,1]=ok[J,K]
        if len(kt):
          D,I=cKDTree(kt[:,:2]).query(c2,k=min(4,len(kt)),distance_upper_bound=4.); D=D.reshape(len(cr),-1);I=I.reshape(len(cr),-1); H=np.where(np.isfinite(D),np.append(kt[:,2],0)[np.minimum(I,len(kt))],0); H=np.where(D<np.maximum(2.2,.12*H),H,0); mt[:,0]=H.max(1)
    if len(cr):
      k=~bm[yi(cr),xi(cr)]; cr=cr[k]; mt=mt[k] if len(mt) else np.zeros((len(cr),2))
  ing=~cov[yi(cr,25,40),xi(cr,25,40)] if len(cr) else np.zeros(0,bool)
  np.savez(o,t=t.astype('f8'),roof=roof,ev=ev.astype('f4'),cr=cr,mt=mt.astype('f4'),gap=ing,cov=cov,s=s,photo=(P.reshape(40,25//1,40,25).mean((1,3)) if s==1 else np.zeros((40,40)))) if 1 else 0
  return c,len(t),int(roof.sum()),int(ing.sum())
if __name__=='__main__':
  C=sorted({tuple(map(int,re.findall(r'(\d{6})_(\d{7})',f)[0])) for f in glob.glob(W+'ph/*.npz')+glob.glob(W+'trees/*.csv')})
  if len(sys.argv)>2: C=[tuple(map(int,a.split(','))) for a in sys.argv[2:]]
  outlines()
  with Pool(int(sys.argv[1])) as p:
    for r in p.imap_unordered(cell,C): print(*r,flush=True)
