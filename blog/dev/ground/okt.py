import glob,os,numpy as np; from multiprocessing import Pool
def f(p):
  try: d=np.load(p); [d[k].shape for k in d.files]; return None
  except Exception: os.remove(p); return p
if __name__=='__main__':
  with Pool(4) as q: print('broken',[r for r in q.map(f,glob.glob('/home/claude/work/tiles/*.npz'),8) if r])
