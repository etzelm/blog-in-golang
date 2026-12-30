# the measured trees as a progressive pyramid: the tallest tree of every 80 m cell first, then of every 40, 20, 10 and 5 m cell
import sys;sys.path.insert(0,'/home/claude/work/src')
import numpy as np,numba as nb
from rc import Enc
X0,N0=-15.36,-20.48; UW,UH=20480,16384   # 2.5 m units: 51.2 x 40.96 km
CTX=2048
C_OCC,C_H,C_KIND,C_WIDE,C_COV=0,64,64+8*64+0,0,0
C_KIND=64+16*64; C_WIDE=C_KIND+16; C_COV=C_WIDE+5*3*4; CN=C_COV+5*16
@nb.njit
def levels(ix,iy,h):
  o=np.argsort(-h); lev=np.full(len(h),-1,nb.int8)
  occ=[np.zeros((UH>>k,UW>>k),nb.uint8) for k in range(1,6)]
  # tallest first: a tree takes the coarsest cell that has no tree yet; every finer cell it stands in is taken too
  for i in o:
    for l in range(4,-1,-1):
      if not occ[l][iy[i]>>(l+1),ix[i]>>(l+1)]:
        lev[i]=l
        for m in range(l,-1,-1): occ[m][iy[i]>>(m+1),ix[i]>>(m+1)]=1
        break
  return lev
@nb.njit
def grids(ix,iy,lev):
  # per level: index+1 of the tree that stands for the cell (tallest in it)
  g=[np.zeros((UH>>k,UW>>k),nb.int32) for k in range(1,6)]
  for i in range(len(ix)):
    if lev[i]<0: continue
    for m in range(lev[i],-1,-1): g[m][iy[i]>>(m+1),ix[i]>>(m+1)]=i+1
  return g
@nb.njit
def cover(ix,iy,area,k):
  c=np.zeros((UH>>k,UW>>k),nb.float32)
  for i in range(len(ix)): c[iy[i]>>k,ix[i]>>k]+=area[i]
  s=(2.5*(1<<k))**2
  return c/s
def hb(h): return max(0,min(15,(h-3)//3))
hbn=nb.njit(lambda h:max(0,min(15,(h-3)//3)))
@nb.njit
def tree(e,l,i,ph,pk,ix,iy,h,kind,wide,cov,x0,y0):
  # position in the cell, height (m, not above the parent cell's tree), kind, crown width class, cover of the cell
  e.raw((ix[i]-x0)*(1<<(l+1))+(iy[i]-y0),2*(l+1))
  e.tree(C_H+hbn(ph)*64,h[i],6); e.tree(C_KIND+pk*4,kind[i],2); e.tree(C_WIDE+(l*3+kind[i])*4,wide[i],2)
  if l>=2: e.tree(C_COV+l*16,cov[l][iy[i]>>(l+1),ix[i]>>(l+1)],3)
@nb.njit
def block(e,l,bx,by,n,g,cov,ix,iy,h,kind,wide):
  # n cells of level l a side, from cell (bx,by); parents row by row
  G=g[l]
  if l==4:
    for y in range(by,by+n):
      for x in range(bx,bx+n):
        i=G[y,x]-1; a=(G[y,x-1]>0 if x>bx else False)+(G[y-1,x]>0 if y>by else False); e.bit(C_OCC+l*3+a,i>=0)
        if i>=0: tree(e,l,i,63,3,ix,iy,h,kind,wide,cov,x<<(l+1),y<<(l+1))
    return
  P=g[l+1]
  for y in range(by>>1,(by+n)>>1):
    for x in range(bx>>1,(bx+n)>>1):
      p=P[y,x]-1
      if p<0: continue
      a=0
      for q in range(4):
        X,Y=2*x+(q&1),2*y+(q>>1); i=G[Y,X]-1
        if i==p: a+=1; continue
        e.bit(C_OCC+l*3+min(a,2)+16*(1+min(2,h[p]//10)) ,i>=0)
        if i>=0: a+=1; tree(e,l,i,h[p],kind[p],ix,iy,h,kind,wide,cov,X<<(l+1),Y<<(l+1))
