# the photo pass, one UTM kilometre at a time: is each measured tree still there, which crowns does the photo show, what colour is the open ground
import sys;sys.path.insert(0,'/home/claude/work/src')
import os,pickle,numpy as np
os.environ['OMP_NUM_THREADS']='1'
from clf1 import *; from clf3 import feat3; import fastgb
from skimage.feature import peak_local_max; from skimage.segmentation import watershed
lin=lambda b:np.where(b/255<=.04045,b/255/12.92,((b/255+.055)/1.055)**2.4)
MD={}
def cell(c):
  x0,y0=c; o=f'/home/claude/work/ph/{x0}_{y0}.npz'
  if os.path.exists(o): return c,-1
  for s in(1,2):
    n=1000//s; pad=48//s; p,h=photo(x0-pad*s,y0-pad*s,n+2*pad,s)
    if h.mean()>.98: break
  else:
    if h.mean()<.02: return c,-2
  if s not in MD: MD[s]=fastgb.load(pickle.load(open(f'/home/claude/work/clf3_{s}.pkl','rb')))
  F=feat3(p,s); N=n+2*pad; P=fastgb.run(F.reshape(N*N,-1).astype('f4'),*MD[s],True).reshape(N,N); P[~h]=0
  Ps=nd.gaussian_filter(P,1.0/s); L=p[...,:3].mean(2)
  # crowns in the photo
  pk=peak_local_max(Ps,min_distance=max(1,2//s),threshold_abs=.42,exclude_border=False); mk=np.zeros((N,N),'i4'); mk[pk[:,0],pk[:,1]]=np.arange(1,len(pk)+1); ws=watershed(-Ps,mk,mask=Ps>.38)
  ar=np.bincount(ws.ravel(),minlength=len(pk)+1)[1:]*s*s; Lm=nd.mean(L,ws,np.arange(1,len(pk)+1)) if len(pk) else np.zeros(0)
  nv=(p[...,3]-p[...,0])/(p[...,3]+p[...,0]+1); mm=nd.uniform_filter(L,40//s); dark=nd.minimum_filter(nd.uniform_filter(L,3),2*(8//s)+1); cv=nd.uniform_filter(P,60//s); a,b=pk[:,0],pk[:,1]; L3=nd.uniform_filter(L,3)
  cr=np.column_stack([(b+.5-pad)*s+x0,(a+.5-pad)*s+y0,ar,Ps[a,b],L[a,b]-mm[a,b],nv[a,b],(dark-mm)[a,b],cv[a,b],mm[a,b],nv[a,b]-nd.uniform_filter(nv,40//s)[a,b],*[L3[np.clip(a+round(rr/s*np.sin(q*np.pi/4)),0,N-1),np.clip(b+round(rr/s*np.cos(q*np.pi/4)),0,N-1)]-mm[a,b] for rr in(4,8) for q in range(8)]]).astype('f8') if len(pk) else np.zeros((0,26))
  k=(b>=pad)&(b<pad+n)&(a>=pad)&(a<pad+n); cr=cr[k]; S=slice(pad,pad+n)
  # open ground: no crown, no shadow
  Lg=np.where(P<.3,L,0); w=nd.uniform_filter((P<.3).astype('f4'),60//s); lg=nd.uniform_filter(Lg,60//s)/np.maximum(w,.02); g=(P<.3)&(L>.72*lg)&h; S=slice(pad,pad+n); q=25//s if s==1 else 25/2
  jj,ii=np.nonzero(g[S,S]); b=((jj*s)//25)*40+(ii*s)//25; C=lin(p[S,S][jj,ii]); gs=np.stack([np.bincount(b,C[:,z],1600) for z in range(4)]+[np.bincount(b,minlength=1600)],1).reshape(40,40,5)
  t=(P>.75)&h; jj,ii=np.nonzero(t[S,S]); b=((jj*s)//25)*40+(ii*s)//25; C=lin(p[S,S][jj,ii]); ts=np.stack([np.bincount(b,C[:,z],1600) for z in range(4)]+[np.bincount(b,minlength=1600)],1).reshape(40,40,5)
  jj,ii=np.mgrid[0:n,0:n]; b=(((jj*s)//25)*40+(ii*s)//25).ravel(); cov=np.bincount(b,P[S,S].ravel(),1600)/np.maximum(np.bincount(b,h[S,S].ravel(),1600),1)
  al=lin(p[S,S].reshape(-1,4)); mean=np.stack([np.bincount(b,al[:,z],1600) for z in range(4)]+[np.bincount(b,h[S,S].ravel(),1600)],1).reshape(40,40,5)
  np.savez_compressed(o,P=(P[S,S]*255).round().astype('u1')//8*8,have=np.packbits(h[S,S]),cr=cr.astype('f4') if 0 else cr,ground=gs.astype('f4'),tree=ts.astype('f4'),cover=cov.reshape(40,40).astype('f4'),mean=mean.astype('f4'),s=s); return c,len(cr)
if __name__=='__main__':
  from geo import *
  import glob
  C=[]
  for X in range(592000,652000,1000):
    for Y in range(4858000,4898000,1000):
      a,b=ll2loc(*Ti.transform(X+500,Y+500))
      if -15<a<36 and -21<b<14: C.append((np.hypot(a-20,(b+2)*1.3),X,Y))
  C=[c[1:] for c in sorted(C)]
  if len(sys.argv)>2: C=C[:int(sys.argv[2])]
  # wait for the trees of the cell where the laser flew
  with Pool(int(sys.argv[1])) as p:
    for r in p.imap_unordered(cell,C): print(*r,flush=True)
