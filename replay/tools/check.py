"""Independent count of the pairs a case list draws: check.py cases.json hours.json"""
import json,sys,collections
C=json.load(open(sys.argv[1]));H=json.load(open(sys.argv[2]))
K=['light','sky','ground','smoke','precip','theme','view','browser','quality','data','net']
lev={k:sorted({r[k] for r in C}) for k in K};seen=collections.Counter()
for r in C:
    for i in range(len(K)):
        for j in range(i+1,len(K)):seen[K[i],r[K[i]],K[j],r[K[j]]]+=1
tot=miss=0;out=[]
for i in range(len(K)):
    for j in range(i+1,len(K)):
        for a in lev[K[i]]:
            for b in lev[K[j]]:
                tot+=1
                if not seen[K[i],a,K[j],b]:miss+=1;out.append('%s=%s with %s=%s'%(K[i],a,K[j],b))
print('levels',{k:len(v) for k,v in lev.items()});print(tot,'pairs in all,',tot-miss,'drawn,',miss,'not');print('\n'.join(out))
