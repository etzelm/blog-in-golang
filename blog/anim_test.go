package main

import (
	"regexp"
	"strings"
	"testing"
)

// The animation switch and its controls: the hero carries
// data-world-animate="1" (set it to "0" to ship without animation), and the
// pause and time machine buttons, the machine's panel and the line of live
// readings render hidden until world.js shows them.
func TestWorldAnimationSwitchAndControls(t *testing.T) {
	body, _ := renderWorldHome(t)
	hero := regexp.MustCompile(`<section class="container hero[^>]*>`).FindString(body)
	if !strings.Contains(hero, ` data-world-animate="1"`) {
		t.Fatalf("hero must carry the animation switch on: %s", hero)
	}
	for _, want := range []string{
		`<p class="world-time" data-world-time></p>`,
		`<button type="button" class="btn world-timebtn" data-world-time-mode hidden>Time machine</button>`,
		`<div class="world-past" data-world-past role="group" aria-label="Time machine" hidden></div>`,
		`<div class="world-now" data-world-now hidden></div>`,
		`<button type="button" class="btn world-pause" data-world-pause aria-pressed="false" hidden>Pause</button>`,
	} {
		if strings.Count(body, want) != 1 {
			t.Errorf("want exactly one %s", want)
		}
	}
	// the machine's code and its days have versioned addresses: static files are
	// cached for a year
	for _, want := range []string{
		` data-world-moments-src="/public/js/terrain/moments.js\?v=[0-9a-f]+"`,
		` data-world-moments="/public/terrain/moments/index.json\?v=[0-9a-f]+"`,
	} {
		if !regexp.MustCompile(want).MatchString(hero) {
			t.Errorf("hero must carry %s: %s", want, hero)
		}
	}
	ui := body[strings.Index(body, `<div class="world-ui">`):]
	ui = ui[:strings.Index(ui, "data-hero")]
	order := []string{"data-world-past", "data-world-now", "data-world-time>", "data-world-hud", "data-world-time-mode", "data-world-pause", "data-world-reset", "data-explore"}
	last := -1
	for _, k := range order {
		i := strings.Index(ui, k)
		if i <= last {
			t.Fatalf("world controls out of order at %s: %s", k, ui)
		}
		last = i
	}
}
