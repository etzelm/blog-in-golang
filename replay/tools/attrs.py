"""hours.json for the case list: the weather levels as the site's own server read them."""
import json,glob,base64,os,sys,datetime as dt
sys.path.insert(0,'/home/user/g/tools')
from metar import parse,sun
import ephem,math
SN,I,OUT=sys.argv[1:4];ob=ephem.Observer();ob.lat='44.0582';ob.lon='-121.3153';H=[]
for f in sorted(glob.glob(SN+'/*.json')):
    k=os.path.basename(f)[:-5]
    if '.' in k:continue
    s=json.load(open(f));m=json.load(open(f'{I}/{k}/meta.json'));t=dt.datetime.fromisoformat(m['t']);al,az=sun(t);o=parse(m['raw'])
    ob.date=t.replace(tzinfo=None);mo=ephem.Moon(ob);
    L=('night-moon' if math.degrees(mo.alt)>12 and mo.phase>45 else 'night-dark') if al<-12 else ('dawn' if az<180 else 'dusk') if al<0 else ('lowAM' if az<180 else 'lowPM') if al<12 else 'day-high' if al>40 else 'day-low'
    ov=[h for a,h in o['layers'] if a in('BKN','OVC')]
    sat=s.get('satellite') or {};cl=s.get('clouds') or {}
    sky='fog' if o.get('vis',10)<1 else ('ceil<3k' if min(ov)<3000 else 'ceil3-6.5k' if min(ov)<6500 else 'ceil>6.5k') if ov else 'few/sct' if o['layers'] else 'high-cloud' if max(sat.get('mean') or 0 if sat.get('used') else 0,cl.get('cover',0) if cl.get('source')=='forecast' else 0)>.4 else 'clear'
    sn=s.get('snow') or {};g='bare'
    if sn.get('depth'):
        b=base64.b64decode(sn['depth']);r=int((sn['north']-44.0582)/sn['step']);c=int((-121.3153-sn['west'])/sn['step']);p=sum(1 for x in b if 10<=x<255)/len(b)
        g='snow in town' if b[r*sn['cols']+c]>=5 else 'snow widely' if p>.45 else 'snow on peaks' if p>=.02 else 'bare'
    sm=(s.get('smoke') or {}).get('density','none');r=s.get('radar') or {}
    kd=[p for p in s.get('localPrecip',[])];pr='snow' if any('SN' in w for w in o['wx']) else 'rain' if any(w.lstrip('+-VC') in('RA','DZ','TSRA') for w in o['wx']) else 'dry'
    H.append(dict(t=m['t'],hour=k,light=L,sky=sky,ground=g,smoke=sm,precip=pr,raw=m['raw']))
json.dump(H,open(OUT,'w'),indent=0)
import collections
for k in('light','sky','ground','smoke','precip'):print(k,dict(collections.Counter(h[k] for h in H)))
