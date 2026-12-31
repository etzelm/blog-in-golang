# forest.bin for the whole scene: every tree down to the cell size that some view of the page can show; finer ones stay out of the file
import sys;sys.path.insert(0,'/home/claude/work/src')
from pack import *; import json,math
W='/home/claude/work/'
CAMS=[tuple(c) for c in json.load(open(W+(sys.argv[1] if len(sys.argv)>1 else 'cams.json')))]   # x,n,alt km (scene, stretched), look x,n, hfov
def need(px=2560,area=6):
  # per 1.28 km tile: the finest cell (km) any camera asks for on a screen px wide
  X=X0+(np.arange(40)+.5)*1.28; N=N0+(np.arange(32)+.5)*1.28; XX,NN=np.meshgrid(X,N); out=np.full(XX.shape,9.)
  for x,n,alt,lx,ln,f,*w in CAMS:   # w: a lookout, drawn less often and mostly at night, is packed for a smaller screen
    d=np.hypot(XX-x,NN-n); near=np.maximum(.3,d-.9); az=np.degrees(np.arctan2(XX-x,NN-n)-math.atan2(lx-x,ln-n)); az=np.abs((az+180)%360-180); vis=(az<f/2+15)|(d<2.5)
    k=(w[0] if w else px)/2/math.tan(math.radians(f/2)); up=max(.25,alt-1.1*1.25); s=np.maximum(.06,up/np.hypot(d,up)); size=np.sqrt(area/s)*near/k; tr=.018*k/near; size=np.where(vis&(tr>.9),size,9); out=np.minimum(out,size)
  return out
if __name__=='__main__':
  a=np.load(W+'all.npy'); x,n,h,ar,kind=a[:,0],a[:,1],a[:,2],a[:,3],a[:,4].astype('i8')
  # nothing grows above the tree line here: what the scan calls a tree there is rock or the edge of a flight line
  z=np.load(W+'g/dem50.npy'); zt=z[((14.72-n)/.05).astype(int).clip(0,z.shape[0]-1),((x+15.36)/.05).astype(int).clip(0,z.shape[1]-1)]; q=zt<2450; print('above the tree line',(~q).sum())
  # nor in the water: those are bridges, docks and boats
  import pickle,shapely; w=pickle.load(open(W+'g/wet.pkl','rb')); shapely.prepare(w); b=np.zeros(len(x),bool)
  for i in range(0,len(x),2000000): b[i:i+2000000]=shapely.contains_xy(w,x[i:i+2000000].astype('f8')*1000,n[i:i+2000000].astype('f8')*1000)
  print('in the water',(b&q).sum()); q&=~b; np.save(W+'keep.npy',q); x,n,h,ar,kind=x[q],n[q],h[q],ar[q],kind[q]
  nd_=need(); i=((x-X0)/1.28).astype(int).clip(0,39); j=((n-N0)/1.28).astype(int).clip(0,31)
  k=(h>=3)&(x>=X0)&(x<X0+UW/400)&(n>=N0)&(n<N0+UH/400); x,n,h,ar,kind,i,j=[v[k] for v in(x,n,h,ar,kind,i,j)]
  ix=((x-X0)*400).astype('i8');iy=((n-N0)*400).astype('i8'); lev=levels(ix,iy,h); cell=.005*2.0**lev; m=nd_[j,i]; keep=(lev>=0)&(cell*1.25>=np.minimum(m,.08)); print('trees',len(x),'one to a 5 m cell',(lev>=0).sum(),'kept for the views',keep.sum(),[int((keep&(lev==l)).sum()) for l in range(5)])
  o,s,q=pack(x[keep],n[keep],h[keep],ar[keep],kind[keep],(x,n,ar)); print(s); open(W+(sys.argv[2] if len(sys.argv)>2 else 't/forest.bin'),'wb').write(o)
