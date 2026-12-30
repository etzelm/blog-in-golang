# ground.webp: the colours of the ground, calibrated to Sentinel-2 surface reflectance, slope shading divided out (public/js/terrain/groundcolor.js says where the parts lie)
import sys;sys.path.insert(0,'/home/claude/work/src')
from ground import *; from PIL import Image
enc=lambda v:np.where(v<=.0031308,12.92*v,1.055*np.maximum(v,1e-9)**(1/2.4)-.055)
def cosi(z,cell,alt=58.,az=149.):
  gy,gx=np.gradient(z,cell); gn=-gy   # rows go south
  a,b=np.radians(alt),np.radians(az); s=(np.sin(b)*np.cos(a),np.cos(b)*np.cos(a),np.sin(a)); nz=1/np.sqrt(1+gx**2+gn**2)
  return np.clip((-gx*s[0]-gn*s[1]+s[2])*nz/s[2],.35,1.4)
def fill(v,w,steps=(1.5,4,10,30,80)):
  out=np.zeros_like(v); have=np.zeros(v.shape[:2]);
  for s in steps:
    b=nd.gaussian_filter(w,s); a=np.stack([nd.gaussian_filter(v[...,z]*w,s) for z in range(v.shape[2])],-1)/np.maximum(b,1e-9)[...,None]; k=(have==0)&(b>.12); out[k]=a[k]; have[k]=1
  out[have==0]=np.array([v[w>.5][:,z].mean() for z in range(v.shape[2])]) if (w>.5).any() else 0
  return out
def main():
  D=build(); h=D['have']; z=nd.zoom(np.load(W+'g/dem50.npy'),2,order=1); S,ok=D['S'][...,:3],D['ok']
  S,ok=s2(D['X'],D['N'],'s2_aug.npy'); S=S[...,:3]
  sh=cosi(nd.gaussian_filter(z,1.4),25.)**.75; k=h&ok; C=np.nan_to_num(D['C'],nan=0)
  # how much the crowns cover: from the trees themselves, over 100 m
  A=np.load(W+'all.npy'); r=((FN-A[:,1])/.1).astype(int); c=((A[:,0]-FX)/.1).astype(int); q=(r>=0)&(r<352)&(c>=0)&(c<512); CT=1-np.exp(-np.bincount(r[q]*512+c[q],A[q,3]*1.0,352*512).reshape(352,512)/1e4); C=np.repeat(np.repeat(CT,4,0),4,1); C=nd.gaussian_filter(C,2)
  op,mean,tr=D['ground'].copy(),D['mean'].copy(),D['tree'].copy()
  for b in range(3):
    a=np.log(np.maximum(mean[...,b],2e-3)); t=np.log(np.maximum(S[...,b],2e-3)); q0=t[k].std()/a[k].std(); p=np.array([q0,t[k].mean()-q0*a[k].mean()]); r=t-np.polyval(p,a); g,_=smooth(np.where(k,r,0),k.astype('f4'),50); print('RGB'[b],'fit',p.round(3),'left',r[k].std().round(3),'after 1.2 km',(r-g)[k].std().round(3))
    op[...,b]=np.exp(np.polyval(p,np.log(np.maximum(op[...,b],2e-3)))+g); mean[...,b]=np.exp(np.polyval(p,a)+g); tr[...,b]=np.exp(np.polyval(p,np.log(np.maximum(tr[...,b],2e-3)))+g)
  w=np.clip(D['groundn']/250,0,1)*h      # enough open pixels to speak for the ground
  op=np.where((w>=.5)[...,None],op,fill(np.where(h[...,None],op,0),(w>=.5).astype('f4')))
  # where only the satellite looked: the ground is what is left of its colour without the crowns and their shade
  tq0=k&(D['treen']>150); dark=np.array([np.median(((mean-op*(1-C)[...,None])/np.maximum(C,.05)[...,None])[k&(C>.45)][:,z]) for z in range(3)]).clip(.012); print('crowns with their shade',enc(dark).round(3)); un=np.clip((S-dark*np.minimum(C,.75)[...,None])/(1-np.minimum(C,.75))[...,None],S*.9,S*1.9)
  op=np.where(h[...,None],op,un)
  op/=sh[...,None]; mean=np.where(h[...,None],mean,S)/sh[...,None]; tr/=sh[...,None]; tq=k&(D['treen']>150)
  Z=z; T=(mean-op*(1-C)[...,None])/np.maximum(C,.05)[...,None]; q=k&(C>.55)
  for a,b in((900,1200),(1200,1400),(1400,1600),(1600,1800),(1800,2100),(2100,3000)):
    m=q&(Z>=a)&(Z<b)
    m2=tq&(Z>=a)&(Z<b)
    if m2.sum()>50: print('needles',a,b,enc(np.median(tr[m2],0)).round(3))
    if m.sum()>50: print('whole',a,b,m.sum(),enc(np.median(mean[m],0)).round(3),'open',enc(np.median(op[m],0)).round(3),'cover',C[m].mean().round(2))
  m=k&(C<.1); print('open land',m.sum(),enc(np.median(op[m],0)).round(3))
  # beyond: Sentinel-2 at 250 m
  x=-62.316+np.arange(464)*.25; n=42.254-np.arange(334)*.25; X,N=np.meshgrid(x,n); a=np.load(W+'g/s2_aug.npy').astype('f4')/1e4; r=(43000-N*1000)/40-.5; c=(X*1000+63000)/40-.5
  wide=np.stack([nd.map_coordinates(nd.uniform_filter(v,6),[r,c],order=1,mode='nearest') for v in a[:3]],-1)
  half=lambda v:v.reshape(352,4,512,4,-1).mean((1,3))
  im=np.zeros((1760,2048,3)); im[:1408]=enc(np.clip(op,0,1)); im[1408:,:512]=half(C); im[1408:,512:1024]=enc(np.clip(half(mean),0,1))
  im[1408:1742,1024:1488]=enc(np.clip(wide,0,1)); im[1742:,1024:1488]=im[1741,1024:1488]
  cw=np.load(W+'g/canopy250.npy').reshape(167,2,232,2).mean((1,3))[...,None]; im[1408:1575,1488:1720]=cw; im[1575:,1488:1720]=im[1574,1488:1720]; im[1408:,1720:]=im[1408:,1719:1720]
  u=np.round(np.clip(im,0,1)*255).astype('u1'); I=Image.fromarray(u); I.save(W+'g/ground.png'); np.save(W+'g/z_open.npy',op)
  Sm=I.resize((1024,880),Image.BOX)
  for q in (70,78):
    I.save(W+f'g/ground{q}.webp',quality=q,method=6); Sm.save(W+f'g/grounds{q}.webp',quality=q,method=6); print('webp',q,[__import__('os').path.getsize(W+f'g/{n}{q}.webp') for n in('ground','grounds')])
  e=enc(np.clip(wide,0,1)); print('edges west',e[:,:8].mean((0,1)).round(3),'east',e[:,-8:].mean((0,1)).round(3))
if __name__=='__main__': main()
