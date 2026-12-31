# the photo classifier again, on labels moved to where the photo shows the crowns: photos lean (a 20 m tree by several metres), so each 100 m patch of laser crowns is first shifted onto the photo
import sys;sys.path.insert(0,'/home/claude/work/src')
from clf1 import *; import fastgb
from sklearn.ensemble import HistGradientBoostingClassifier as H
def mask(ch,s):
  k=2*s; n=ch.shape[0]//k; b=ch[:n*k,:n*k].reshape(n,k,n,k); return np.isnan(b).any((1,3)),(np.nan_to_num(b)>2.5).mean((1,3))
def align(m,v,R):
  # normalised correlation of crown share m (inner part) with v over shifts
  n=m.shape[0]; a=m[R:n-R,R:n-R]; a=(a-a.mean())/(a.std()+1e-6); best=(-9,0,0); G=np.zeros((2*R+1,2*R+1))
  for dj in range(-R,R+1):
    for di in range(-R,R+1):
      b=v[R+dj:n-R+dj,R+di:n-R+di]; G[dj+R,di+R]=(a*(b-b.mean())).mean()/(b.std()+1e-6)
  j,i=np.unravel_index(G.argmax(),G.shape); return G.max(),j-R,i-R
def idx(p): 
  Rr,N,L=p[...,0],p[...,3],p[...,:3].mean(2); nv=nd.uniform_filter((N-Rr)/(N+Rr+1),3); l=nd.uniform_filter(L,3); return nv/(nv.std()+1e-6)-.6*l/(l.std()+1e-6)
def feat3(p,s):
  # contrast against the 80 m around, in units of its own spread, so that every flight reads alike
  F=feat(p,s); L=p[...,:3].mean(2); nv=(p[...,3]-p[...,0])/(p[...,3]+p[...,0]+1); W=81//s
  def z(v):
    m=nd.uniform_filter(v,W); return m,np.sqrt(np.maximum(nd.uniform_filter(v*v,W)-m*m,1e-6))
  ml,sl=z(L.astype('f8')); mn,sn=z(nv.astype('f8')); G=[(nd.uniform_filter(L,3)-ml)/(sl+3),(nd.uniform_filter(nv,3)-mn)/(sn+.01),sl,sn,mn]
  return np.dstack([F]+G).astype('f4')
def samp(a):
  (x0,y0),s=a; t=Tiles(); ch,_=t.get(x0,y0,1000)
  if np.isnan(ch).mean()>.3: return None
  n=1000//s; p,h=photo(x0,y0,n,s)
  if h.mean()<.98: return None
  bad,c=mask(ch,s); F=feat3(p,s); R=8//s; w=100//s; r=np.random.default_rng(x0+y0); X=[];Y=[];info=[]; I=idx(p)
  for J in range(0,n-w+1,w):
    for K in range(0,n-w+1,w):
      S=(slice(J,J+w),slice(K,K+w)); m=c[S]
      if bad[S].any(): continue
      cv=m.mean(); q=slice(R,w-R)
      if cv<.004: g,dj,di=1,0,0
      elif cv<.04 or cv>.8: continue
      else:
        g,dj,di=align(m,I[S],R)
        info.append((cv,g,dj*s,di*s))
        if g<.5 or max(abs(dj),abs(di))==R: continue
      y=(m[q,q]>=.5); f=F[S][R+dj:w-R+dj,R+di:w-R+di]; k=r.choice(y.size,min(y.size,400 if cv>.004 else 120),replace=False); X.append(f.reshape(-1,f.shape[2])[k].astype('f4')); Y.append(y.ravel()[k])
  return (np.concatenate(X),np.concatenate(Y),np.array(info),x0//2000*7+y0//2000) if X else None
if __name__=='__main__':
  s=int(sys.argv[1]); T=Tiles(); r=np.random.default_rng(9); Q=set()
  for _,f,x,y,w,h in T.t:
    X,Y=int(round(x/1000))*1000,int(round(y/1000))*1000
    if s==1 and X>612000 and 4866000<=Y<4892000 or s==2 and X<612000: Q.add((X,Y))
  Q=sorted(Q); Q=[Q[i] for i in r.choice(len(Q),min(len(Q),int(sys.argv[2])),replace=False)]
  with Pool(2) as p: S=[v for v in p.map(samp,[(q,s) for q in Q],2) if v]
  I=np.concatenate([v[2] for v in S if len(v[2])]); ok=I[:,1]>=.5; print('patches',len(I),'aligned',ok.mean().round(2),'fit',np.percentile(I[:,1],[10,50,90]).round(2),'shift m',np.percentile(np.hypot(I[ok,2],I[ok,3]),[10,50,90]).round(1))
  X=np.concatenate([v[0] for v in S]);y=np.concatenate([v[1] for v in S]); g=np.concatenate([np.full(len(v[1]),v[3]) for v in S]); u=np.unique(g); te=np.isin(g,np.random.default_rng(2).permutation(u)[:max(2,len(u)//5)]); print(X.shape,y.mean().round(3),te.mean().round(2),flush=True)
  m=H(max_iter=60,learning_rate=.2,max_leaf_nodes=31,min_samples_leaf=100,l2_regularization=1).fit(X[~te],y[~te]); p=m.predict_proba(X[te])[:,1]; q=p>.5
  print('held out: agree',(q==y[te]).mean().round(3),'cover photo',q.mean().round(3),'laser',y[te].mean().round(3),'recall',((q&y[te]).sum()/y[te].sum()).round(3),'precision',((q&y[te]).sum()/max(1,q.sum())).round(3),flush=True)
  for w in np.unique(g[te]): k=g[te]==w; print('   window',w,k.sum(),'laser',y[te][k].mean().round(2),'photo',q[k].mean().round(2),'agree',(q[k]==y[te][k]).mean().round(2))
  pickle.dump(m,open(f'/home/claude/work/clf3_{s}.pkl','wb'))
