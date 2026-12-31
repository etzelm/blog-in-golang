# tiles of two deliveries that share a name: the second of each pair, under a name of its own
import sys;sys.path.insert(0,'/home/claude/work/src')
import geopandas as gpd,numpy as np,os,pickle,glob,re
from multiprocessing import Pool; from geo import *; import ph1b
W='/home/claude/work/'
def todo():
  g=gpd.read_file(W+'idx/8397.gpkg').to_crs(26910); B=dict(zip(g.url,g.geometry)); J=[]; far=[]; AR=[]
  for (ds,n),v in pickle.load(open(W+'g/dups.pkl','rb')).items():
    f=f"{W}tiles/{ds}_{n.split('.')[0]}.npz"
    if os.path.exists(f):
      try: d=np.load(f); [d[k].shape for k in d.files]
      except Exception: os.remove(f)
    if not os.path.exists(f): print('neither',n); J+=[(u,ds,'x'+u.split('DELIVERY')[1].split('/')[0]) for _,u,_,_ in v]; continue
    d=np.load(f); c=d['dtm'][::8,::8]>-9000; h,w=c.shape; from rasterio import features; from affine import Affine
    M=[features.rasterize([B[u]],out_shape=(h,w),transform=Affine(16,0,float(d['x0']),0,16,float(d['y0'])))>0 for _,u,_,_ in v]; e=[1-(c&m).sum()/max(1,(c|m).sum()) for m in M]; k=int(np.argmin(e)); far.append((min(e),max(e))); AR.append(((M[1-k]&~c).sum()*256/1e6))
    J+=[(u,ds,'x'+u.split('DELIVERY')[1].split('/')[0]) for i,(_,u,_,_) in enumerate(v) if i!=k and AR[-1]>.02]
  far=np.array(far); print('mismatch, stored one',np.percentile(far[:,0],[50,90,100]).round(2),'other',np.percentile(far[:,1],[0,10,50]).round(2),'land missing km2',np.sum(AR).round(1)); return J
def go(j):
  try: return ph1b.tile(j[0],j[1],tag=j[2])
  except Exception as e: return j[0],0,repr(e)[:150]
if __name__=='__main__':
  J=todo(); print(len(J),flush=True)
  if len(sys.argv)>1:
    with Pool(int(sys.argv[1]),maxtasksperchild=40) as p:
      for r in p.imap_unordered(go,J): print(*r,flush=True)
