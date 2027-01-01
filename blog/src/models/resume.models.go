package models

import (
	"encoding/json"
	"os"
	"strings"
)

// Resume is the single source of truth for both the public "about" page
// (rendered by handlers.AboutPage from blog/templates/about.html) and the
// distributed PDF résumé (rendered by blog/data/resume.typ via Typst). Edit
// blog/data/resume.json and BOTH outputs update — see blog/data/README.md.
type Resume struct {
	Basics    ResumeBasics      `json:"basics"`
	Education []ResumeEducation `json:"education"`
	Skills    []ResumeSkill     `json:"skills"`
	Work      []ResumeWorkEntry `json:"work"`
	Summary   string            `json:"summary"`
	// Featured is an optional lead section shown first after the hero (and
	// after the summary in the PDF). Nil when resume.json has no "featured".
	Featured *ResumeFeatured `json:"featured"`
}

// ResumeBasics holds name + contact details. Used by the PDF header; the web
// page sources name/social links from header.html instead.
type ResumeBasics struct {
	Name     string `json:"name"`
	Label    string `json:"label"`
	Email    string `json:"email"`
	Blog     string `json:"blog"`
	LinkedIn string `json:"linkedin"`
	GitHub   string `json:"github"`
	// Keywords are the subjects of the résumé: the PDF's keywords and the
	// knowsAbout of the Person on the home page (see src/seo).
	Keywords []string `json:"keywords"`
}

// ResumeEducation is one school entry. AttendedShort ("June '15 to March '18")
// feeds the web layout; Dates ("June 2015 - March 2018") feeds the PDF.
type ResumeEducation struct {
	Degree        string `json:"degree"`
	School        string `json:"school"`
	Location      string `json:"location"`
	AttendedShort string `json:"attendedShort"`
	Dates         string `json:"dates"`
}

// ResumeSkill is one "Category: items" row. Rendered on the PDF only.
type ResumeSkill struct {
	Category string `json:"category"`
	Items    string `json:"items"`
}

// ResumeMeta is one right-aligned "Label: Value" row under a work entry on the
// web page (Department, Main Languages, Operating Costs Reduced, …).
// List splits Items ("Go, Kubernetes (AKS, GKE), Docker") into trimmed
// entries. Only commas outside parentheses separate entries, so
// "Kubernetes (AKS, GKE)" stays one entry. A stray ")" never takes the depth
// below zero, and an unclosed "(" keeps the rest of the string in one entry.
func (s ResumeSkill) List() []string {
	out := []string{}
	depth, start := 0, 0
	add := func(item string) {
		if item = strings.TrimSpace(item); item != "" {
			out = append(out, item)
		}
	}
	for i, r := range s.Items {
		switch r {
		case '(':
			depth++
		case ')':
			if depth > 0 {
				depth--
			}
		case ',':
			if depth == 0 {
				add(s.Items[start:i])
				start = i + 1
			}
		}
	}
	add(s.Items[start:])
	return out
}

type ResumeMeta struct {
	Label string `json:"label"`
	Value string `json:"value"`
}

// ResumeWorkEntry is one job. The web page uses the detailed fields (Meta +
// Bullets + SubEntries); the PDF uses Title/Company/Dates + PDF.Bullets so the
// one-pager stays tight while the web bio stays rich.
type ResumeWorkEntry struct {
	Company        string            `json:"company"`
	Title          string            `json:"title"`
	Dates          string            `json:"dates"`
	BoldTitle      bool              `json:"boldTitle"`
	HeaderOnly     bool              `json:"headerOnly"`
	Intro          string            `json:"intro"`
	Meta           []ResumeMeta      `json:"meta"`
	BulletsHeading string            `json:"bulletsHeading"`
	BulletsFloat   bool              `json:"bulletsFloat"`
	Bullets        []string          `json:"bullets"`
	SubEntries     []ResumeWorkEntry `json:"subEntries"`
	PDF            *ResumePDF        `json:"pdf"`
}

// ResumePDF carries the tight, one-page variant of a work entry's bullets.
// Include=false drops the entry from the PDF entirely (e.g. the internship).
type ResumePDF struct {
	Include bool     `json:"include"`
	Bullets []string `json:"bullets"`
}

// ResumeDataPath is the default location of the résumé data file, relative to
// the process working directory — the same convention LoadHTMLGlob("templates/*")
// and ./public use (blog/ in dev and tests, /app in the container).
const ResumeDataPath = "data/resume.json"

// ResumeFeatured is the optional lead section: a title, an optional intro
// and a short list of items, each with a title, meta (role), detail and link.
type ResumeFeatured struct {
	Title string               `json:"title"`
	Intro string               `json:"intro"`
	Items []ResumeFeaturedItem `json:"items"`
}

// ResumeFeaturedItem is one entry of the lead section.
type ResumeFeaturedItem struct {
	Title  string `json:"title"`
	Meta   string `json:"meta"`
	Detail string `json:"detail"`
	Link   string `json:"link"`
	// PDF optionally carries a shorter wording of Detail for the one-page PDF.
	// The website always shows Detail.
	PDF *ResumeFeaturedPDF `json:"pdf"`
}

// ResumeFeaturedPDF is the PDF-only short form of a featured item. Detail must
// be Detail with words removed, never new wording (see the model tests).
type ResumeFeaturedPDF struct {
	// Include is false for an item that is on the website only.
	Include *bool  `json:"include"`
	Detail  string `json:"detail"`
}

// LoadResume reads and parses the résumé data file from ResumeDataPath.
func LoadResume() (*Resume, error) {
	return LoadResumeFrom(ResumeDataPath)
}

// LoadResumeFrom reads and parses a résumé data file from an explicit path.
func LoadResumeFrom(path string) (*Resume, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var r Resume
	if err := json.Unmarshal(raw, &r); err != nil {
		return nil, err
	}
	return &r, nil
}
