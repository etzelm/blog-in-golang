import sys,os,json,pickle,shutil,datetime as dt
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from inputs import nws
I=sys.argv[1];S=pickle.load(open(sys.argv[2],'rb'))
for k in os.listdir(I):
    m=json.load(open(f'{I}/{k}/meta.json'));now=dt.datetime.fromisoformat(m['now'])
    d=f'{I}.nosat/{k}';shutil.rmtree(d,ignore_errors=True);shutil.copytree(f'{I}/{k}',d)
    if os.path.exists(d+'/gibs.png'):os.remove(d+'/gibs.png')
    d=f'{I}.oldobs/{k}';shutil.rmtree(d,ignore_errors=True);shutil.copytree(f'{I}/{k}',d)
    for st in S:
        f=f'{d}/obs_{st}.json'
        if os.path.exists(f):os.remove(f)
        c=[x for x in S[st] if 75*60<=(now-x).total_seconds()<=115*60]
        if c:x=max(c);json.dump(nws(st,x,S[st][x]),open(f,'w'))
