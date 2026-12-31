import json,sys; sys.path.insert(0,'/home/claude/work/src')
from s2get import *
from concurrent.futures import ThreadPoolExecutor
out=np.zeros((5,h,w),'u2')
J={t:json.load(open(W+f's2_{t}.json')) for t in ('10TFP','10TEP','10TFQ','10TEQ')}
L=[('10TFP',J['10TFP']['7'][0]),('10TEP',J['10TEP']['8'][0]),('10TFP',J['10TFP']['7'][2]),('10TFP',J['10TFP']['9'][0]),('10TEP',J['10TEP']['9'][0]),('10TFQ',J['10TFQ']['8'][0]),('10TFQ',J['10TFQ']['9'][0]),('10TEQ',J['10TEQ']['8'][0]),('10TEQ',J['10TEQ']['9'][1])]
for t,s in L: print(t,s[0],s[1],s[-1][11:16])
def one(a):
  with ThreadPoolExecutor(5) as ex: return np.stack(list(ex.map(lambda b:get(a[1],b),('B04','B03','B02','B08','SCL'))))
with ThreadPoolExecutor(6) as ex: R=list(ex.map(one,L))
for l,a in zip(L,R):
  bad=np.isin(a[4],(3,8,9,10,11))|(a[2]>1500)&(a[2]>.8*a[0]); b=(out[0]>0)&(a[0]>0)&~bad&np.isin(out[4],(4,5,7))
  if b.sum()>20000:
    g=[np.median(out[z][b]/a[z][b].astype('f4')) for z in range(4)]; print(l[1][1],np.round(g,2)); a[:4]=np.clip(a[:4]*np.array(g)[:,None,None],1,20000).astype('u2')*(a[0]>0)
  k=(out[0]==0)&(a[0]>0)&~bad; out[:,k]=a[:,k]
for l,a in zip(L,R): k=(out[0]==0)&(a[0]>0); out[:,k]=a[:,k]
print('missing',(out[0]==0).mean()); np.save(W+'g/s2_aug.npy',out)
