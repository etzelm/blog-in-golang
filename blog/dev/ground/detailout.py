import io,gzip,json,numpy as np; from PIL import Image
D='/home/claude/blog-in-golang/blog/public/terrain/detail/'
s=Image.open('g/d_t3.png'); t=Image.open('g/d_t2.png'); s.save(D+'terrain-detail-t3-next.avif','AVIF',quality=50,subsampling='4:4:4',speed=2); t.save(D+'terrain-detail-t2-next.avif','AVIF',quality=42,subsampling='4:4:4',speed=2); s.save(D+'terrain-detail-t3.jpg','JPEG',quality=80,subsampling=0,optimize=True); t.save(D+'terrain-detail-t2.jpg','JPEG',quality=80,subsampling=0,optimize=True)
j=json.load(open(D+'detail.json')); r=lambda a,f:round(float(np.sqrt(((np.asarray(a).astype('f4')-np.asarray(Image.open(D+f).convert('RGB')).astype('f4'))**2).mean())),2)
for q in j['tiers']: b=open('/home/claude/blog-in-golang/blog/public/terrain/'+q['file'],'rb').read(); q['bytes']=len(b); q['gzip']=len(gzip.compress(b,9)); print(q)
j['smoothed']='where forest covers the ground (NLCD 2024 and LANDFIRE classes) the maps are smoothed over about 40 m: crowns hide what is finer'
json.dump(j,open(D+'detail.json','w'),indent=2); open(D+'detail.json','a').write('\n')
import os; print(os.path.getsize(D+'terrain-detail-t3-next.avif'),r(s,'terrain-detail-t3-next.avif'),r(s,'terrain-detail-t3.jpg'),r(t,'terrain-detail-t2.jpg'))
