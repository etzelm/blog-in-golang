import numpy as np,glob,re,os
T='/home/claude/work/tiles/'
RANK={'8896':0,'1452':1,'1455':2,'1454':3,'8397':4}
class Tiles:
  def __init__(s):
    s.t=[]; ix=T+'../tileix.npy'
    known=dict(np.load(ix,allow_pickle=True).item()) if os.path.exists(ix) else {}
    for f in [g for g in glob.glob(T+'*.npz') if '.part' not in g]:
      if f not in known:
        try:
          d=np.load(f); known[f]=(float(d['x0']),float(d['y0']),*d['dtm'].shape[::-1])
        except Exception: continue
      s.t.append((RANK[os.path.basename(f).split('_')[0]],f,*known[f]))
    tmp=ix+str(os.getpid())+'.npy'; np.save(tmp,known,allow_pickle=True); os.replace(tmp,ix); s.t.sort(); s.c={}
  def d(s,f):
    if f not in s.c:
      if len(s.c)>14: s.c.pop(next(iter(s.c)))
      z=np.load(f); s.c[f]={k:z[k] for k in('chm','dtm','base','inten')}|{'dz':float(z['dz'])}
    return s.c[f]
  # window [x0,x0+size) of `what`, south row first; nan where no scan
  def get(s,x0,y0,size,what='chm'):
    g=.5 if what=='chm' else 2.; n=int(size/g); out=np.full((n,n),np.nan,'f4'); src=np.full((n,n),255,'u1')
    for r,f,tx,ty,w,h in s.t:
      if tx>=x0+size or tx+w*2<=x0 or ty>=y0+size or ty+h*2<=y0: continue
      D=s.d(f); a=D[what]; i0,j0=int(round((tx-x0)/g)),int(round((ty-y0)/g))
      I0,J0=max(i0,0),max(j0,0); I1,J1=min(i0+a.shape[1],n),min(j0+a.shape[0],n)
      if I1<=I0 or J1<=J0: continue
      p=a[J0-j0:J1-j0,I0-i0:I1-i0]
      if what=='chm': v=np.where(p==255,np.nan,p/5.)
      elif what=='dtm': v=np.where(p<=-9000,np.nan,p*D['dz'])
      else:
        cv=D['dtm'][J0-j0:J1-j0,I0-i0:I1-i0]>-9000; v=np.where(cv,p/5. if what=='base' else p,np.nan)
      o=out[J0:J1,I0:I1]; m=np.isnan(o)&~np.isnan(v); o[m]=v[m]; src[J0:J1,I0:I1][m]=r
    return out,src
