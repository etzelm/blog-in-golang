"""Raw METARs (NOAA GHCNh, REM column) -> table of a year's hours, with sun altitude."""
import csv,re,sys,json,math,datetime as dt,collections
def sun(t,lat=44.0582,lon=-121.3153):
    d=(t-dt.datetime(2000,1,1,12,tzinfo=dt.timezone.utc)).total_seconds()/86400
    g=math.radians((357.529+0.98560028*d)%360);q=(280.459+0.98564736*d)%360
    L=math.radians(q+1.915*math.sin(g)+0.020*math.sin(2*g));e=math.radians(23.439-0.00000036*d)
    ra=math.atan2(math.cos(e)*math.sin(L),math.cos(L));de=math.asin(math.sin(e)*math.sin(L))
    gm=(18.697374558+24.06570982441908*d)%24;H=math.radians(gm*15+lon)-ra;la=math.radians(lat)
    alt=math.asin(math.sin(la)*math.sin(de)+math.cos(la)*math.cos(de)*math.cos(H))
    az=math.atan2(-math.sin(H),math.tan(de)*math.cos(la)-math.sin(la)*math.cos(H))
    return math.degrees(alt),math.degrees(az)%360
SKY=re.compile(r'^(FEW|SCT|BKN|OVC|VV)(\d{3})(CB|TCU|///)?$')
def parse(raw):
    body=raw.split(' RMK')[0].split()
    o={'raw':raw,'layers':[],'wx':[],'clr':False}
    for i,k in enumerate(body[2:]):
        m=SKY.match(k)
        if m:o['layers'].append((m[1],int(m[2])*100));continue
        if k in('CLR','SKC'):o['clr']=True;continue
        m=re.match(r'^(M?\d+)?(?:(\d)/(\d+))?SM$',k)
        if m and (m[1] or m[2]):
            v=0 if not m[1] else float(m[1].replace('M',''))
            prev=body[2:][i-1] if i else ''
            if m[2]:v=float(m[2])/float(m[3]) if not m[1] else float(k[:-2].replace('M','').split('/')[0])/float(m[3])
            if m[3] and re.fullmatch(r'\d',prev):v+=int(prev)
            o['vis']=v;continue
        m=re.match(r'^(\d+)/(\d+)SM$',k)
        m=re.match(r'^(M?\d\d)/(M?\d\d)?$',k)
        if m:o['t']=int(m[1].replace('M','-'));o['td']=int(m[2].replace('M','-')) if m[2] else None;continue
        m=re.match(r'^(\d{3}|VRB)(\d\d+)(?:G(\d+))?KT$',k)
        if m:o['wd']=None if m[1]=='VRB' else int(m[1]);o['ws']=int(m[2]);o['wg']=int(m[3]) if m[3] else None;continue
        if re.match(r'^(\+|-|VC)?(MI|PR|BC|DR|BL|SH|TS|FZ)?((DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|SQ|FC)+|TS|SH)$',k) and k not in('AUTO','COR'):o['wx'].append(k)
    return o
def load(paths,a,b):
    out={}
    for p in paths:
        for r in csv.DictReader(open(p),delimiter='|'):
            rem=r.get('REM') or ''
            m=re.search(r'\b(K[A-Z0-9]{3}) (\d{6})Z.*',rem)
            if not m:continue
            t=dt.datetime.fromisoformat(r['DATE']).replace(tzinfo=dt.timezone.utc)
            if not(a<=t<=b):continue
            raw=m[0].strip()
            if m[2]!=t.strftime('%d%H%M'):continue
            out[t]=raw
    return out
