"""Adds the hours Bend gets most often (year counts, work/pick.py), seen by an ordinary visitor."""
import json,sys
C=json.load(open(sys.argv[1]));H={h['hour']:h for h in json.load(open(sys.argv[2]))}
F=[('20261009T0835','laptop','system'),('20260625T1835','desktop','system'),('20260403T2315','laptop','dark'),('20261210T0835','phone','system'),('20261225T2315','laptop','dark'),('20260801T0015','phone','system'),('20260525T0855','desktop','dark'),('20260716T1355','laptop','system'),('20260406T0955','phone','dark'),('20261218T1555','laptop','system'),('20260330T1755','laptop','dark'),('20261130T2115','desktop','system'),('20260315T1955','phone','system'),('20261127T2355','laptop','system'),('20261223T1815','laptop','system')]
for i,(t,v,th) in enumerate(F):
    h=H[t];C.append({**{k:h[k] for k in('light','sky','ground','smoke','precip','hour')},'theme':th,'view':v,'browser':'chromium','quality':'auto','data':'fresh','net':'fast' if i%2 else 'slow','id':'f%02d'%(i+1),**({'dense':True} if i in(3,9) else {})})
C.sort(key=lambda c:({'webkit':0,'firefox':1,'chromium':2}[c['browser']] if False else 0,c['id']))
json.dump(C,open(sys.argv[1],'w'),indent=0);print(len(C))
