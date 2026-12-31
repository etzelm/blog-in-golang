"""ba.py OUT.jpg title "label|before.jpg|after.jpg|x0,y0,x1,y1" ... : one before-and-after picture; the crop is optional"""
import sys
from PIL import Image,ImageDraw,ImageFont
B='/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';R='/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
out,title,*rows=sys.argv[1:];W=760;cells=[]
for r in rows:
    p=r.split('|');c=[int(v) for v in p[3].split(',')] if len(p)>3 and p[3] else None;ims=[]
    for f in p[1:3]:
        im=Image.open(f).convert('RGB');im=im.crop(c) if c else im
        k=min(W/im.width,620/im.height);ims.append(im.resize((round(im.width*k),round(im.height*k)),Image.LANCZOS))
    cells.append((p[0],ims))
H=70+sum(max(i.height for i in c)+44 for _,c in cells)
S=Image.new('RGB',(2*W+36,H),'white');d=ImageDraw.Draw(S);d.text((12,10),title,font=ImageFont.truetype(B,26),fill='black')
d.text((12,44),'Before',font=ImageFont.truetype(B,18),fill='#a00');d.text((W+24,44),'After',font=ImageFont.truetype(B,18),fill='#070');y=70
for l,c in cells:
    d.text((12,y+4),l,font=ImageFont.truetype(R,18),fill='black');y+=32;h=max(i.height for i in c)
    for k,im in enumerate(c):S.paste(im,(12+k*(W+12)+(W-im.width)//2,y))
    y+=h+12
S.save(out,quality=88)
