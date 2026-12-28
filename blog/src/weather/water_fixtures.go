package weather

import "github.com/etzelm/blog-in-golang/src/weather/flow"

// Water states: clear weather with the recorded gauges and temperatures.
// water-open is as recorded on 2026-12-26 (OWRD 16:30 PST, USGS 00:30Z on
// the 27th, SNOTEL daily means to the 25th). water-frozen is made from it to
// show the other look: every flow two and a half times as large, and every
// day from 1 November 10 degrees C colder. Every other state carries no
// water data.
const (
	frozenFlow  = 2.5
	frozenColdC = 10
	frozenFrom  = 31 // days after 1 October
)

func (f *fixture) fixtureWater(in *Inputs) {
	if f.name != "water-open" && f.name != "water-frozen" {
		return
	}
	read := func(name string) []byte {
		b, err := fixtureFS.ReadFile("fixtures/" + name)
		if err != nil {
			return nil
		}
		return b
	}
	for _, id := range flow.IDs(flow.OWRD) {
		if r, ok, err := flow.ParseOWRD(read("owrd-" + id + ".tsv")); err == nil && ok {
			in.Flow = append(in.Flow, GaugeReading{Reading: r})
		}
	}
	if rs, err := flow.ParseUSGS(read("usgs-flow-20261227.json")); err == nil {
		for _, r := range rs {
			in.Flow = append(in.Flow, GaugeReading{Reading: r})
		}
	}
	s, err := flow.ParseTemps(read("snotel-tavg-20261225.json"))
	if err != nil {
		return
	}
	if f.name == "water-frozen" {
		for i := range in.Flow {
			in.Flow[i].CFS *= frozenFlow
		}
		for i := frozenFrom; i < len(s.C); i++ {
			if s.C[i] != nil {
				v := *s.C[i] - frozenColdC
				s.C[i] = &v
			}
		}
	}
	in.Temps = s
}
