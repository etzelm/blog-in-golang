# puts the measured trees together: drops roofs and what is gone, fills the scan's gap from the photos, tells the kinds apart -> all.npy (x,n km, h m, crown m2, kind, source)
import sys;sys.path.insert(0,'/home/claude/work/src')
import numpy as np,json,rasterio
from scipy.spatial import cKDTree; from scipy import ndimage as nd
from geo import *; from kinds import *
from sklearn.ensemble import HistGradientBoostingClassifier as HC,HistGradientBoostingRegressor as HR
W='/home/claude/work/'
def at(M,x,n):
  S=np.zeros((len(x),3),'f4');z=np.zeros(len(x),'f4')
  for i in range(0,len(x),3000000): s=slice(i,i+3000000); lo,la=loc2ll(x[s].astype('f8'),n[s].astype('f8')); S[s],z[s]=M.at(lo,la,x[s],n[s])
  return S,z
def bare(M):
  # young lava, cinder, scree and the tree line: the few trees there are hard to see in a photo
  e=rasterio.open(W+'raw/records/evt.tif'); a=e.read(1); j,i=np.mgrid[0:704,0:1024]; lo,la=loc2ll(-15.36+(i+.5)*.05,14.72-(j+.5)*.05); c,r=~e.transform*(lo,la); v=a[r.astype(int).clip(0,a.shape[0]-1),c.astype(int).clip(0,a.shape[1]-1)]; m=np.isin(v.astype('i4')&65535,[9160,7173,9033,7734,9016,7733,7067,7069,9018])
  return nd.uniform_filter(m.astype('f4'),5)>.25,M.z
def leaves(t,D,M):
  # a tree the 2024 photo does not show. The photo reader misses one crown in seven where nothing happened: there a tree goes only where most of its neighbours went too
  h,ev=t[:,2],t[:,5]; lost=(ev<.3)&(h>=4)|(ev<.15)&(h<4)
  r=((14.72-t[:,1])/.05).astype(int);c=((t[:,0]+15.36)/.05).astype(int); q=(r>=0)&(r<704)&(c>=0)&(c<1024); r=r.clip(0,703);c=c.clip(0,1023); k=q&(h>=5)&~np.isnan(ev)
  f=lambda w:nd.uniform_filter(np.bincount(r[w]*1024+c[w],minlength=704*1024).reshape(704,1024).astype('f8'),3); share=(f(k&lost)+.15*.1)/(f(k)+.1); d=D[(2*r+((14.72-t[:,1])/.025).astype(int)%2).clip(0,1407),(2*c+((t[:,0]+15.36)/.025).astype(int)%2).clip(0,2047)]*q
  np.save(W+'g/share.npy',share.astype('f4')); s=share[r,c]; b,z=bare(M); from scipy.ndimage import zoom; zz=np.asarray(z,'f4'); zz=zz if zz.shape==(704,1024) else zoom(zz,(704/zz.shape[0],1024/zz.shape[1]),order=1); hard=(b|(zz>1900))[r,c]; return lost&((d>0)|(s>.45)&~hard),d,share
def main():
  t=np.load(W+'st_t.npy'); M=Maps(); rng=np.random.default_rng(0); st={}; h,ar=t[:,2],t[:,3]; roof=t[:,6]>0
  pole=(h>7)&(ar<2.0); g,d,share=leaves(t,np.load(W+'g/dist.npy'),M); gone=g&~roof&~pole; keep=~(roof|pole|gone)
  st.update(found=len(t),roofs=int(roof.sum()),poles=int(pole.sum()),gone=int(gone.sum()),gone_burnt=int((gone&(d==1)).sum()),gone_logged=int((gone&(d==2)).sum()),gone_elsewhere=int((gone&(d==0)).sum())); print(st)
  np.save(W+'gone.npy',t[gone][:,:4]); t=t[keep]; del h,ar,roof,pole,g,d,gone,keep
  c=np.load(W+'st_c.npy'); cS,cz=at(M,c[:,0],c[:,1]); gap=c[:,28]>0; mt,ok,s_=c[:,26],c[:,27],c[:,29]; learn=(~gap)&(ok>0); X=np.column_stack([c[:,2:26],cz]).astype('f4'); out=[]
  blk=(c[:,0]//3*7919+c[:,1]//3).astype('i8')
  for s in(1,2):
    q=s_==s; L=np.flatnonzero(q&learn); G=np.flatnonzero(q&gap)
    te=blk[L]%5==0; tr=L[~te]; tr=rng.choice(tr,min(len(tr),400000),replace=False); y=mt>2.5
    A=HC(max_iter=150,learning_rate=.1).fit(X[tr],y[tr]); r2=tr[y[tr]]; B=HR(max_iter=200,learning_rate=.08).fit(X[r2],mt[r2]); e=L[te]; p=A.predict_proba(X[e])[:,1]; o=B.predict(X[e]); yy=y[e]
    cut=np.quantile(p,1-yy.mean()); hs=mt[e][yy]; sd=hs.std()/o[yy].std(); st[f'photo{s}']=dict(crowns=len(e),on_tree=float(yy.mean()),precision=float(yy[p>cut].mean()),height_r=float(np.corrcoef(o[yy],hs)[0,1]),height_mae=float(np.abs(o[yy]-hs).mean())); print(s,st[f'photo{s}'])
    # a crown in the photo is often several trees side by side: how many, learnt where the laser saw them too
    near=cKDTree(c[q][:,:2]); bx=t[:,:2]; own=np.zeros(q.sum()); U=rng.choice(len(bx),min(len(bx),9000000),replace=False) if s==1 else np.arange(len(bx))
    up=len(bx)/len(U); qi=np.flatnonzero(q); inn=np.zeros(len(U),bool); cs=set(map(tuple,np.unique((c[q&learn][:,:2]//.25).astype(int),axis=0))); key=(bx[U]//.25).astype(int); K0=np.zeros((400,400),bool)
    for u,v in cs: K0[u+100,v+100]=1
    inn=K0[(key[:,0]+100).clip(0,399),(key[:,1]+100).clip(0,399)]; dd,ii=near.query(bx[U][inn],distance_upper_bound=.009,workers=4); own=np.bincount(ii[ii<q.sum()],minlength=q.sum())*up; N=np.zeros(len(c),'f4'); N[qi]=own
    Cn=HR(max_iter=200,learning_rate=.08,loss='poisson').fit(X[tr],N[tr]); ne=Cn.predict(X[e]); print('trees to a crown',N[e].mean().round(2),'told',ne.mean().round(2),'missed by the crowns',round(float(1-(ii<q.sum()).mean()),3)); st[f'photo{s}']['to_a_crown']=float(N[e].mean())
    if len(G):
      og=B.predict(X[G]); og=np.clip(o[yy].mean()+(og-o[yy].mean())*min(sd,1.6),2.5,45); ng=Cn.predict(X[G])*len(t)/len(t)/(1-(1-(ii<q.sum()).mean())); k=(ng+rng.random(len(ng))).astype(int); w=np.repeat(np.arange(len(G)),k); first=np.r_[True,w[1:]!=w[:-1]]; R=np.sqrt(c[G][w,2]/np.pi)/1000; an=rng.random(len(w))*2*np.pi; ra=np.where(first,0,.95*np.sqrt(rng.random(len(w)))*R)
      ht=np.where(first,og[w],og[w]*rng.beta(3,1.6,len(w))).clip(2.5,45); out.append(np.column_stack([c[G][w,0]+ra*np.cos(an),c[G][w,1]+ra*np.sin(an),ht,np.clip(c[G][w,2]*.75/k[w]*np.where(first,1.3,.8),3,80)]).astype('f4'))
  p=np.concatenate(out); st['gap']=len(p); print('gap',len(p)); del c,X,cS,cz
  # kinds: the shape model learns where map and height agree
  S,z=at(M,t[:,0],t[:,1]); h,ar,mean=t[:,2],t[:,3],t[:,4]; U=rng.choice(len(t),4000000,replace=False); P=prior(S[U],z[U]); P/=P.sum(1,keepdims=True); lab=P.argmax(1); ok=(P.max(1)>.93)&(h[U]>4)&(ar[U]>3)
  I=np.concatenate([(lambda J:rng.choice(J,min(len(J),60000),replace=False))(np.flatnonzero(ok&(lab==k))) for k in range(3)]); print('sure places',np.bincount(lab[I]))
  Q=HC(max_iter=80).fit(shape(h[U[I]],ar[U[I]],mean[U[I]]),lab[I]); pS,pz=at(M,p[:,0],p[:,1]); a=np.zeros((len(t)+len(p),6),'f4'); a[:len(t),:4]=t[:,:4]; a[len(t):,:4]=p; a[len(t):,5]=1
  for i in range(0,len(t),1000000): j=slice(i,min(len(t),i+1000000)); a[j,4]=kinds(Q,h[j],ar[j],mean[j],S[j],z[j])[0]
  a[len(t):,4]=prior(pS,pz).argmax(1)   # a photo gives no crown shape: map and height alone
  # kinds here: 0 juniper, 1 ponderosa, 2 conifer in kinds.py -> 0 ponderosa, 1 juniper, 2 conifer in the file
  a[:,4]=np.array([1,0,2])[a[:,4].astype(int)]; np.save(W+'all.npy',a); k=np.bincount(a[:,4].astype(int)); st.update(all=len(a),kinds=k.tolist()); print('all trees',len(a),'kinds',k,'height',np.percentile(a[::7,2],[5,25,50,75,95]).round(1)); json.dump(st,open(W+'asm.json','w'))
if __name__=='__main__': main()
