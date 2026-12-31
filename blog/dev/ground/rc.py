# adaptive binary range coder (LZMA style): encoder and decoder in numba, mirrored in JS
import numpy as np,numba as nb
from numba.experimental import jitclass
spec=[('low',nb.uint64),('rng',nb.uint64),('cache',nb.int64),('cs',nb.int64),('buf',nb.uint8[:]),('n',nb.int64),('p',nb.uint16[:])]
@jitclass(spec)
class Enc:
  def __init__(s,nctx,cap):
    s.low=nb.uint64(0); s.rng=nb.uint64(0xffffffff); s.cache=0; s.cs=1; s.buf=np.zeros(cap,np.uint8); s.n=0; s.p=np.full(nctx,2048,np.uint16)
  def shift(s):
    if s.low<nb.uint64(0xff000000) or s.low>nb.uint64(0xffffffff):
      c=nb.int64(s.low>>nb.uint64(32)); t=s.cache
      while s.cs>0:
        s.buf[s.n]=(t+c)&255; s.n+=1; t=255; s.cs-=1
      s.cache=nb.int64((s.low>>nb.uint64(24))&nb.uint64(255))
    s.cs+=1; s.low=(s.low&nb.uint64(0xffffff))<<nb.uint64(8)
  def bit(s,c,b):
    pr=nb.uint64(s.p[c]); r=(s.rng>>nb.uint64(12))*pr
    if b==0: s.rng=r; s.p[c]+=nb.uint16((4096-pr)>>nb.uint64(5))
    else: s.low+=r; s.rng-=r; s.p[c]-=nb.uint16(pr>>nb.uint64(5))
    while s.rng<nb.uint64(1<<24): s.rng=(s.rng<<nb.uint64(8))&nb.uint64(0xffffffff); s.shift()
  def raw(s,v,k):
    for i in range(k-1,-1,-1):
      s.rng>>=nb.uint64(1)
      if (v>>i)&1: s.low+=s.rng
      while s.rng<nb.uint64(1<<24): s.rng=(s.rng<<nb.uint64(8))&nb.uint64(0xffffffff); s.shift()
  def tree(s,c,v,k):
    m=1
    for i in range(k-1,-1,-1):
      b=(v>>i)&1; s.bit(c+m,b); m=m*2+b
  def pick(s,v,n):
    r=s.rng//nb.uint64(n); s.low+=r*nb.uint64(v); s.rng=r
    while s.rng<nb.uint64(1<<24): s.rng=(s.rng<<nb.uint64(8))&nb.uint64(0xffffffff); s.shift()
  def end(s):
    for i in range(5): s.shift()
    return s.buf[1:s.n].copy()
