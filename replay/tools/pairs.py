"""ov.py OUT W visit/pic ... : old | new side by side, two pairs a row"""
import sys
from PIL import Image,ImageDraw
o,W=sys.argv[1],int(sys.argv[2]);R=[]
for a in sys.argv[3:]:
    r=[]
    for d in('x-old','x-new'):
        try:m=Image.open(f'/home/user/g/{d}/{a}.jpg').convert('RGB')
        except Exception:m=Image.new('RGB',(100,60),'red')
        m=m.resize((W,round(m.height*W/m.width)));ImageDraw.Draw(m).text((4,3),d+' '+a,fill=(255,0,0));r.append(m)
    R.append(r)
rows=[sum(R[i:i+2],[]) for i in range(0,len(R),2)];S=Image.new('RGB',(4*(W+4),sum(max(m.height for m in r)+4 for r in rows)));y=0
for r in rows:
    for i,m in enumerate(r):S.paste(m,(i*(W+4),y))
    y+=max(m.height for m in r)+4
S.save(o,quality=86);print(S.size)
