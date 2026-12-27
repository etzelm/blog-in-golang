package weather

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	log "github.com/sirupsen/logrus"
	logtest "github.com/sirupsen/logrus/hooks/test"
)

// Fixture data is never reported as live, and its timestamps are the
// recorded provider timestamps, not shifted to look current.
func TestFixtureIsNeverLiveAndKeepsRecordedTimes(t *testing.T) {
	for _, name := range []string{"clear", "rain", "overcast"} {
		p, _ := fixtureProvider(name)
		s := newService(p, "fixture:"+name)
		s.now = func() time.Time { return time.Date(2027, 3, 1, 12, 0, 0, 0, time.UTC) }
		w := get(router(s))
		var snap Snapshot
		if err := json.Unmarshal(w.Body.Bytes(), &snap); err != nil {
			t.Fatal(err)
		}
		if snap.Status != "fixture" || snap.Fixture != name {
			t.Fatalf("%s: status %q fixture %q", name, snap.Status, snap.Fixture)
		}
		if got := snap.Bend.Time.UTC().Format(time.RFC3339); got != "2026-12-27T00:35:00Z" {
			t.Fatalf("%s: KBDN time %s, want the recorded 2026-12-27T00:35:00Z", name, got)
		}
		if !snap.Now.Equal(time.Date(2026, 12, 27, 0, 47, 0, 0, time.UTC)) {
			t.Fatalf("%s: snapshot time %s is not the recorded moment", name, snap.Now)
		}
		for _, st := range snap.Stations {
			if st.Time.Second() != 0 || st.Time.Nanosecond() != 0 {
				t.Fatalf("%s: %s time %s carries synthesized fractions", name, st.ID, st.Time)
			}
		}
	}
	p, _ := fixtureProvider("unavailable")
	if w := get(router(newService(p, "fixture:unavailable"))); !strings.Contains(w.Body.String(), `"status":"unavailable"`) {
		t.Fatalf("unavailable fixture: %s", w.Body.String())
	}
}

func TestFixtureModesWarnLoudly(t *testing.T) {
	hook := logtest.NewGlobal()
	defer hook.Reset()
	for _, mode := range []string{"fixtures", "fixture:rain"} {
		hook.Reset()
		t.Setenv("WEATHER", mode)
		FromEnv("")
		found := false
		for _, e := range hook.AllEntries() {
			if e.Level == log.WarnLevel && strings.Contains(e.Message, "WEATHER FIXTURES ACTIVE") {
				found = true
			}
		}
		if !found {
			t.Fatalf("%s: no loud warning", mode)
		}
	}
	hook.Reset()
	t.Setenv("WEATHER", "live")
	t.Setenv("WEATHER_CACHE_DIR", t.TempDir())
	FromEnv("(x, y)")
	for _, e := range hook.AllEntries() {
		if strings.Contains(e.Message, "FIXTURES") {
			t.Fatal("live mode logged a fixture warning")
		}
	}
}
