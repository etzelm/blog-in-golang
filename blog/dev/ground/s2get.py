# Sentinel-2 surface reflectance on the map's own plane, 40 m cells
import json,os,numpy as np,rasterio,sys
from rasterio.vrt import WarpedVRT; from rasterio.enums import Resampling; from rasterio.transform import from_origin
os.environ.update(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR',GDAL_HTTP_MAX_RETRY='4',CPL_VSIL_CURL_ALLOWED_EXTENSIONS='.tif',GDAL_HTTP_MULTIPLEX='NO')
W='/home/claude/work/'; CRS='+proj=eqc +lat_ts=44.07 +lat_0=44.07 +lon_0=-121.62 +x_0=0 +y_0=0 +R=6371008.8 +units=m +no_defs'
X0,X1,Y0,Y1=-63000,54000,-42000,43000; G=40; w,h=(X1-X0)//G,(Y1-Y0)//G; TR=from_origin(X0,Y1,G,G)
def get(scene,band):
  u='/vsicurl/https://sentinel-cogs.s3.us-west-2.amazonaws.com/'+scene[0]+band+'.tif'
  with rasterio.open(u,overview_level=1) as s, WarpedVRT(s,crs=CRS,transform=TR,width=w,height=h,resampling=Resampling.bilinear if band!='SCL' else Resampling.nearest,src_nodata=0,nodata=0) as v: return v.read(1)
def month(m,tiles=('10TFP',)):
  out=np.zeros((5,h,w),'u2')
  for t in tiles:
    J=json.load(open(W+f's2_{t}.json')); s=J[str(m)][0]
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(5) as ex: a=np.stack(list(ex.map(lambda b:get(s,b),('B04','B03','B02','B08','SCL'))))
    k=(out[0]==0)&(a[0]>0); out[:,k]=a[:,k]; print(m,t,s[1],s[4],s[5],k.mean().round(2),flush=True)
  return out
if __name__=='__main__':
  for a in sys.argv[1:]:
    m,*t=a.split(','); np.save(W+f'g/s2_{m}{"w" if t else ""}.npy',month(int(m),t or ('10TFP',)))
