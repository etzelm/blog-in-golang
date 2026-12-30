#!/usr/bin/env python3
"""Fetch public weather files for the glance check: NOAA HMS smoke polygons,
NOAA SNODAS snow depth (only the depth member of each day's tar, by byte
range) and USDA SNOTEL readings. Writes to raw/. Standard library and curl
only; polite: one request at a time, files already there are skipped."""
import datetime as dt, gzip, json, os, subprocess, sys, time
here = os.path.dirname(os.path.abspath(__file__)); raw = os.path.join(here, "raw"); os.makedirs(raw, exist_ok=True)
UA = "blog-weather-check/1.0"
log = []
def curl(url, rng=None):
    a = ["curl", "-sS", "-f", "-L", "--retry", "2", "--max-time", "90", "-A", UA]
    if rng: a += ["-r", "%d-%d" % rng]
    time.sleep(0.2)
    p = subprocess.run(a + [url], capture_output=True)
    if p.returncode: raise RuntimeError("%s: %s" % (url.split("/")[-1][:60], p.stderr.decode()[-120:].strip()))
    if rng and len(p.stdout) > rng[1] - rng[0] + 1: raise RuntimeError("range ignored")
    return p.stdout
def keep(name, f):
    path = os.path.join(raw, name)
    if os.path.exists(path): return
    try: b = f()
    except Exception as e: log.append("MISSING %s (%s)" % (name, e)); return
    open(path, "wb").write(b); log.append("ok %s %d" % (name, len(b)))
def snodas(d):
    u = "https://noaadata.apps.nsidc.org/NOAA/G02158/masked/%s/%s/SNODAS_%s.tar" % (d.strftime("%Y"), d.strftime("%m_%b"), d.strftime("%Y%m%d"))
    at = 0
    for _ in range(20):
        h = curl(u, (at, at + 511)); name = h[:100].split(b"\0")[0].decode(); size = int(h[124:135].split(b"\0")[0].strip(), 8)
        if name.startswith("us_ssmv11036") and ".dat" in name:
            return h + curl(u, (at + 512, at + 511 + size)) + b"\0" * (-size % 512) + b"\0" * 1024
        at += 512 + (size + 511) // 512 * 512
    raise RuntimeError("no depth member")
hours = [dt.datetime.fromisoformat(t[:19]) for t in json.load(open(os.path.join(here, "hours.json")))]
for d in sorted({(t - dt.timedelta(hours=3)).date() for t in hours}):
    s = d.strftime("%Y%m%d")
    keep("hms_smoke%s.kml.gz" % s, lambda: gzip.compress(curl("https://satepsanone.nesdis.noaa.gov/pub/FIRE/web/HMS/Smoke_Polygons/KML/%s/%s/hms_smoke%s.kml" % (s[:4], s[4:6], s))))
for d in sorted({(t - dt.timedelta(hours=15)).date() for t in hours}):
    keep("snodas_%s.tar" % d.strftime("%Y%m%d"), lambda: snodas(d))
T = "1167,552,733,1166,619,526,719,545,815,671".split(",")
for t in hours:
    e = t - dt.timedelta(hours=8)
    q = lambda x: x.strftime("%Y-%m-%d%%20%H:00")
    keep("snotel_%s.json" % t.strftime("%Y%m%dT%H%M"), lambda: curl("https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data?stationTriplets=%s&elements=SNWD,TOBS&duration=HOURLY&beginDate=%s&endDate=%s" % (",".join(x + ":OR:SNTL" for x in T), q(e - dt.timedelta(hours=6)), q(e))))
open(os.path.join(raw, "LOG.txt"), "a").write("\n".join(log) + "\n")
bad = [x for x in log if x.startswith("MISSING")]
print("%d fetched, %d missing" % (len(log) - len(bad), len(bad))); print("\n".join(bad[:12]))
