# mean ground height in the 50 m cells of the ground texture, from the same USGS DEM
import numpy as np,rasterio,os
from rasterio.vrt import WarpedVRT; from rasterio.enums import Resampling; from rasterio.transform import from_origin
os.environ.update(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR'); import sys; sys.path.insert(0,'/home/claude/work/src'); from s2get import CRS
z=np.full((704,1024),np.nan,'f4'); tr=from_origin(-15360,14720,50,50)
for t in ('n45w122','n44w122','n45w121','n44w121'):
  try:
    with rasterio.open(f'/vsicurl/https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current/{t}/USGS_13_{t}.tif') as s, WarpedVRT(s,crs=CRS,transform=tr,width=1024,height=704,resampling=Resampling.average,nodata=-9999) as v:
      a=v.read(1); k=np.isnan(z)&(a>-1000); z[k]=a[k]
  except Exception as e: print(t,e)
print(np.isnan(z).sum(),np.nanmin(z),np.nanmax(z)); np.save('/home/claude/work/g/dem50.npy',z)
