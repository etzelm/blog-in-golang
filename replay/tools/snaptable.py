import json,glob,sys,os
for f in sorted(glob.glob(sys.argv[1]+'/*.json')):
    try:s=json.load(open(f))
    except Exception as e:print(os.path.basename(f),'BAD',open(f).read()[:80]);continue
    m=json.load(open(sys.argv[2]+'/'+os.path.basename(f)[:-5]+'/meta.json'))
    c=s.get('clouds') or {};q=s.get('satellite') or {};b=s.get('bend') or {};sn=s.get('snow') or {}
    print(os.path.basename(f)[:-5],s['status'],'|',b.get('text'),b.get('visMi'),'| %s %s %.2f %s'%(c.get('source'),c.get('amount'),c.get('cover',-1),c.get('baseM') and round(c['baseM'])),'| sat used',q.get('used'),q.get('mean'),q.get('baseM') and round(q['baseM']),q.get('baseSrc'),q.get('note','')[:38],'|',s['precipSource'],(s.get('radar')or{}).get('echo'),'| fog',(s.get('fog')or{}).get('density'),'| snow',sn.get('source'),'| smoke',(s.get('smoke')or{}).get('density'),'|',m['raw'][19:75])
