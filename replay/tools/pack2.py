"""pack2.py CAPDIR SHEETS OUT NAME VISIT... : one reader's folder, pictures only"""
import sys,os,glob,shutil
CAP,SH,OUT,name,*cs=sys.argv[1:]
d=f'{OUT}/{name}';os.makedirs(d+'/sheets');os.makedirs(d+'/scratch')
for c in cs:
    for f in glob.glob(f'{SH}/{c}-*.jpg'):shutil.copy(f,d+'/sheets/')
    os.makedirs(f'{d}/full/{c}')
    for f in glob.glob(f'{CAP}/{c}/*.jpg'):os.link(f,f'{d}/full/{c}/'+os.path.basename(f))
print(d,len(cs))
