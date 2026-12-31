"""What must always be true, tested on every picture. rules.py CAPDIR SNAPDIR OUT.json"""
import sys,os,json,glob,re,collections,concurrent.futures as cf
import numpy as np
from PIL import Image
CAP,SN,OUT=sys.argv[1:4]
def lin(v):v=np.asarray(v,float)/255;return np.where(v<=.04045,v/12.92,((v+.055)/1.055)**2.4)
def Y(a):l=lin(a);return l[...,0]*.2126+l[...,1]*.7152+l[...,2]*.0722
def Ls(y):return np.where(y>.008856,116*np.cbrt(y)-16,903.3*y)
def load(f,W=480):
    im=Image.open(f).convert('RGB');return im
def openmask(rec,w,h,k):
    m=np.ones((h,w),bool)
    for p in rec['panels']+rec['labels']:
        if 'hero-title' in p['q'] or 'section' in p['q'] or True:
            x0,y0,x1,y1=[int(v*k) for v in(p['x']-4,p['y']-4,p['x']+p['w']+4,p['y']+p['h']+4)];m[max(0,y0):max(0,y1),max(0,x0):max(0,x1)]=False
    return m
def one(d):
    j=json.load(open(d+'/done.json'));c=j['case'];R=j['recs'];V=[]
    add=lambda rule,n,sev,msg:V.append(dict(case=c['id'],pic=n,rule=rule,sev=round(float(sev),2),msg=msg))
    F={};last=None
    for x in R:
        f=f"{d}/{x['n']}.jpg";last=f if os.path.exists(f) else last;F[x['n']]=last
    op=[x for x in R if 't' in x and F[x['n']]];end=op[-1]
    def small(x):
        im=load(F[x['n']]);k=320/im.width;im=im.resize((320,max(1,round(im.height*k))),Image.BOX);a=np.asarray(im);return a,openmask(x,a.shape[1],a.shape[0],320/x['W'])
    S=[(x,)+small(x) for x in op]
    # 1 the first picture matches the scene that follows
    a1,m1=S[0][1:];a2,m2=S[-1][1:]
    k=min((i for i,s in enumerate(S) if len(s[0]['texts'])>3),default=0);a1,m1=S[k][1:]
    m=m1&m2;half=m.copy();half[int(m.shape[0]*.62):]=False
    if half.sum()>200:
        d1=float(np.mean(Ls(Y(a1))[half])-np.mean(Ls(Y(a2))[half]))
        if abs(d1)>18:add('first picture matches',S[k][0]['n'],abs(d1),'sky is %.0f lightness units %s than the scene at ten seconds'%(abs(d1),'darker' if d1<0 else 'lighter'))
    # 5 nothing jumps
    prev=None
    for x,a,m in S:
        L=Ls(Y(a))
        if prev is not None:
            q=m&prev[2]
            if q.sum()>200:
                dl=float(np.mean(np.abs(L-prev[1])[q]))
                if dl>9:add('nothing jumps',x['n'],dl,'the open view changes by %.0f lightness units from %s (scene %s then %s, weather %s then %s)'%(dl,prev[0]['n'],prev[0]['ds'].get('world'),x['ds'].get('world'),prev[0]['ds'].get('worldWx'),x['ds'].get('worldWx')))
            T0={(t['t'],t['k']):t for t in prev[0]['texts']}
            mv=[(abs(t['y']-T0[t['t'],t['k']]['y'])+abs(t['x']-T0[t['t'],t['k']]['x']),t['t'],t['k']) for t in x['texts'] if (t['t'],t['k']) in T0 and x['t']>600]
            mv=[z for z in mv if z[0]>12]
            if mv:z=max(mv);add('nothing jumps',x['n'],z[0],'"%s" (%s) moves %d px at once, %d texts move'%(z[1],z[2],z[0],len(mv)))
        prev=(x,L,m)
    snap=json.load(open(f"{SN}/{c['hour']}.json"));w=''
    for x in R:
        if not F[x['n']]:continue
        n=x['n'];stop=x.get('stop');fin=stop or x is end
        if not fin:continue
        # 3 text inside its box, readable
        for b in x['bad']:
            if not b.get('cov'):add('text in its box',n,max(b['by']),'%s: "%s" %s'%(b['why'],b['t'],b.get('box','')))
        lb=x['labels']
        for i in range(len(lb)):
            for q in lb[i+1:]:
                p=lb[i];ox=min(p['x']+p['w'],q['x']+q['w'])-max(p['x'],q['x']);oy=min(p['y']+p['h'],q['y']+q['h'])-max(p['y'],q['y'])
                if ox>2 and oy>2:add('text in its box',n,ox*oy/50,'labels overlap: "%s" and "%s"'%(p['t'],q['t']))
        im=load(F[n]);k=im.width/x['W'];A=np.asarray(im);head=next((p['y']+p['h'] for p in x['panels'] if 'site-header' in p['q']),0)
        low=[]
        for t in x['texts']:
            if t.get('cov'):continue
            if t['y']<head+2 and 'header' not in t['k'] and t['y']+t['h']>0 and t['y']>-5 and stop:continue
            x0,y0,x1,y1=[int(v*k) for v in(t['x'],t['y'],t['x']+t['w'],t['y']+t['h'])]
            g=A[max(0,y0):y1,max(0,x0):x1]
            if g.size<300 or y1>A.shape[0]:continue
            y=Y(g).ravel();a,b=np.percentile(y,1),np.percentile(y,99);r=(b+.05)/(a+.05)
            if r<3:low.append((r,t['t'],t['k']))
        if low:z=min(low);add('text readable',n,3/z[0],'"%s" (%s) at contrast %.1f; %d such texts'%(z[1],z[2],z[0],len(low)))
        # 2 the ground or a peak shows
        if stop and (stop.startswith('gap') or stop=='top') and x['ds'].get('world')=='live':
            a=np.asarray(im.resize((480,round(im.height*480/im.width)),Image.BOX));m=openmask(x,a.shape[1],a.shape[0],480/x['W']);L=Ls(Y(a))
            gy=np.abs(np.diff(L,axis=0))[:,:-1]+np.abs(np.diff(L,axis=1))[:-1];q=m[:-1,:-1]&m[1:,1:]
            if q.sum()>1500:
                e=float((gy[q]>3).mean())
                st=x['st'] or {}
                if e<.03:add('ground or peak shows',n,.03/max(e,.001),'only %.1f%% of the open view has any detail; cover %s, cloud base %s km'%(100*e,st.get('cover'),st.get('baseKm')))
    # 4 the panel's words agree with the sky
    e=op[-1];st=e['st'] or {}
    if e['ds'].get('world')=='live' and e['wx']:
        t=e['wx'].split(' // ')[0];cv=st.get('cover')
        if cv is not None:
            if re.search(r': (Clear|Mostly Clear)',t) and cv>.4:add('words agree with the sky',e['n'],cv*3,'says "%s" with %.0f%% cloud drawn'%(t[:60],100*cv))
            if re.search(r': (Cloudy|Mostly Cloudy|Overcast)',t) and cv<.6:add('words agree with the sky',e['n'],3-3*cv,'says "%s" with %.0f%% cloud drawn'%(t[:60],100*cv))
        # and the picture itself: how blue is the open sky by day
        if (st.get('sun') or -9)>8:
            a,m=S[-1][1:];top=m.copy();top[int(m.shape[0]*.5):]=False
            if top.sum()>150:
                p=a[top].mean(0);blue=float(p[2]-p[0])
                if re.search(r': (Clear|Mostly Clear)',t) and blue<12:add('words agree with the sky',e['n'],2,'says "%s" and the sky is grey (blue minus red %.0f)'%(t[:60],blue))
                if re.search(r': (Cloudy|Overcast)',t) and blue>55:add('words agree with the sky',e['n'],2,'says "%s" and the sky is blue (blue minus red %.0f)'%(t[:60],blue))
    return V
if __name__=='__main__':
    ds=[os.path.dirname(f) for f in sorted(glob.glob(CAP+'/*/done.json'))]
    with cf.ProcessPoolExecutor(int(os.environ.get('J','2'))) as ex:A=[v for l in ex.map(one,ds) for v in l]
    json.dump(A,open(OUT,'w'),indent=0)
    for r,g in sorted(collections.Counter(v['rule'] for v in A).items()):print(r,g,'pictures in',len({v['case'] for v in A if v['rule']==r}),'of',len(ds),'visits')
