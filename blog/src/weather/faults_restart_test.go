package weather

import (
	"net/http"
	"testing"
	"time"
)

// A restart with a warm disk cache while every upstream hangs after its
// headers: the first answer comes within the deadline with the stored data
// marked stale, not "warming". Found by the chaos walk (scenario all-hang).
// Without a disk cache the same outage still answers "warming".
func TestFaultRestartWarmCacheUpstreamHangs(t *testing.T) {
	shortTimeouts(t, 3*faultBudget) // the hang outlasts the answer budget
	hang := func(e *faultEnv) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(200)
			w.(http.Flusher).Flush()
			select {
			case <-r.Context().Done():
			case <-e.stop:
			}
		}
	}

	dir := t.TempDir()
	e1 := newFaultEnv(t, envOpts{dir: dir})
	e1.warm()
	e2 := newFaultEnv(t, envOpts{dir: dir, clk: e1.clk})
	e2.setHandler(hang(e2))
	e2.clk.add(10 * time.Minute) // every entry due, all still inside MaxStale
	snap, d := e2.get()
	if d > faultDeadline {
		t.Fatalf("answer took %s, deadline %s", d, faultDeadline)
	}
	if snap.Reason == "warming" || snap.Status != "partial" || snap.Bend == nil || snap.Radar == nil {
		t.Fatalf("warm restart during a hang: status=%s reason=%s bend=%v radar=%v", snap.Status, snap.Reason, snap.Bend != nil, snap.Radar != nil)
	}
	if !snap.Bend.Stale || !snap.Radar.Stale {
		t.Fatalf("stored data not marked stale: bend=%v radar=%v", snap.Bend.Stale, snap.Radar.Stale)
	}
	if e2.calls() == 0 {
		t.Fatal("no refresh was attempted")
	}
	// the next visitor is answered from memory
	if _, d := e2.get(); d > memDeadline {
		t.Fatalf("second answer took %s", d)
	}

	cold := newFaultEnv(t)
	cold.setHandler(hang(cold))
	snap, d = cold.get()
	if d > faultDeadline || snap.Status != "unavailable" || snap.Reason != "warming" {
		t.Fatalf("cold start during a hang: %s %s after %s", snap.Status, snap.Reason, d)
	}
}
