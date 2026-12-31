# the ground around Bend: 75 m cells, mean of the USGS 1/3 arc-second DEM, format TRN1 v2 (blog/dev/terrain/grid.go)
import numpy as np,rasterio,struct,os
from rasterio.vrt import WarpedVRT; from rasterio.enums import Resampling; from rasterio.transform import from_origin
os.environ.update(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR'); from s2get import CRS
C=75.; W,E,S,N=12000,36000,-14000,10000   # metres, outer cell centres
w,h=int((E-W)/C)+1,int((N-S)/C)+1; tr=from_origin(W-C/2,N+C/2,C,C); z=np.full((h,w),np.nan,'f4')
for t in ('n45w122','n44w122'):
  with rasterio.open(f'/vsicurl/https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current/{t}/USGS_13_{t}.tif') as s, WarpedVRT(s,crs=CRS,transform=tr,width=w,height=h,resampling=Resampling.average,nodata=-9999) as v:
    a=v.read(1); k=np.isnan(z)&(a>-1000); z[k]=a[k]
print(w,h,np.isnan(z).sum(),np.nanmin(z),np.nanmax(z)); np.save('/home/claude/work/g/town75.npy',z)
mn=float(np.floor(z.min())); q=np.round(z-mn).astype('i8'); p=np.zeros_like(q); L=np.pad(q,((1,0),(1,0)))
pred=L[1:,:-1]+L[:-1,1:]-L[:-1,:-1]; pred[0,1:]=q[0,:-1]; pred[1:,0]=q[:-1,0]; pred[0,0]=0; r=q-pred; f=np.where(r<0,-2*r-1,2*r).astype('u2')
b=b'TRN1'+struct.pack('<HHHHffffIddff',2,w,h,0,C,mn,1.,float(q.max()+mn),0,-121.62,44.07,W,N); assert len(b)==56,len(b)
o=b+(f&255).astype('u1').tobytes()+(f>>8).astype('u1').tobytes(); open('/home/claude/blog-in-golang/blog/public/terrain/terrain-town.bin','wb').write(o)
