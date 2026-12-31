# which of the three kinds a tree is: its measured shape, learnt where the map and the height leave no doubt, then weighed with the map and the height
import sys;sys.path.insert(0,'/home/claude/work/src')
import numpy as np,rasterio,csv,pickle
from geo import *; from scipy import ndimage as nd
W='/home/claude/work/'
NAME={r[0]:r[1] for r in csv.reader(open(W+'raw/records/evt.csv'))}
def group(n):
  if 'Juniper' in n: return 0
  if 'Ponderosa' in n: return 1
  if any(k in n for k in('Fir','Hemlock','Lodgepole','Mixed Conifer','Mixed-Conifer','Subalpine','Spruce','Volcanic Flowage','White Pine')) and 'Shrub' not in n and 'Grass' not in n: return 2
  return 3
class Maps:
  def __init__(s):
    d=rasterio.open(W+'raw/records/evt.tif'); a=d.read(1); s.t=~d.transform; v=np.unique(a); L=np.zeros(65536,'u1')+3
    for k in v:
      if str(k) in NAME: L[int(k)&65535]=group(NAME[str(k)])
    g=L[a.astype('i4')&65535]; s.sh=[nd.uniform_filter((g==k).astype('f4'),5) for k in range(3)]
    z=np.load(W+'g/dem50.npy'); s.z=z
  def at(s,lo,la,x,n):
    c,r=s.t*(lo,la); c=c.astype(int).clip(0,s.sh[0].shape[1]-1); r=r.astype(int).clip(0,s.sh[0].shape[0]-1); S=np.stack([q[r,c] for q in s.sh],1)
    z=nd.map_coordinates(s.z,[(14.72-n)/.05-.5,(x+15.36)/.05-.5],order=1,mode='nearest'); return S,z
sg=lambda v:1/(1+np.exp(-v))
def prior(S,z):
  # the height bands of this side of the Cascades: juniper below about 1,300 m, ponderosa to about 1,650 m, mixed conifer above
  e=np.stack([.03+sg((1290-z)/60),.06+sg((z-980)/70)*sg((1680-z)/70),.02+sg((z-1560)/70)],1); m=.12+S; return e*m
def shape(h,area,mean): return np.column_stack([h,2*np.sqrt(area/np.pi)/h,mean/h])
def kinds(m,h,area,mean,S,z):
  p=m.predict_proba(shape(h,area,mean)); q=p*prior(S,z); return q.argmax(1).astype('i8'),q/q.sum(1,keepdims=True)
