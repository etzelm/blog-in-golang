"""pack.py CAPDIR SHEETS OUT a|b PARTS : one looker's folders, pictures only. a = visits in order, b = every PARTS-th"""
import sys,os,glob,shutil
CAP,SH,OUT,who,P=*sys.argv[1:5],int(sys.argv[5])
cs=sorted(os.path.basename(f)[:-len('-1-opening.jpg')] for f in glob.glob(SH+'/*-1-opening.jpg'))
n=len(cs);parts=[cs[i*n//P:(i+1)*n//P] for i in range(P)] if who=='a' else [cs[i::P] for i in range(P)]
for i,p in enumerate(parts):
    d=f'{OUT}/{who}{i+1}';shutil.rmtree(d,ignore_errors=True);os.makedirs(d+'/sheets')
    for c in p:
        for f in glob.glob(f'{SH}/{c}-*.jpg'):shutil.copy(f,d+'/sheets/')
        os.makedirs(f'{d}/full/{c}')
        for f in glob.glob(f'{CAP}/{c}/*.jpg'):os.link(f,f'{d}/full/{c}/'+os.path.basename(f))
    print(d,len(p))
