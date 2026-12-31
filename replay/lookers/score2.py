"""score2.py: both sides' lists in common kinds, and how many kinds are probably left (Chapman)"""
import json,math
M={
'a1':"streaks neon skyswap skillsempty nightwhite nameflip boxbig blankcloud labelsnothing panelpeaks tumble darkname dotonlabel labelpile trees smoothcones washedsnow nightdark smokecloud lakes midchange jobtitle strayspecks orangerock words menughost unnamed routebroken labeledge nightwhite oldtime snowpop separators emptycard",
'a2':"skyswap nameflip nightwhite panelpeaks trees hazelake hazelake labelsnothing streaks routecloud jobtag whiteband nightdark jobtitle mountjump groundblur labelpile routebroken clouds midchange snowstep chartbig linesvanish oldtime menughost unnamed lonedot smudge orangerock routeshine noword darkname lakes offcentre widewhite placetag palelines skilledge emptycard slash autobutton",
'a3':"fogblank labelsnothing nightwhite fadepop skyswap nameflip jobtitle streaks trees routecloud panelpeaks labelpile nomountains clouds clouds placetag darkground words mountjump lakes snowstep widewhite menughost routebroken jobahead introcut emptycard glow smalltext words smoothcones darkname sundot footercut",
'a4':"clouds trees nameflip jobtitle snowstep trees nightwhite skyswap routecloud lakes words routebroken ghostrange panelpeaks labelpile datesliced snowpop glow hazelake darkground labelsnothing placetag nightdark streaks moon mesh darkname lonedot oldtime linesvanish fadepop routeshine cloudpoints buttonsheader capitals boxbig",
'b1':"skyswap nameflip darkname labelsnothing routecloud streaks midchange panelpeaks skillsempty nightwhite words glarecards nightdark nomountains jobtitle trees lakes lavalakes glow routebroken clouds groundblur mountjump skyflash jobtag tumble labelpile dotonlabel menughost smokecloud strayspecks washedsnow placetag widewhite capitals smalltext boxbig dotsabove scribble",
'b2':"skyswap nightwhite jobtitle trees labelsnothing routebroken panelpeaks labelpile neon darkname mountjump streaks boxbig placetag groundblur unnamed lonedot nomountains tumble menughost words clouds nightdark nameflip moonthrough linesvanish searchblock jobtag blockysky buttonsheader",
'b3':"skyswap fogblank nameflip labelsnothing trees snowstep routecloud clouds darkground nightwhite groundblur glow panelpeaks labelpile jobtitle menughost blankcloud nightdark mountjump snowpop darkname routebroken dotonlabel buttonsheader unnamed words routeshine emptycard smalltext sundot clouds nomountains nomountains placetag glarecards footercut widewhite mapbutton boxbig skilledge",
'b5':"clouds skyswap nameflip nightwhite trees blueband routecloud snowstep routebroken labelsnothing labelpile panelpeaks lakes words jobtitle datesliced snowpop ghostrange trees blankcloud streaks mesh hazelake nomountains nightdark mountjump groundblur dotonlabel linesvanish buttonsheader lonedot capitals fadepop introcut oldtime dotsabove dotsabove darkname moon snow72 skilledge noword",
}
M['b4']="clouds streaks labelsnothing skyswap nightwhite mountjump darkname blockysky nightdark panelpeaks dotonlabel labelpile lonedot routebroken routecloud jobtag lakes trees hazelake darkground glarecards emptycard linesvanish words unnamed jobahead groundblur whiteband placetag buttonsheader jobtitle chartbig yearscrowded smalltext widewhite boxbig routeshine mapbutton"
M['a5']="labelsnothing jobtitle skyswap panelpeaks desertstrips darkground mountjump snowpop menughost buttonsheader nightdark routebroken labelpile glow smoothcones words lonedot nomountains lakes trees dotsabove skyswap darkname smalltext oldtime"
M['b6']="skyswap mountjump labelsnothing desertstrips labelpile routebroken jobtitle panelpeaks ghostrange fadedpeaks menughost flatsmoke darkname glow clouds snowstep darkground midchange lonedot linesvanish emptycard smalltext trees searchblock linesvanish nomountains placetag nightwhite nosnowfall words snow72 autobutton noword moon"
# the artefacts of the test set-up, not faults of the site
SET=set("skillsempty menughost blockysky".split())
SAME={'dotonlabel':'labelpile','flatsmoke':'smoothcones','groundblur':'smoothcones','fadepop':'nightwhite','datesliced':'jobtitle','chartbig':'introcut','boxbig':'boxbig','skyflash':'skyswap','ghostrange':'mountjump','snowpop':'snowpop','blankcloud':'fogblank'}
def side(p):
    s=set()
    for k,v in M.items():
        if k[0]==p:s|={SAME.get(x,x) for x in v.split()}-SET
    return s
if __name__=='__main__':
    A,B=side('a'),side('b');m=A&B;n1,n2,k=len(A),len(B),len(m);N=(n1+1)*(n2+1)/(k+1)-1
    v=(n1+1)*(n2+1)*(n1-k)*(n2-k)/((k+1)**2*(k+2));s=math.sqrt(v);seen=len(A|B)
    print(f'A {n1}, B {n2}, both {k}, seen {seen}; Chapman {N:.1f} +- {1.96*s:.1f}; unseen {N-seen:.1f} (to {N+1.96*s-seen:.1f})')
    print('only A',sorted(A-B));print('only B',sorted(B-A));print('both',sorted(m))
    # serious ones only
    H={}
    for a in M:
        for e,t in zip(json.load(open(f'/home/user/g/looks/{a}/list.json')),M[a].split()):
            t=SAME.get(t,t);H[t]=max(H.get(t,0),e['how_bad'])
    A3={x for x in A if H[x]>=3};B3={x for x in B if H[x]>=3};k=len(A3&B3);N=(len(A3)+1)*(len(B3)+1)/(k+1)-1;print('3 and up',len(A3),len(B3),k,len(A3|B3),round(N,1),sorted((A3|B3)-(A3&B3)))
    from collections import Counter
    c=Counter()
    for a in M:
        for t in {SAME.get(x,x) for x in M[a].split()}-SET:c[t]+=1
    f1=[t for t in c if c[t]==1];f2=[t for t in c if c[t]==2];S=len(c);m_=len(M)
    print('Chao2 over',m_,'reader parts:',S,'+',round((m_-1)/m_*len(f1)*(len(f1)-1)/(2*(len(f2)+1)),1),'once',f1)
    P={'a':set(),'b':set()}
    for a in M:
        for e,t in zip(json.load(open(f'/home/user/g/looks/{a}/list.json')),M[a].split()):
            t=SAME.get(t,t)
            if t not in SET:
                for v in e['visits']:P[a[0]].add((t,v))
    a,b=len(P['a']),len(P['b']);k=len(P['a']&P['b']);print('kind x visit',a,b,k,'seen',len(P['a']|P['b']),'est',round((a+1)*(b+1)/(k+1)-1))
