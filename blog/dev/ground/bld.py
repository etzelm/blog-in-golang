# building outlines -> boxes with measured wall and roof heights and roof colour
import sys;sys.path.insert(0,'/home/claude/work/src')
import numpy as np,shapely,pyarrow.parquet as pq,shapely.affinity as af
from geo import *; from win import Tiles
from rasterio import features; from rasterio.transform import from_origin
from multiprocessing import Pool
from PIL import Image; import os,collections
Image.MAX_IMAGE_PIXELS=None
P='/home/claude/work/raw/photos/town1m/'
def frame(p):
  r=shapely.minimum_rotated_rectangle(p); c=np.array(r.exterior.coords)[:4]; e=c[1:3]-c[0:2]; L=np.hypot(*e.T); i=int(np.argmax(L)); return np.arctan2(e[i][1],e[i][0])
def parts(p,depth=0):
  # boxes along the building's own axis that hold its area; an L or a U is cut
  a=frame(p); q=af.rotate(p,-a,origin=(0,0),use_radians=True); out=[]
  def cut(g,d):
    x0,y0,x1,y1=g.bounds; box=(x1-x0)*(y1-y0); fill=g.area/box
    if fill<.82 and g.area>90 and d<3:
      best=None; xs=sorted({round(v[0],1) for v in shapely.get_coordinates(g)}); ys=sorted({round(v[1],1) for v in shapely.get_coordinates(g)})
      for ax,vs,lo,hi in((0,xs,x0,x1),(1,ys,y0,y1)):
        vs=[v for v in vs if lo+3<v<hi-3]
        for v in vs[::max(1,len(vs)//12)]:
          A,B=(g.intersection(shapely.box(x0,y0,v,y1)),g.intersection(shapely.box(v,y0,x1,y1))) if ax==0 else (g.intersection(shapely.box(x0,y0,x1,v)),g.intersection(shapely.box(x0,v,x1,y1)))
          s=sum((h.bounds[2]-h.bounds[0])*(h.bounds[3]-h.bounds[1]) for h in(A,B) if not h.is_empty)
          if best is None or s<best[0]: best=(s,A,B)
      if best and best[0]<box*.9:
        for h in best[1:]:
          for k in (h.geoms if hasattr(h,'geoms') else [h]):
            if k.area>12: cut(k,d+1)
        return
    s=np.sqrt(fill); cx,cy=g.centroid.x,g.centroid.y; w,h=(x1-x0)*s,(y1-y0)*s
    c,sn=np.cos(a),np.sin(a); X,Y=cx*c-cy*sn,cx*sn+cy*c
    out.append((X,Y,max(w,h),min(w,h),(a if w>=h else a+np.pi/2)%np.pi,g.area))
  cut(q,0); return out
def cell(a):
  (x0,y0),items=a; t=Tiles(); S=1000; pad=40; ch,src=t.get(x0-pad,y0-pad,S+2*pad); n=ch.shape[0]
  ims={}
  def photo(X,Y):
    k=(int(X//4000)*4000,int(Y//4000)*4000)
    if k not in ims:
      f=P+f'{k[0]}_{k[1]}_rgb.jpg'; ims[k]=np.asarray(Image.open(f)) if os.path.exists(f) else None
    return k,ims[k]
  R=[]
  for i,g,hm,fl in items:
    x,y=g.centroid.x,g.centroid.y; b=g.bounds; i0,j0=[max(0,int((v-o)*2)-1) for v,o in((b[0],x0-pad),(b[1],y0-pad))]; i1,j1=[min(n,int((v-o)*2)+2) for v,o in((b[2],x0-pad),(b[3],y0-pad))]
    wall=rise=-1.; how=2
    if i1>i0 and j1>j0:
      c=ch[j0:j1,i0:i1]; m=features.rasterize([g.buffer(-.4) if g.area>30 else g],out_shape=c.shape,transform=rasterio_t(x0-pad+i0/2,y0-pad+j0/2),all_touched=False)>0
      v=c[m]; v=v[~np.isnan(v)]
      if len(v)>12 and (v>2).mean()>.6:
        v=v[v>1.5]; q=np.percentile(v,[12,30,50,85,93]); how=0
        # a tree over the roof makes a tall rough top: go by the middle then
        if q[4]>q[2]*1.8+2: q[3]=q[4]=q[2]*1.15
        flat=(q[3]-q[0])<.9; wall=q[2] if flat else q[0]+.1*(q[3]-q[0]); rise=0 if flat else min(q[4]-wall,5.)
      elif len(v)>12: how=1   # open ground or trees at the time of the scan: built since
    if how:
      tot=hm if hm and hm==hm else (fl*3.1+.8 if fl and fl==fl else 4.8 if g.area<400 else 6.5); rise=0. if g.area>450 else min(1.9,tot*.35); wall=max(2.4,tot-rise*.5)
    k,im=photo(x,y); col=(-1,-1,-1)
    if im is not None:
      u,w=int(x-k[0]),int(k[1]+4000-y); p=im[max(0,w-2):w+3,max(0,u-2):u+3].reshape(-1,3)
      if len(p): col=tuple(np.median(p,0))
    R.append((i,how,wall,rise,*col))
  return R
def rasterio_t(x0,y0):
  from affine import Affine
  return Affine(.5,0,x0,0,.5,y0)
if __name__=='__main__':
  d=pq.read_table('/home/claude/work/bld.parquet',columns=['height','num_floors','geometry','is_underground']).to_pandas()
  g=shapely.from_wkb(d.geometry.values); g=shapely.transform(g,lambda c:np.column_stack(T.transform(c[:,0],c[:,1])))
  pl=[];hs=[];fs=[]
  for p,h,f in zip(g,d.height,d.num_floors):
    for q in (p.geoms if hasattr(p,'geoms') else [p]):
      if q.area>=14: pl.append(shapely.simplify(q,.5));hs.append(h);fs.append(f)
  print(len(pl),'outlines')
  C=collections.defaultdict(list)
  for i,p in enumerate(pl): C[(int(p.centroid.x//1000)*1000,int(p.centroid.y//1000)*1000)].append((i,p,hs[i],fs[i]))
  if len(sys.argv)>1: C={k:v for k,v in C.items() if len(v)>400 and 632000<k[0]<640000 and 4874000<k[1]<4884000}; print(len(C))
  with Pool(int(os.environ.get('NP','3'))) as po: R=[r for q in po.imap_unordered(cell,C.items(),4) for r in q]
  out=[]
  for i,how,wall,rise,*col in R:
    for x,y,L,W,a,ar in parts(pl[i]): out.append((x,y,L,W,a,wall,rise,how,*col,ar,pl[i].area,i))
  o=np.array(out); np.save('/home/claude/work/bld.npy',o); print(len(R),'buildings',len(o),'boxes','how',np.bincount(o[:,7].astype(int)))
  for k in range(3): m=o[:,7]==k; print(k,m.sum(),'wall',np.percentile(o[m,5],[5,25,50,75,95,99.9]).round(1) if m.any() else '','rise',np.percentile(o[m,6],[25,50,75]).round(1) if m.any() else '')
