import json,os,shutil,glob,datetime as dt
I='/home/user/g/inputs';R='/home/user/g/vg/raw'
hm=sorted(glob.glob(R+'/hms_*'));sd=sorted(glob.glob(R+'/snodas_*'));D=lambda f:dt.datetime.strptime(''.join(c for c in os.path.basename(f) if c.isdigit())[:8],'%Y%m%d').date()
for k in os.listdir(I):
    m=json.load(open(f'{I}/{k}/meta.json'));now=dt.datetime.fromisoformat(m['now'])
    a=[f for f in hm if D(f)==(now-dt.timedelta(hours=3)).date()] or [f for f in hm if D(f)==(now-dt.timedelta(hours=4)).date()]
    b=[f for f in sd if 0<=((now-dt.timedelta(hours=15)).date()-D(f)).days<=2]
    for v in('','.nosat','.oldobs'):
        d=f'{I}{v}/{k}'
        if a:shutil.copy(a[-1],d+'/hms.kml.gz')
        if b:shutil.copy(b[-1],d+'/snodas.tar')
        s=f"{R}/snotel_{k}.json"
        if os.path.exists(s):shutil.copy(s,d+'/snotel.json')
    if not a or not b:print(k,'hms',len(a),'snodas',len(b))
