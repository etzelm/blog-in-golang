package handlers

import (
	"html"
	"net/http"
	"strconv"
	"strings"

	"github.com/etzelm/blog-in-golang/src/models"
	"github.com/etzelm/blog-in-golang/src/pagecache"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

// SearchEntry is one place the search box can open: a post, or a part of the
// résumé. Words holds every different word of its text once, in lower case and
// separated by spaces. That finds the place and stays a few KB, where the text
// itself would be ten times that.
type SearchEntry struct {
	Title string `json:"title"`
	Href  string `json:"href"`
	Words string `json:"words"`
}

// SearchIndex answers with the words of every post and of the résumé. The search
// box asks for it once a visitor types. Without the article source it holds the
// résumé alone and is not stored.
func SearchIndex(c *gin.Context) {
	c.Header("Cache-Control", HTMLCacheControl)
	entries := []SearchEntry{}
	if resume, err := models.LoadResume(); err != nil {
		log.WithError(err).Error("SearchIndex: failed to load resume data")
	} else {
		entries = append(entries, resumeEntries(resume)...)
	}
	posts, err := models.ArticleTexts(c.Request.Context())
	if err != nil {
		log.WithError(err).Warn("SearchIndex: without the articles")
		pagecache.MarkDegraded(c)
	}
	for _, p := range posts {
		if p.PostType != "standard" {
			continue
		}
		entries = append(entries, SearchEntry{
			Title: p.PostTitle,
			Href:  "/article/" + strconv.Itoa(p.PostID),
			Words: searchWords(p.PostTitle, string(p.Excerpt), string(p.HTMLHold)),
		})
	}
	c.JSON(http.StatusOK, gin.H{"entries": entries})
}

// resumeEntries lists the sections of the home page that hold résumé text, one
// entry for each job (see the ids in about.html).
func resumeEntries(r *models.Resume) []SearchEntry {
	out := []SearchEntry{}
	if f := r.Featured; f != nil {
		text := []string{f.Title, f.Intro}
		for _, i := range f.Items {
			text = append(text, i.Title, i.Meta, i.Detail)
		}
		out = append(out, SearchEntry{Title: f.Title, Href: "/#featured", Words: searchWords(text...)})
	}
	for i, job := range r.Work {
		title := job.Title
		if job.Company != "" {
			title += ", " + job.Company
		}
		out = append(out, SearchEntry{Title: title, Href: "/#job-" + strconv.Itoa(i), Words: searchWords(workText(job)...)})
	}
	skills, schools := []string{}, []string{}
	for _, s := range r.Skills {
		skills = append(skills, s.Category, s.Items)
	}
	for _, e := range r.Education {
		schools = append(schools, e.Degree, e.School, e.Location)
	}
	return append(out,
		SearchEntry{Title: "Skills", Href: "/#skills", Words: searchWords(skills...)},
		SearchEntry{Title: "My Education", Href: "/#education", Words: searchWords(schools...)})
}

func workText(w models.ResumeWorkEntry) []string {
	text := append([]string{w.Title, w.Company, w.Intro, w.BulletsHeading}, w.Bullets...)
	for _, m := range w.Meta {
		text = append(text, m.Label, m.Value)
	}
	for _, s := range w.SubEntries {
		text = append(text, workText(s)...)
	}
	return text
}

// searchWords returns the different words of some HTML or plain text. A
// compound ("chaos-engineering", "CI/CD") counts whole and in its parts.
func searchWords(texts ...string) string {
	seen := map[string]bool{}
	out := []string{}
	add := func(w string) {
		if w = strings.Trim(w, `.,;:!?()[]{}<>"'“”‘’*=&|/\-–`+"`"); len(w) > 1 && !seen[w] {
			seen[w] = true
			out = append(out, w)
		}
	}
	for _, t := range texts {
		plain := html.UnescapeString(tagPattern.ReplaceAllString(t, " "))
		for _, w := range strings.Fields(strings.ToLower(plain)) {
			add(w)
			for _, part := range strings.FieldsFunc(w, func(r rune) bool { return strings.ContainsRune(`-/(),:"'’=.`, r) }) {
				add(part)
			}
		}
	}
	return strings.Join(out, " ")
}
