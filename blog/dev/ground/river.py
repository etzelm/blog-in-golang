# river.bin: the banks of the Deschutes and the ponds the national map leaves out, as WTR1 (blog/dev/terrain/water.go)
import sys;sys.path.insert(0,'/home/claude/work/src')
import numpy as np,shapely,struct,pyarrow.parquet as pq; from shapely import ops; from geo import *
W='/home/claude/work/'; T_=2; X=(-15.36,35.84); N=(-20.48,14.72)
def wtr(p):
  b=open(p,'rb').read(); nl,nr,nn,nv,ni,np_=struct.unpack_from('<HHHIII',b,6); o=24
  for _ in range(nn): o+=1+b[o]
  L=[struct.unpack_from('<HHHHI',b,o+12*i) for i in range(nl)]; o+=12*nl; xy=np.frombuffer(b,'<i2',nv*2,o).reshape(-1,2)*2.; o+=nv*4; ix=np.frombuffer(b,'<u2',ni,o); v=i=0; P=[]
  for l in L: q=xy[v:v+l[3]]; t=ix[i:i+l[4]].reshape(-1,3); P.append(shapely.union_all(shapely.buffer(shapely.polygons(q[t]),.5))); v+=l[3]; i+=l[4]
  return shapely.union_all(P)
def tri(P,step):
  V={};I=[]
  def vid(p): k=(int(round(p[0]/T_)),int(round(p[1]/T_))); return V.setdefault(k,len(V))
  x0,y0,x1,y1=P.bounds
  for a in np.arange(np.floor(x0/step)*step,x1,step):
    for c in np.arange(np.floor(y0/step)*step,y1,step):
      q=P.intersection(shapely.box(a,c,a+step,c+step)); 
      for g in getattr(q,'geoms',[q]):
        if g.geom_type!='Polygon' or g.area<8: continue
        for t in shapely.constrained_delaunay_triangles(g).geoms:
          p=[vid(z) for z in list(t.exterior.coords)[:3]]
          if len(set(p))==3: I+=p
  # neighbours close together in the file: it packs better
  xy=np.array(list(V)); I=np.array(I); o=np.lexsort((xy[:,0],xy[:,1]//50)); r=np.empty(len(o),int); r[o]=np.arange(len(o)); I=r[I].reshape(-1,3); I=np.array([np.roll(t,-int(np.argmin(t))) for t in I]); return xy[o],I[np.lexsort(I.T[::-1])].ravel()
if __name__=='__main__':
  t=pq.read_table(W+'t/water.parquet').to_pandas(); g=shapely.from_wkb(t.geometry.values)
  k=np.array([x.geom_type in('Polygon','MultiPolygon') for x in g]); f=lambda z:np.c_[(z[:,0]-LON0)*K*np.cos(LAT0*np.pi/180),(z[:,1]-LAT0)*K]
  g=np.array([shapely.transform(x,f).buffer(0) for x in g]); box=shapely.box(X[0]*1e3,N[0]*1e3,X[1]*1e3,N[1]*1e3); cl=t['class'].values; dry=t.is_intermittent.fillna(False).values.astype(bool)
  old=wtr(W+'../blog-in-golang/blog/public/terrain/water.bin')
  nm=[(n or {}).get('primary') if isinstance(n,dict) else None for n in t.names]
  riv=shapely.union_all([a for a,b,c,m in zip(g,k,cl,nm) if b and (c in('river','fish_pass') or m=='Mirror Pond')]).buffer(1).buffer(-1).intersection(box)
  A=[a for a in getattr(riv,'geoms',[riv]) if a.area>3000]; riv=shapely.simplify(shapely.union_all(A),2.5); print('river km2',riv.area/1e6,'points',shapely.get_num_coordinates(riv))
  pond=[]
  for a,b,c,d in zip(g,k,cl,dry):
    if b and not d and c in('lake','pond','reservoir','water','basin','wastewater') and a.area>5000 and box.contains(a):
      if a.intersection(riv).area<.2*a.area and a.intersection(old).area<.3*a.area: pond.append(shapely.simplify(a,4))
  print('ponds',len(pond),sum(p.area for p in pond)/1e4,'ha')
  import pickle; pickle.dump(shapely.union_all([riv.buffer(-1.5),*pond,old]),open(W+'g/wet.pkl','wb'))
  L=[tri(riv,200)]+[tri(p,1e5) for p in pond]; nm=[b'Deschutes River']; out=bytearray(b'WTR1'+struct.pack('<HHHHIII',1,len(L),0,1,0,0,0)[:0]); 
  nv=sum(len(a) for a,_ in L); ni=sum(len(b) for _,b in L); out=bytearray(b'WTR1')+struct.pack('<HHHHIII',1,len(L),0,1,nv,ni,0); assert len(out)==24
  out+=bytes([len(nm[0])])+nm[0]
  for i,(a,b) in enumerate(L): out+=struct.pack('<HHHHI',0 if i==0 else 65535,65535 if i==0 else 65534,max(1,int((riv if i==0 else pond[i-1]).area/1e4)),len(a),len(b))
  for a,_ in L: out+=a.astype('<i2').tobytes()
  for _,b in L: out+=b.astype('<u2').tobytes()
  import gzip; open(W+'t/river.bin','wb').write(out); print(len(out),len(gzip.compress(bytes(out))),'verts',nv,'tri',ni//3)
