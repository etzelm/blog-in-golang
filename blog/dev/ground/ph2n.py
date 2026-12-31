# the same steps as ph2.R (lidR lmf and silva2016), compiled, because lidR takes 16 s a square kilometre; checked against lidR's own output (chk mode)
import sys,os,time;sys.path.insert(0,'/home/claude/work/src')
import numpy as np,numba as nb,pandas as pd
from scipy import ndimage as nd
from win import *; from geo import *
W='/home/claude/work/'
@nb.njit(cache=True)
def lmf(s,hmin):
  H,WD=s.shape; out=[]; on=np.zeros((H,WD),nb.uint8)
  for j in range(H):
    for i in range(WD):
      z=s[j,i]
      if z<hmin: continue
      w=1.4+.16*z if z<8 else 1.6+.135*z
      r=min(8.5,max(2.2,w))/2; R=int(r*2); r2=(r*2)**2; ok=True
      # nearest rings first: most cells fail at once
      for q in range(1,R+1):
        for dj in range(-q,q+1):
          b=j+dj
          if b<0 or b>=H: continue
          st=1 if abs(dj)==q else 2*q
          for di in range(-q,q+1,st):
            a=i+di
            if a<0 or a>=WD or di*di+dj*dj>r2: continue
            v=s[b,a]
            if v>z or (v==z and on[b,a]): ok=False;break
          if not ok: break
        if not ok: break
      if ok: on[j,i]=1; out.append((j,i))
  return out
@nb.njit(cache=True)
def crowns(s,lab,d2,n,mcf,ex):
  hm=np.zeros(n); A=np.zeros(n,nb.int64); M=np.zeros(n); H,WD=s.shape
  for j in range(H):
    for i in range(WD):
      k=lab[j,i]
      if s[j,i]>hm[k]: hm[k]=s[j,i]
  for j in range(H):
    for i in range(WD):
      k=lab[j,i]; z=s[j,i]
      if z>=ex*hm[k] and d2[j,i]*.25<=(mcf*hm[k])**2: A[k]+=1; M[k]+=z
  return A,M
KER=np.array([1,2,1,2,6,2,1,2,1],'f8').reshape(3,3)/18
def trees(c,x0,y0):
  # c: heights, south row first, 1,030 m from (x0-15, y0-15)
  c=np.nan_to_num(c)[::-1].astype('f8'); s=nd.correlate(c,KER,mode='constant'); t=np.array(lmf(s,2.2),'i8').reshape(-1,2)
  if not len(t): return np.zeros((0,5))
  m=np.ones(s.shape,bool); m[t[:,0],t[:,1]]=0; ix=nd.distance_transform_edt(m,return_distances=False,return_indices=True); id_=np.zeros(s.shape,'i4'); id_[t[:,0],t[:,1]]=np.arange(len(t)); lab=id_[ix[0],ix[1]]
  jj,ii=np.ogrid[0:s.shape[0],0:s.shape[1]]; d2=(ix[0]-jj)**2+(ix[1]-ii)**2; A,M=crowns(s,lab,d2,len(t),.45,.35)
  h=nd.maximum_filter(c,3)[t[:,0],t[:,1]]; n=c.shape[0]
  return np.column_stack([np.round(x0-15+(t[:,1]+.5)*.5,1),np.round(y0+1015-(t[:,0]+.5)*.5,1),np.round(h,1),A*.25,np.round(M/np.maximum(A,1),2)])
TT=None
def cell(a):
  global TT
  x0,y0=a; o=f'{W}trees/{x0}_{y0}.csv'
  if os.path.exists(o): return a,-1
  if TT is None: TT=Tiles()
  c,_=TT.get(x0-15,y0-15,1030)
  r=np.zeros((0,5)) if np.isnan(c).all() else trees(c,x0,y0); pd.DataFrame(r,columns=['x','y','h','area','mean']).to_csv(o+'.tmp',index=False); os.replace(o+'.tmp',o); return a,len(r)
if __name__=='__main__':
  if sys.argv[1]=='chk':
    import glob; t=Tiles(); F=sorted(glob.glob(W+'trees/*.csv')); F=[f for f in F if os.path.getsize(f)>50000][::max(1,len(F)//6)]
    for f in F:
      x0,y0=map(int,os.path.basename(f)[:-4].split('_')); d=pd.read_csv(f).to_numpy(); c,_=t.get(x0-15,y0-15,1030); q=time.time(); r=trees(c,x0,y0); q=time.time()-q
      A={(round(v[0]*4),round(v[1]*4)):v for v in d}; B={(round(v[0]*4),round(v[1]*4)):v for v in r}; k=A.keys()&B.keys(); e=np.array([np.abs(A[i]-B[i]) for i in k]); print(x0,y0,'lidR',len(d),'mine',len(r),'same place',len(k),'largest difference (h, area, mean)',e[:,2:].max(0).round(2),'share with any',(e[:,2:]>.02).any(1).mean().round(4),'s',round(q,1),flush=True)
  else:
    RM,P=float(sys.argv[1]),int(sys.argv[2]); from multiprocessing import Pool; C=[]
    for X in range(588000,654000,1000):
      for Y in range(4855000,4899000,1000):
        a,b=ll2loc(*Ti.transform(X+500,Y+500))
        if -14.7<a<36.7 and -21.7<b<14.7:
          d=np.hypot(a-20,(b+2)*1.3)
          if d<RM and not os.path.exists(f'{W}trees/{X}_{Y}.csv'): C.append((d,X,Y))
    C=[c[1:] for c in sorted(C)]; print(len(C),flush=True)
    with Pool(P) as p:
      for r in p.imap(cell,C): print(*r,flush=True)
