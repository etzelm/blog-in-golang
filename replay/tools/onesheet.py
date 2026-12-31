"""onesheet.py OUT : the final sheet: each before/after picture with how a visitor would hit it, and the numbers at the end"""
import sys,glob,textwrap
from PIL import Image,ImageDraw,ImageFont
F='/mnt/project-files/website-glance/fixes/'
def font(s,b=0):return ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans%s.ttf'%('-Bold' if b else ''),s)
HIT=[('01','Every visit, about a second after the page opens.'),('02','A phone or slow computer, when the scene lowers its quality.'),('03','Visits with clouds or rain, when the weather comes in.'),
('18','Opening the page around sunset or sunrise.'),('20','Every visit, for half a second as the still picture gives way.'),('07','Light theme, any time after dark.'),('04','A tall phone, first screen.'),
('17','A clear evening just after sunset.'),('13','Dark theme in the middle of the night.'),('05','Scrolling to the last section at any hour.'),('23','Any day with low cloud.'),
('06','A day with cloud that the airport cannot see.'),('22','A smoky evening in summer.'),('21','Around sunset. My own dusk fix caused this one.'),('14','A small laptop.'),('19','Scrolling to the oldest job.'),
('11','Scrolling past the jobs.'),('08','Reading the jobs on a phone.'),('15','A phone on a clear day.'),('16','A phone, just before Skills.'),('09','A visitor who has motion turned off.'),('12','The same visitor at night in the light theme.')]
T={'01': 'A blank page flashed as the live scene took over', '02': 'The screen went black for one frame', '03': 'The sky changed in one jump when the weather came in', '04': 'On a tall phone the mountains stood behind the buttons', '05': 'The last section turned to evening light at any hour', '06': 'The panel said "clear" under a sky drawn with cloud', '07': 'Light theme at night: a grey card and a patchy menu bar', '08': 'The route chart: squashed on phones, text above it, years on its border', '09': 'Without the live scene two pictures met in a hard line', '11': 'Route markers shone through the cards'}
W=1000;ims=[]
for n,h in HIT:
    m=Image.open(glob.glob(F+n+'-*.jpg')[0]).convert('RGB')
    m=m.resize((W,round(m.height*W/m.width)))
    if n in T:q=ImageDraw.Draw(m);q.rectangle((0,0,W,25),fill='white');q.text((8,4),T[n],font=font(15,1),fill=0)
    c=Image.new('RGB',(W,m.height+44),'white');c.paste(m,(0,0));ImageDraw.Draw(c).text((8,m.height+6),'How a visitor hits it: '+h,font=font(19),fill=(40,40,40));ims.append(c)
C=3;cols=[[] for _ in range(C)];H=[0]*C
for m in ims:
    i=H.index(min(H));cols[i].append(m);H[i]+=m.height+22
S=Image.new('RGB',(C*(W+24)+24,150+max(H)+560),'white');d=ImageDraw.Draw(S)
d.text((28,24),'What visitors would notice at a glance: before and after',font=font(44,1),fill=0)
d.text((28,86),'35 faults fixed, 31 of them on develop so far. Drawn from real Bend weather hours of the past year.',font=font(24),fill=(60,60,60))
for i,c in enumerate(cols):
    y=140
    for m in c:S.paste(m,(24+i*(W+24),y));y+=m.height+22
y=160+max(H);d.line((24,y-10,S.width-24,y-10),fill=(150,150,150),width=2)
B=[('Fixed without a picture here',["Rain in the distance was a hard comb. It is softer now, still a little streaked close by.","Weather words had stray capitals.","Mountain names flew in from the wrong place.","The weather panel wrapped to two lines.","The route vanished behind ridges; it now shows faintly.","A long skill touched the edge of its box.","A scrap of skyline stood above the first card.","The intro card was empty for a moment as the page opened."]),
('How many are probably left',["Two reviewers went through 110 drawn visits apart and found 75 kinds of things, big and tiny.","56 were on both lists. From that overlap, 2 to 5 more kinds are probably unseen.","That is the least it can be: both reviewers are the same kind of AI and may miss the same things.","What was seen but not fixed is in a list of its own, worst first, for OpenClaw."]),
('What could not be drawn',["71 of 1,071 pairs of conditions, since they never occurred in the past year, like heavy smoke with snow.","Wildfires, northern lights, river flow, lake ice and valley inversions: no recorded data to replay.","Your real photos (blocked from here), Firefox with touch, and real phones.","A real graphics card: how the clouds look and run on your Mac is still to be measured."])]
for i,(t,L) in enumerate(B):
    x=28+i*(W+24);yy=y+6;d.text((x,yy),t,font=font(27,1),fill=0);yy+=44
    for l in L:
        for k,w in enumerate(textwrap.wrap(l,78)):d.text((x+(0 if k==0 else 18),yy),('• ' if k==0 else '')+w,font=font(21),fill=(40,40,40));yy+=30
        yy+=8
S.save(sys.argv[1],quality=86);print(S.size)
