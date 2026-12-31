import math
from pyproj import Transformer
LON0,LAT0,R=-121.62,44.07,6371008.8
K=math.pi/180*R
T=Transformer.from_crs(4269,26910,always_xy=True)
Ti=Transformer.from_crs(26910,4269,always_xy=True)
def loc2ll(x,n): return LON0+x*1000/(K*math.cos(LAT0*math.pi/180)), LAT0+n*1000/K
def ll2loc(lon,lat): return (lon-LON0)*K*math.cos(LAT0*math.pi/180)/1000,(lat-LAT0)*K/1000
