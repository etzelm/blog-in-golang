"""For each chosen hour: the raw files the site's server would have fetched
then, laid out for the replay transport. usage: inputs.py hours.json metar.pkl OUT"""
import sys,os,json,pickle,re,gzip,io,datetime as dt,urllib.request,urllib.parse,concurrent.futures as cf,math
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from metar import parse
import numpy as np
from PIL import Image
Z=dt.timezone.utc
def get(u,rng=None):
    for k in range(4):
        try:
            r=urllib.request.Request(u,headers={'Range':'bytes=%d-%d'%rng} if rng else {})
            return urllib.request.urlopen(r,timeout=60).read()
        except Exception as e:
            err=e
            import time;time.sleep(1+2*k)
    raise err
def keys(bucket,prefix,after=None):
    u='https://%s.s3.amazonaws.com/?list-type=2&prefix=%s'%(bucket,urllib.parse.quote(prefix))
    if after:u+='&start-after='+urllib.parse.quote(after)
    return re.findall(r'<Key>([^<]*)',get(u).decode())
WX={'DZ':'drizzle','RA':'rain','SN':'snow','SG':'snow_grains','IC':'ice_crystals','PL':'ice_pellets','GR':'hail','GS':'snow_pellets','UP':'unknown','BR':'fog_mist','FG':'fog','FU':'smoke','HZ':'haze','TS':'thunderstorms','SQ':'squalls','DU':'dust','SA':'sand'}
TXT={'drizzle':'Drizzle','rain':'Rain','snow':'Snow','fog_mist':'Fog/Mist','fog':'Fog','haze':'Haze','smoke':'Smoke','thunderstorms':'Thunderstorms','unknown':'Unknown Precipitation'}
def nws(st,t,raw):
    """The NWS API's observation document for one METAR."""
    o=parse(raw);q=lambda v,u:{'unitCode':'wmoUnit:'+u,'value':v,'qualityControl':'V' if v is not None else 'Z'}
    pw=[]
    for w in o['wx']:
        inten='light' if w[0]=='-' else 'heavy' if w[0]=='+' else None
        k=w.lstrip('+-');mod=None
        if k.startswith('VC'):k=k[2:];mod='vicinity';
        for p in('FZ','SH','BL','MI','PR','BC','DR'):
            if k.startswith(p):k=k[2:];mod={'FZ':'freezing','SH':'showers'}.get(p,mod)
        for i in range(0,len(k),2):
            if k[i:i+2] in WX:pw.append({'intensity':inten,'modifier':mod,'weather':WX[k[i:i+2]],'rawString':w})
    names=[]
    for p in pw:
        n=TXT.get(p['weather'],'')
        if p['modifier']=='freezing':n='Freezing '+n
        if p['intensity']:n=p['intensity'].capitalize()+' '+n
        if p['modifier']=='vicinity':n+=' in Vicinity'
        if n.strip():names.append(n)
    rank=['CLR','FEW','SCT','BKN','OVC','VV'];top=max([a for a,h in o['layers']],key=rank.index,default='CLR' if o['clr'] else None)
    text=' and '.join(names[:2]) if names else {'CLR':'Clear','FEW':'Mostly Clear','SCT':'Partly Cloudy','BKN':'Mostly Cloudy','OVC':'Cloudy','VV':'Cloudy',None:''}[top]
    text=re.sub(r'[^A-Za-z ,/-]','',text)[:64]
    layers=[{'base':q(round(h*.3048/10)*10,'m'),'amount':a} for a,h in o['layers']] or ([{'base':q(None,'m'),'amount':'CLR'}] if o['clr'] else [])
    vis=o.get('vis')
    return {'properties':{'station':'https://api.weather.gov/stations/'+st,'timestamp':t.isoformat(),'textDescription':text,'rawMessage':raw.rstrip('='),
     'temperature':q(o.get('t'),'degC'),'dewpoint':q(o.get('td'),'degC'),'windDirection':q(o.get('wd'),'degree_(angle)'),
     'windSpeed':q(None if o.get('ws') is None else round(o['ws']*1.852,3),'km_h-1'),'windGust':q(None if not o.get('wg') else round(o['wg']*1.852,3),'km_h-1'),
     'visibility':q(None if vis is None else round(vis*1609.344,2),'m'),'cloudLayers':layers,'presentWeather':pw}}
RAMP=[(-69.6,26,0,0),(-60.6,255,0,0),(-50.6,255,255,0),(-40.6,0,255,0),(-30.6,0,42,96),(-29.85,0,0,115),(-29.35,0,0,125),(-19.35,0,255,255),(-18.85,197,197,197),(56.95,1,1,1)]
def goes_png(nc):
    """Band 13 brightness temperature over the box, in the colours of NASA GIBS's picture of it."""
    import netCDF4
    d=netCDF4.Dataset('m',memory=nc);p=d['goes_imager_projection'];H=p.perspective_point_height+p.semi_major_axis
    a,b=p.semi_major_axis,p.semi_minor_axis;l0=math.radians(p.longitude_of_projection_origin)
    lat=np.radians(44.45-(np.arange(38)+.5)*.75/38)[:,None]*np.ones(73);lon=np.radians(-122.40+(np.arange(73)+.5)*1.45/73)[None,:]*np.ones((38,1))
    e2=1-b*b/a/a;pc=np.arctan(b*b/a/a*np.tan(lat));rc=b/np.sqrt(1-e2*np.cos(pc)**2)
    sx=H-rc*np.cos(pc)*np.cos(lon-l0);sy=-rc*np.cos(pc)*np.sin(lon-l0);sz=rc*np.sin(pc)
    y=np.arctan(sz/sx);x=np.arcsin(-sy/np.sqrt(sx*sx+sy*sy+sz*sz))
    X=d['x'][:].data;Y=d['y'][:].data
    i=np.rint((x-X[0])/(X[1]-X[0])).astype(int);j=np.rint((y-Y[0])/(Y[1]-Y[0])).astype(int)
    T=np.ma.filled(d['CMI'][j.min():j.max()+1,i.min():i.max()+1],np.nan)[j-j.min(),i-i.min()]-273.15
    img=np.zeros((38,73,4),np.uint8);ts=[r[0] for r in RAMP]
    for c in range(3):img[...,c]=np.rint(np.interp(np.nan_to_num(T,nan=0),ts,[r[c+1] for r in RAMP]))
    img[...,3]=np.where(np.isnan(T),0,255)
    f=io.BytesIO();Image.fromarray(img).save(f,'PNG');return f.getvalue(),T
def sky(t):
    """NDFD sky cover (percent) at Bend for t, from the newest hourly issue before t."""
    import eccodes as ec
    for back in range(0,4):
        day=(t-dt.timedelta(hours=back)).strftime('%Y/%m/%d')
        ks=[k for k in keys('noaa-ndfd-pds','wmo/sky/%s/YAUZ88'%day) if k[-12:]<=(t-dt.timedelta(minutes=10)).strftime('%Y%m%d%H%M')]
        if ks:break
    if not ks:return None
    b=get('https://noaa-ndfd-pds.s3.amazonaws.com/'+ks[-1]);out=[]
    pos=b.find(b'GRIB')
    while pos>=0 and pos<len(b):
        n=int.from_bytes(b[pos+8:pos+16],'big');h=ec.codes_new_from_message(b[pos:pos+n])
        vt=dt.datetime.strptime('%08d%04d'%(ec.codes_get(h,'validityDate'),ec.codes_get(h,'validityTime')),'%Y%m%d%H%M').replace(tzinfo=Z)
        if abs((vt-t).total_seconds())<=5400*2:
            v=ec.codes_grib_find_nearest(h,44.0582,-121.3153+360)[0];out.append((abs((vt-t).total_seconds()),vt,v['value']))
        ec.codes_release(h);pos=b.find(b'GRIB',pos+n)
        if len(out)>4:break
    if not out:return None
    s=min(out);return {'issue':ks[-1],'valid':s[1].isoformat(),'pct':float(s[2])}
def one(r,S,OUT):
    t0=dt.datetime.fromisoformat(r['t']);now=t0+dt.timedelta(minutes=7)
    d=os.path.join(OUT,t0.strftime('%Y%m%dT%H%M'));os.makedirs(d,exist_ok=True)
    if os.path.exists(d+'/meta.json'):return 'have '+d[-13:]
    note={}
    for st in S:
        c=[x for x in S[st] if x<=now and (now-x).total_seconds()<5400]
        if c:
            x=max(c);json.dump(nws(st,x,S[st][x]),open('%s/obs_%s.json'%(d,st),'w'));note[st]=S[st][x]
    try:
        at=(now-dt.timedelta(minutes=40));at=at.replace(minute=at.minute//10*10,second=0)
        ks=[]
        for h in(at-dt.timedelta(hours=1),at):ks+=keys('noaa-goes18','ABI-L2-CMIPC/%s/OR_ABI-L2-CMIPC-M6C13'%h.strftime('%Y/%j/%H'))
        st=lambda k:dt.datetime.strptime(k.split('_s')[1][:11],'%Y%j%H%M').replace(tzinfo=Z)
        k=min(ks,key=lambda k:abs((st(k)-at).total_seconds()))
        if abs((st(k)-at).total_seconds())<600:
            png,T=goes_png(get('https://noaa-goes18.s3.amazonaws.com/'+k));open(d+'/gibs.png','wb').write(png)
            np.save(d+'/bt.npy',T.astype(np.float32));note['goes']=k
    except Exception as e:note['goes_error']=repr(e)[:150]
    for n,p in(('ral','ReflectivityAtLowestAltitude_00.50'),('pflag','PrecipFlag_00.00')):
        try:
            f=now-dt.timedelta(minutes=14);pre='CONUS/%s/%s/'%(p,f.strftime('%Y%m%d'))
            ks=[k for k in keys('noaa-mrms-pds',pre,pre+'MRMS_%s_%s'%(p,f.strftime('%Y%m%d-%H%M%S'))) if k.split('_')[-1][:15]<=(now-dt.timedelta(minutes=2)).strftime('%Y%m%d-%H%M%S')]
            if ks:open('%s/mrms_%s.gz'%(d,n),'wb').write(get('https://noaa-mrms-pds.s3.amazonaws.com/'+ks[-1]));note[n]=ks[-1];open('%s/mrms_%s.key'%(d,n),'w').write(ks[-1])
        except Exception as e:note[n+'_error']=repr(e)[:150]
    try:
        s=sky(now)
        if s:
            h=now.replace(minute=0,second=0)-dt.timedelta(hours=1);L=lambda u,v:{'uom':'wmoUnit:'+u,'values':v}
            json.dump({'properties':{'updateTime':(now-dt.timedelta(minutes=50)).isoformat(timespec='seconds'),'elevation':{'unitCode':'wmoUnit:m','value':1100},
             'skyCover':L('percent',[{'validTime':h.isoformat()+'/PT4H','value':s['pct']}]),'snowLevel':L('m',[]),'temperature':L('degC',[]),'windSpeed':L('km_h-1',[]),'windDirection':L('degree_(angle)',[]),'probabilityOfPrecipitation':L('percent',[]),'weather':{'values':[]}}},open(d+'/grid.json','w'))
            note['ndfd']=s
    except Exception as e:note['ndfd_error']=repr(e)[:150]
    json.dump({'now':now.isoformat(),**r,'inputs':note},open(d+'/meta.json','w'),indent=1);return 'ok '+d[-13:]+' '+','.join(k for k in note if 'error' in k)
if __name__=='__main__':
    H=json.load(open(sys.argv[1]));S=pickle.load(open(sys.argv[2],'rb'));OUT=sys.argv[3]
    with cf.ProcessPoolExecutor(6) as ex:
        for s in ex.map(one,H,[S]*len(H),[OUT]*len(H)):print(s,flush=True)
