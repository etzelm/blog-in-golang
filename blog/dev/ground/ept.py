import requests,json,numpy as np,laspy,io,threading,time
B='https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com/entwine/geoid18/'
loc=threading.local()
def S():
  if not hasattr(loc,'s'): loc.s=requests.Session()
  return loc.s
def get(u):
  for i in range(6):
    try:
      r=S().get(u,timeout=60)
      if r.status_code==200: return r.content
      if r.status_code==404: return None
    except requests.RequestException: pass
    time.sleep(1+i*i)
  raise IOError(u)
class Ept:
  def __init__(s,ds=8397):
    s.b=B+f'{ds}/'; s.m=json.loads(get(s.b+'ept.json')); b=s.m['bounds']; s.o=b[:3]; s.w=b[3]-b[0]; s.h={}; s.seen=set(); s.l=threading.Lock(); s.load('0-0-0-0')
  def load(s,k):
    with s.l:
      if k in s.seen: return
    d=json.loads(get(s.b+f'ept-hierarchy/{k}.json') or b'{}')
    with s.l: s.h.update(d); s.seen.add(k)
  def nodes(s,box,dmax=30):
    out=[]; st=[(0,0,0,0)]
    while st:
      d,x,y,z=st.pop(); k=f'{d}-{x}-{y}-{z}'; n=s.h.get(k)
      if n is None: continue
      c=s.w/2**d; x0,y0=s.o[0]+x*c,s.o[1]+y*c
      if x0>=box[2] or x0+c<=box[0] or y0>=box[3] or y0+c<=box[1]: continue
      if n==-1: s.load(k); n=s.h[k]
      if n>0: out.append((k,n))
      if d<dmax: st+=[(d+1,2*x+i,2*y+j,2*z+l) for i in(0,1) for j in(0,1) for l in(0,1)]
    return out
  def read(s,k):
    return laspy.read(io.BytesIO(get(s.b+f'ept-data/{k}.laz')))
