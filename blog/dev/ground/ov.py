import requests,io,re,concurrent.futures as cf,pyarrow as pa,pyarrow.parquet as pq,sys,time
B="https://overturemaps-us-west-2.s3.amazonaws.com/"; R="release/2026-12-16.0/"
theme,out,box=sys.argv[1],sys.argv[2],[float(v) for v in sys.argv[3].split(',')]
S=requests.Session(); S.mount('https://',requests.adapters.HTTPAdapter(pool_maxsize=16,max_retries=4))
def ls(p):
  o=[];t=None
  while 1:
    r=S.get(B,params={'list-type':2,'prefix':p,**({'continuation-token':t} if t else {})},timeout=60).text
    o+=[(k,int(s)) for k,s in re.findall(r'<Key>([^<]+)</Key>.*?<Size>(\d+)',r)]
    m=re.search(r'<NextContinuationToken>([^<]+)',r)
    if not m:return o
    t=m.group(1)
class F(io.RawIOBase):
  def __init__(s,k,n): s.k,s.n,s.p=k,n,0; s.tail=None
  def readable(s):return True
  def seekable(s):return True
  def tell(s):return s.p
  def seek(s,o,w=0): s.p=o if w==0 else s.p+o if w==1 else s.n+o; return s.p
  def get(s,a,b):
    for i in range(5):
      r=S.get(B+s.k,headers={'Range':f'bytes={a}-{b-1}'},timeout=120)
      if r.status_code==206:return r.content
      time.sleep(1+i)
    raise IOError(r.status_code)
  def read(s,n=-1):
    if n<0:n=s.n-s.p
    n=min(n,s.n-s.p); a,b=s.p,s.p+n; s.p=b
    if n<=0:return b''
    T=max(0,s.n-(1<<20))
    if a>=T:
      if s.tail is None:s.tail=s.get(T,s.n)
      return s.tail[a-T:b-T]
    return s.get(a,b)
fs=[f for f in ls(R+theme+'/') if f[1]>0]; print(len(fs),'files',flush=True)
def one(f):
  p=pq.ParquetFile(F(*f)); md=p.metadata; names=[md.schema.column(i).path for i in range(md.num_columns)]
  ix={n:names.index('bbox.'+n) for n in('xmin','xmax','ymin','ymax')}; g=[]
  for i in range(md.num_row_groups):
    rg=md.row_group(i); st=lambda n:rg.column(ix[n]).statistics
    if st('xmin').min<=box[2] and st('xmax').max>=box[0] and st('ymin').min<=box[3] and st('ymax').max>=box[1]: g.append(i)
  if not g:return None
  t=p.read_row_groups(g); b=t['bbox'].combine_chunks(); import pyarrow.compute as pc
  m=pc.and_(pc.and_(pc.less_equal(b.field('xmin'),box[2]),pc.greater_equal(b.field('xmax'),box[0])),pc.and_(pc.less_equal(b.field('ymin'),box[3]),pc.greater_equal(b.field('ymax'),box[1])))
  t=t.filter(m); return t if t.num_rows else None
with cf.ThreadPoolExecutor(12) as ex: T=[t for t in ex.map(one,fs) if t is not None]
t=pa.concat_tables(T,promote_options='permissive'); pq.write_table(t,out); print(t.num_rows,t.schema.names)
