import requests,re,json,sys
B='https://sentinel-cogs.s3.us-west-2.amazonaws.com/'
S=requests.Session()
def ls(p,d='/'):
  r=S.get(B,params={'list-type':2,'prefix':p,'delimiter':d},timeout=40).text
  return re.findall(r'<Prefix>([^<]+)</Prefix>',r)[1:]
from concurrent.futures import ThreadPoolExecutor
def scene(p):
  n=p.rstrip('/').split('/')[-1]
  try: j=S.get(B+p+n+'.json',timeout=40).json()
  except Exception: return None
  q=j['properties']; return (p,n,q.get('eo:cloud_cover'),q.get('s2:nodata_pixel_percentage'),q.get('view:sun_azimuth'),q.get('view:sun_elevation'),q.get('datetime'))
tile=sys.argv[1]; z,b,g=tile[:2],tile[2],tile[3:]
P=[]
for y in (2025,2026):
  for m in range(1,13): P+=[f'sentinel-s2-l2a-cogs/{z}/{b}/{g}/{y}/{m}/']
with ThreadPoolExecutor(8) as ex: L=[s for l in ex.map(ls,P) for s in l]; R=[r for r in ex.map(scene,L) if r and r[2] is not None]
R=[r for r in R if (r[3] or 0)<10]
out={}
for r in R:
  k=int(r[0].split('/')[-3]); out.setdefault(k,[]).append(r)
best={k:sorted(v,key=lambda r:r[2])[:3] for k,v in sorted(out.items())}
json.dump(best,open(f'/home/claude/work/s2_{tile}.json','w'))
for k,v in best.items(): print(k,[(r[1],round(r[2],1),r[4] and round(r[4]),r[5] and round(r[5])) for r in v])
