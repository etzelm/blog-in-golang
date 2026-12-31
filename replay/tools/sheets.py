"""Contact sheets: sheets.py CAPDIR OUTDIR [cases.json]. Two per visit: the opening, and the scroll stops. Neutral names only."""
import sys,os,json,glob,concurrent.futures as cf
from PIL import Image,ImageDraw,ImageFont
CAP,OUT=sys.argv[1:3]
FT=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',17)
def sheet(items,cols,W,path,title):
    ims=[]
    for lab,f in items:
        im=Image.open(f).convert('RGB');im=im.resize((W,round(im.height*W/im.width)),Image.LANCZOS);ims.append((lab,im))
    h=max(i.height for _,i in ims)+24;rows=(len(ims)+cols-1)//cols
    S=Image.new('RGB',(cols*(W+8)+8,rows*(h+6)+34),(128,128,128));d=ImageDraw.Draw(S);d.text((8,7),title,font=FT,fill=(255,255,255))
    for k,(lab,im) in enumerate(ims):
        x,y=8+(k%cols)*(W+8),34+(k//cols)*(h+6);d.text((x+2,y+1),lab,font=FT,fill=(255,255,255));S.paste(im,(x,y+23))
    S.save(path,quality=88)
def one(c):
    # a frame that changed nothing has no file: the one before it still stands on the screen
    F={};last=None
    for x in json.load(open(f'{CAP}/{c}/done.json'))['recs']:
        f=f"{CAP}/{c}/{x['n']}.jpg";last=f if os.path.exists(f) else last;F[x['n']]=last
    r=json.load(open(f'{CAP}/{c}/done.json'))['recs'];o=[x['n'] for x in r if x['n'][0]=='t' and F[x['n']]];s=[x['n'] for x in r if x['n'][0]=='s' and F[x['n']]]
    w,h=Image.open(F[o[0]]).size;tall=h>w
    want=[100,300,500,700,900,1100,1300,1500,1700,2000,2500,3500,5000,5200,5400,5600,7000,10000];pick=[x for x in o if int(x[1:]) in want]
    # every opening picture that differs clearly from the one before is kept too
    t=lambda n:'%.1f s'%(int(n[1:])/1000)
    sheet([(t(n),F[n]) for n in pick],6 if tall else 4,300 if tall else 500,f'{OUT}/{c}-1-opening.jpg',f'{c}: the first ten seconds')
    sheet([(n[4:],F[n]) for n in s],8 if tall else 4,260 if tall else 560,f'{OUT}/{c}-2-scroll.jpg',f'{c}: scrolling down')
    return c
if __name__=='__main__':
    os.makedirs(OUT,exist_ok=True)
    cs=[os.path.basename(os.path.dirname(f)) for f in sorted(glob.glob(CAP+'/*/done.json'))]
    with cf.ProcessPoolExecutor(2) as ex:print(len(list(ex.map(one,cs))))
