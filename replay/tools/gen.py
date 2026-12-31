"""Pairwise cases. Weather factors come only as real hours; the visitor's side
is free. AETG-style greedy: each new row is the candidate that covers most
uncovered pairs. check.py counts the coverage separately."""
import json,sys,random,itertools
random.seed(int(sys.argv[3]) if len(sys.argv)>3 else 7)
H=json.load(open(sys.argv[1]));W=['light','sky','ground','smoke','precip']
V=dict(theme=['dark','light','system'],view=['phone','phoneland','tablet','short','laptop','desktop','wide'],browser=['chromium','firefox','webkit'],quality=['auto','medium','low','still'],data=['fresh','late','missing','nosat','oldobs'],net=['fast','slow'])
COST=dict(chromium=0,firefox=1.2,webkit=1.2)
F=W+list(V)
def ok(r):
    # a phone starts on the lowest tier and is never raised above what a coarse pointer allows; Firefox can't imitate a touch screen
    return not(r['browser']=='firefox' and r['view'] in('phoneland','tablet'))
def pairs(r):return {(a,r[a],b,r[b]) for a,b in itertools.combinations(F,2)}
real={}
for h in H:
    for p in {(a,h[a],b,h[b]) for a,b in itertools.combinations(W,2)}:real.setdefault(p,0)
need=set(real)
for a,b in itertools.combinations(F,2):
    if a in W and b in W:continue
    A=V.get(a) or sorted({h[a] for h in H});B=V[b]
    for x in A:
        for y in B:
            if {a,b}=={'view','browser'} and not ok({'browser':y if b=='browser' else x,'view':x if a=='view' else y}):continue
            need.add((a,x,b,y))
rows=[];un=set(need);left=list(H)
def cand(h):
    r={k:h[k] for k in W};r['hour']=h['hour']
    return r
def fill(h,seed=()):
    """factors in random order, each the level that covers most uncovered pairs with what is set"""
    best=None
    for _ in range(12):
        r=cand(h);r.update(seed);ks=[k for k in V if k not in dict(seed)];random.shuffle(ks)
        for k in ks:
            sc=[]
            for v in V[k]:
                q={**r,k:v}
                if 'browser' in q and 'view' in q and not ok(q):continue
                n=sum(1 for o in F if o in r and ((o,r[o],k,v) in un or (k,v,o,r[o]) in un))
                sc.append((n-(COST[v] if k=='browser' else 0)+random.random()*.5,v))
            r[k]=max(sc)[1]
        s=len(pairs(r)&un)-COST[r['browser']]
        if best is None or s>best[0]:best=(s,r)
    return best
while left or un:
    if left:
        h,(s,r)=max(((h,fill(h)) for h in random.sample(left,min(6,len(left)))),key=lambda x:x[1][0]);left.remove(h)
    else:
        a,x,b,y=random.choice(sorted(un));want={a:x,b:y}
        hs=[h for h in H if all(h[k]==v for k,v in want.items() if k in W)]
        s,r=max((fill(h,tuple((k,v) for k,v in want.items() if k in V)) for h in random.sample(hs,min(6,len(hs)))),key=lambda x:x[0])
    rows.append(r);un-=pairs(r)
for i,r in enumerate(rows):r['id']='c%03d'%(i+1)
json.dump(rows,open(sys.argv[2],'w'),indent=0);print(len(rows),'cases',len(need),'pairs')
