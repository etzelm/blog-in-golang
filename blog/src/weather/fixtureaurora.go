package weather

import (
	"time"

	"github.com/etzelm/blog-in-golang/src/weather/aurora"
)

// The storm fixture: Bend, 2024-05-10 23:00 PDT, the night the aurora was
// photographed across Oregon. fixtures/kp-20240511.json holds the real Kp
// values of that night (GFZ Potsdam, CC BY 4.0) in SWPC's file shape.
// fixtures/ovation-storm.json is NOT a recording: SWPC does not keep old
// OVATION grids, so it is a constructed grid in the same shape (an oval
// whose edge reaches 48 N), cut to the longitudes the parser reads.
// aurora-quiet uses the same moment with quiet constructed values. The
// station reports are not from that night either: each state has one plain
// made up sky (clear, or overcast for aurora-cloudy) at Bend. Every
// snapshot is labelled fixture.
var stormAt = time.Date(2024, 5, 11, 6, 0, 0, 0, time.UTC)

func (f *fixture) gatherStorm() Inputs {
	in := Inputs{Obs: map[string]*Obs{}, ObsStale: map[string]bool{}, Stale: map[string]bool{}}
	bend := *f.obs["KBDN"]
	bend.Time, bend.Present = stormAt.Add(-12*time.Minute), nil
	bend.Text, bend.Clouds, bend.CloudsRep = "Clear", []CloudLayer{{Amount: "CLR"}}, true
	if f.name == "aurora-cloudy" {
		bend.Text, bend.Clouds = "Overcast", []CloudLayer{{Amount: "OVC", BaseM: f64(1500)}}
	}
	in.Obs["KBDN"] = &bend
	kp, oval := "fixtures/kp-20240511.json", "fixtures/ovation-storm.json"
	if f.name == "aurora-quiet" {
		kp = "fixtures/kp-quiet.json"
	}
	a := &AuroraInput{}
	b, err := fixtureFS.ReadFile(kp)
	if err != nil {
		return in
	}
	if a.Kp, err = aurora.ParseKp(b); err != nil {
		return in
	}
	if stormNow(a.Kp, stormAt) {
		if b, err = fixtureFS.ReadFile(oval); err != nil {
			return in
		}
		if a.Oval, err = aurora.ParseOvation(b); err != nil {
			return in
		}
	}
	in.Aurora = a
	return in
}
