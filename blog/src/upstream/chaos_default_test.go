//go:build !chaos

package upstream

import (
	"net/http"
	"testing"
)

// The default build has no injector. Setting UPSTREAM_CHAOS, even with
// ENV_NAME=dev, changes nothing except one error line in the log.
func TestDefaultBuildIgnoresUpstreamChaos(t *testing.T) {
	h := hook(t)
	t.Setenv("ENV_NAME", "dev")
	t.Setenv("UPSTREAM_CHAOS", "*:status=503;nws-obs:error=1,hang=1,corrupt=1")
	c := NewClient("(test.example, contact@test.example)", "")
	if _, ok := c.http.Transport.(*http.Transport); !ok {
		t.Fatalf("transport is %T, want the plain *http.Transport", c.http.Transport)
	}
	found := false
	for _, e := range h.AllEntries() {
		if e.Message == "UPSTREAM_CHAOS ignored: binary built without the chaos tag" && e.Level.String() == "error" {
			found = true
		}
	}
	if !found {
		t.Fatalf("no error line about the ignored UPSTREAM_CHAOS: %v", h.AllEntries())
	}
	// and calls go through untouched
	s := newStub(t, ok("{}"))
	c.allowHTTP = true
	src := uniqueSource(s.host(), "chaos-default")
	r, err := c.Get(ctx, src, "k", s.srv.URL)
	if err != nil || string(r.Body) != "{}" || r.Stale {
		t.Fatalf("a call was changed: %v %q", err, r.Body)
	}
	if counter(t, "blog_upstream_chaos_injected_total", nil) != 0 {
		t.Fatal("chaos metric present in the default build")
	}
}

func TestDefaultBuildSilentWithoutUpstreamChaos(t *testing.T) {
	h := hook(t)
	t.Setenv("UPSTREAM_CHAOS", "")
	NewClient("(test.example, contact@test.example)", "")
	for _, e := range h.AllEntries() {
		if e.Message == "UPSTREAM_CHAOS ignored: binary built without the chaos tag" {
			t.Fatal("logged without UPSTREAM_CHAOS set")
		}
	}
}
