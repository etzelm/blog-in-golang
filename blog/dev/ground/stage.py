# the measured trees and the photo's crowns as two flat files, small enough to work on
import sys;sys.path.insert(0,'/home/claude/work/src')
import numpy as np,glob,re; from geo import *
W='/home/claude/work/'
F=sorted(glob.glob(W+'fin/*.npz')); n=[np.load(f)['t'].shape[0] for f in F]; T_=np.zeros((sum(n),8),'f4'); i=0; C=[]
for f in F:
  d=np.load(f); t=d['t']; k=len(t)
  if k: lo,la=Ti.transform(t[:,0],t[:,1]); x,y=ll2loc(lo,la); T_[i:i+k]=np.column_stack([x,y,t[:,2:5],d['ev'],d['roof'],np.full(k,d['s'])]); i+=k
  c=d['cr']
  if len(c): lo,la=Ti.transform(c[:,0],c[:,1]); x,y=ll2loc(lo,la); C.append(np.column_stack([x,y,c[:,2:26],d['mt'],d['gap'],np.full(len(c),d['s'])]).astype('f4'))
np.save(W+'st_t.npy',T_); C=np.concatenate(C); np.save(W+'st_c.npy',C); print(T_.shape,C.shape)
