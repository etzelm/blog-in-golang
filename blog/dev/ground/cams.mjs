// Every camera of the page, and where it goes under a cloud layer -> cams.json, for packall.py
import fs from "fs"; const B="/home/claude/blog-in-golang/blog/public/js/terrain/";
const {sectionShots,climbShot,underClouds,EXAG}=await import(B+"shots.js"); const {ROUTE_PTS,catmull,drape,waypoints}=await import(B+"route.js"); const F=await import(B+"format.js");
const ab=b=>b.buffer.slice(b.byteOffset,b.byteOffset+b.length); const T="/home/claude/blog-in-golang/blog/public/terrain/"; const L=n=>F.decode(ab(fs.readFileSync(T+n)));
const w=L("terrain-wide.bin"),c=L("terrain-core.bin"); const h=(x,n)=>F.heightAt(c,x,n)||F.heightAt(w,x,n); const pk=JSON.parse(fs.readFileSync(T+"peaks.json")).peaks;
const out=[],seen=new Set(); const put=(q,px)=>{const r=[...q.eye,q.look[0],q.look[1],q.fov,...(px?[px]:[])].map(v=>+v.toFixed(3)),k=r.join(); if(!seen.has(k)){seen.add(k);out.push(r)}};
const all=Object.values(sectionShots(pk)); const p=drape(catmull(ROUTE_PTS,.08),h); for(const m of [9,17]) waypoints(p,m).forEach((q,i)=>all.push(climbShot(q,i)));
for(const q of all) put(q); const n0=out.length; for(const baseKm of [1.6,2,2.4,2.8,3.3,4]) for(const q of all){const u=underClouds(q,{baseKm,over:()=>1},h); if(u!==q&&u.under) put(u)}
// where the recorded days stand (moments.js); on a lookout a drag turns the view, so all round it
const {VIEWS}=await import(B+"moments.js"); const {toKm}=await import(B+"wx.js"); const km=([la,lo,z])=>[...toKm(lo,la,w.lon0,w.lat0),z];
for(const v of Object.values(VIEWS)){const e=km(v.at),t=km(v.to),n=v.stand?6:1; for(let i=0;i<n;i++){const a=2*Math.PI*i/n,x=t[0]-e[0],y=t[1]-e[1]; put({eye:e,look:[e[0]+x*Math.cos(a)-y*Math.sin(a),e[1]+x*Math.sin(a)+y*Math.cos(a)],fov:n>1?60:v.fov},1280)}}
fs.writeFileSync("/home/claude/work/cams.json",JSON.stringify(out)); console.log(n0,out.length);