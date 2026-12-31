# the colour of the ground from the photos: 50 m cells around Bend, 250 m from Sentinel-2 beyond; open ground, whole colour and tree cover apart
import sys;sys.path.insert(0,'/home/claude/work/src')
import numpy as np,glob,re
from geo import *; from scipy import ndimage as nd
W='/home/claude/work/'; UX,UY,NX,NY=590000,4856000,2560,1760   # 25 m cells, UTM
FX,FN,FW,FH=-15.36,14.72,2048,1408                              # 25 m cells: west edge, north edge
def mosaic():
  A={k:np.zeros((NY,NX,5),'f4') for k in('ground','tree','mean')}; cov=np.full((NY,NX),np.nan,'f4')
  for f in glob.glob(W+'ph/*.npz'):
    x,y=map(int,re.findall(r'(\d{6})_(\d{7})',f)[0]); i,j=(x-UX)//25,(y-UY)//25
    if not(0<=i<NX and 0<=j<NY): continue
    try: d=np.load(f)
    except Exception: continue
    k=1 if int(d['s'])==1 else 4
    for q in A: A[q][j:j+40,i:i+40]=d[q]*k
    cov[j:j+40,i:i+40]=np.where(d['mean'][...,4]>0,d['cover'],np.nan)
  return A,cov
def fine_xy():
  x=FX+(np.arange(FW)+.5)*.025; n=FN-(np.arange(FH)+.5)*.025; X,N=np.meshgrid(x,n); lo,la=loc2ll(X,N); return X,N,*T.transform(lo,la)
def samp(a,E,Nn,o=1):  # mosaic (south first) at UTM points
  a=np.nan_to_num(a); j=(Nn-UY)/25-.5; i=(E-UX)/25-.5
  return nd.map_coordinates(a,[j,i],order=o,mode='nearest')
def s2(X,N,f='s2_7.npy'):
  a=np.load(W+'g/'+f).astype('f4')/1e4; r=(43000-N*1000)/40-.5; c=(X*1000+63000)/40-.5; ok=np.isin((a[4]*1e4).round(),(2,4,5,6,7,11))
  return np.stack([nd.map_coordinates(b,[r,c],order=1,mode='nearest') for b in a[:4]],-1),nd.map_coordinates(ok.astype('f4'),[r,c],order=1,mode='nearest')>.9
def smooth(v,w,s):
  a=nd.gaussian_filter(v*w,s); b=nd.gaussian_filter(w.astype('f4'),s); return a/np.maximum(b,1e-6),b
def build():
  A,cov=mosaic(); X,N,E,Nn=fine_xy(); S,ok=s2(X,N)
  R={}
  for q in A:
    c=samp(A[q][...,4],E,Nn); R[q]=np.stack([samp(A[q][...,z],E,Nn)/np.maximum(c,1e-6) for z in range(3)],-1); R[q+'n']=c
  C=samp(cov,E,Nn); have=R['meann']>120
  return dict(X=X,N=N,S=S,ok=ok,C=C,have=have,**R)
if __name__=='__main__':
  D=build(); np.savez(W+'g/fine.npz',**D); h=D['have']&D['ok']; print('covered',D['have'].mean(),h.sum())
  for z in range(3):
    a,b=np.log(np.maximum(D['mean'][h][:,z],1e-3)),np.log(np.maximum(D['S'][h][:,z],1e-3)); p=np.polyfit(a,b,1); print('RGB'[z],'slope',p.round(3),'corr',np.corrcoef(a,b)[0,1].round(3),'S2 mean',D['S'][h][:,z].mean().round(4),'photo',D['mean'][h][:,z].mean().round(4))
