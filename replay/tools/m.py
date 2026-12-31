"""m.py OUT W cols visit/pic[:x0,y0,x1,y1 fractions]..."""
import sys
from PIL import Image,ImageDraw
o,W,C=sys.argv[1],int(sys.argv[2]),int(sys.argv[3]);T=[]
for a in sys.argv[4:]:
    f,_,cr=a.partition(':');c,n=f.split('/');m=Image.open(f'/home/user/g/cap-all/{c}/{n}.jpg').convert('RGB')
    if cr:x0,y0,x1,y1=map(float,cr.split(','));m=m.crop((int(x0*m.width),int(y0*m.height),int(x1*m.width),int(y1*m.height)))
    m=m.resize((W,round(m.height*W/m.width)));ImageDraw.Draw(m).text((4,3),f,fill=(255,0,0));T.append(m)
rows=[T[i:i+C] for i in range(0,len(T),C)];S=Image.new('RGB',(C*(W+4),sum(max(m.height for m in r)+4 for r in rows)))
y=0
for r in rows:
    for i,m in enumerate(r):S.paste(m,(i*(W+4),y))
    y+=max(m.height for m in r)+4
S.save(o,quality=88);print(S.size)
