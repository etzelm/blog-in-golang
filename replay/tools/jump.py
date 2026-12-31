"""jump.py CAPDIR... : the largest change between two frames in a row, for each visit"""
import json,sys,os,glob,numpy as np
from PIL import Image
for q in sys.argv[1:]:
    for f in sorted(glob.glob(q+'/*/done.json')):
        d=os.path.dirname(f);p=None;o=[]
        for r in json.load(open(f))['recs']:
            g=f"{d}/{r['n']}.jpg"
            if r['n'][0]!='t' or not os.path.exists(g):continue
            a=np.asarray(Image.open(g).convert('L').resize((60,40)),float)
            if p is not None:o.append((round(float(abs(a-p).mean()),1),r['n'],r['ds'].get('worldWx')))
            p=a
        print(d[-10:],sorted(o,key=lambda x:-x[0])[:5])
