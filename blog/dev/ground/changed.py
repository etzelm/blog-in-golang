import json,gzip,shapely,collections,sys; sys.path.insert(0,'/home/claude/work/src'); from geo import *; from shapely.geometry import shape
import numpy as np
W='/home/claude/work/raw/records/'; a=loc2ll(-14.5,-20.4);b=loc2ll(35.8,14.5); B=shapely.box(a[0],a[1],b[0],b[1])
def ac(g): 
  g=shapely.make_valid(g); g=g.intersection(B); return shapely.transform(g,lambda c:np.column_stack(T.transform(c[:,0],c[:,1]))).area/1e6 if not g.is_empty else 0
R=[]
for l in gzip.open(W+'fires.geojsonl.gz','rt'):
  f=json.loads(l); y=f['properties']['FIRE_YEAR_INT'] or 0
  if y>=2010: k=ac(shape(f['geometry'])); k>.3 and R.append((y,(f['properties']['INCIDENT'] or '').strip().title(),round(k,1)))
seen=collections.OrderedDict()
for y,n,k in sorted(R): seen[(y,n)]=max(k,seen.get((y,n),0))
print('fires since the scan, km2 inside the scene'); [print(*k,v) for k,v in seen.items()]
C=collections.Counter();N=collections.Counter()
for l in gzip.open(W+'harvest.geojsonl.gz','rt'):
  f=json.loads(l); p=f['properties']
  if str(p['fy_completed'] or '0')>='2011': k=ac(shape(f['geometry'])); 
  else: continue
  if k>0: C[p['activity_name'].split(' (')[0]]+=k;N[p['activity_name'].split(' (')[0]]+=1
print('logging since'); [print(n,N[n],round(k,1),'km2') for n,k in C.most_common()]
