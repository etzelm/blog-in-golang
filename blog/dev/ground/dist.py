# burnt or logged since the scan, by 25 m cell of the scene -> g/dist.npy: 0 no, 1 burnt, 2 logged
import json,gzip,shapely,sys; sys.path.insert(0,'/home/claude/work/src'); from geo import *; from shapely.geometry import shape; import numpy as np; from rasterio import features; from affine import Affine
W='/home/claude/work/'; f=lambda c:np.column_stack(ll2loc(c[:,0],c[:,1])); A={1:[],2:[]}
for l in gzip.open(W+'raw/records/harvest.geojsonl.gz','rt'):
  j=json.loads(l)
  if str(j['properties']['fy_completed'] or '0')>='2010': A[2].append(shapely.transform(shapely.make_valid(shape(j['geometry'])),f))
for l in gzip.open(W+'raw/records/fires.geojsonl.gz','rt'):
  j=json.loads(l)
  if (j['properties']['FIRE_YEAR_INT'] or 0)>=2010: A[1].append(shapely.transform(shapely.make_valid(shape(j['geometry'])),f))
tr=Affine(.025,0,-15.36,0,-.025,14.72); m=np.zeros((1408,2048),'u1')
for k in(2,1): g=features.rasterize(A[k],out_shape=m.shape,transform=tr)>0; m[g]=k
np.save(W+'g/dist.npy',m); print([(m==k).mean()*51.2*35.2 for k in range(3)])
