package models

import (
	"strings"
	"testing"
	"unicode"
)

// words lowercases s and splits it into words, dropping punctuation, so a
// shortened sentence can be compared with its source word by word.
func words(s string) []string {
	return strings.FieldsFunc(strings.ToLower(s), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '-'
	})
}

// isShortening reports whether short is long with words removed: every word of
// short appears in long, in the same order, and short has fewer words.
func isShortening(short, long string) bool {
	s, l := words(short), words(long)
	if len(s) == 0 || len(s) >= len(l) {
		return false
	}
	i := 0
	for _, w := range l {
		if i < len(s) && s[i] == w {
			i++
		}
	}
	return i == len(s)
}

func TestIsShortening(t *testing.T) {
	cases := []struct {
		short, long string
		want        bool
	}{
		{"An open-source AI agent.", "Maintainer of OpenClaw, an open-source AI agent.", true},
		{"A closed-source AI agent.", "Maintainer of OpenClaw, an open-source AI agent.", false},
		{"agent AI", "an AI agent", false},
		{"an AI agent", "an AI agent", false},
		{"", "an AI agent", false},
	}
	for _, c := range cases {
		if got := isShortening(c.short, c.long); got != c.want {
			t.Errorf("isShortening(%q, %q) = %v, want %v", c.short, c.long, got, c.want)
		}
	}
}

// TestFeaturedPDFDetailOnlyShortens guards the PDF-only wording: it may drop
// words from the website's detail to keep the PDF on one page, never add any.
func TestFeaturedPDFDetailOnlyShortens(t *testing.T) {
	r, err := LoadResumeFrom("../../data/resume.json")
	if err != nil {
		t.Fatal(err)
	}
	if r.Featured == nil {
		return // no featured block: nothing to check
	}
	for _, it := range r.Featured.Items {
		if it.PDF == nil || it.PDF.Detail == "" {
			continue
		}
		if !isShortening(it.PDF.Detail, it.Detail) {
			t.Errorf("featured %q: pdf.detail %q is not detail %q with words removed", it.Title, it.PDF.Detail, it.Detail)
		}
	}
}

// The PDF has room for the four entries it was laid out with. What was added
// for the website says so, or the one page overflows in the release.
func TestFeaturedPDFKeepsItsFourEntries(t *testing.T) {
	r, err := LoadResumeFrom("../../data/resume.json")
	if err != nil {
		t.Fatal(err)
	}
	if r.Featured == nil {
		return
	}
	printed := []string{}
	for _, it := range r.Featured.Items {
		if it.PDF == nil || it.PDF.Include == nil || *it.PDF.Include {
			printed = append(printed, it.Title)
		}
	}
	if len(printed) != 4 {
		t.Errorf("the PDF prints %d entries, want 4: %v", len(printed), printed)
	}
}
