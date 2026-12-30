package handlers

import "testing"

func TestLiveDemoForOnlyReactRealtor(t *testing.T) {
	d := liveDemoFor(ReactRealtorPostID)
	if d == nil {
		t.Fatal("reactRealtor article must have a live demo")
	}
	if d.Href != "/realtor" || d.Label != "Open the live demo" || d.Heading != "Realtor web app" || d.Text == "" {
		t.Errorf("unexpected live demo: %+v", d)
	}
	for _, id := range []int{0, 1, 2, 4, 5, 99, -1} {
		if liveDemoFor(id) != nil {
			t.Errorf("post %d must not have a live demo", id)
		}
	}
}
