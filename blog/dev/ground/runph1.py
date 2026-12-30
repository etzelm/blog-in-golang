import sys;sys.path.insert(0,'/home/claude/work/src')
import geopandas as gpd,shapely,numpy as np
from multiprocessing import Pool
from geo import *; import ph1b as ph1
J=[]
for ds in (8896,1452,8397,1455,1454):
  g=gpd.read_file(f'/home/claude/work/idx/{ds}.gpkg').to_crs(4269); c=g.geometry.representative_point()
  for u,p in zip(g.url,c):
    x,n=ll2loc(p.x,p.y)
    if -14<x<36 and -21.5<n<14.5: J.append((np.hypot(x-20,(n+2)*1.3),u,ds,x,n))
J.sort()
# the same ground twice: keep the newer scan where a tile of 1455/1454 repeats 1452
print(len(J),{d:sum(j[2]==d for j in J) for d in (8896,1452,8397,1455,1454)},flush=True)
def go(j):
  try: r=ph1.tile(j[1],j[2]); return (*r,'')
  except Exception as e: return j[1],0,0,repr(e)[:200]
if __name__=='__main__':
  with Pool(5,maxtasksperchild=60) as p:
    for i,r in enumerate(p.imap(go,J)): print(i,*r,flush=True)
