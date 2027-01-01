package handlers

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/attributevalue"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"github.com/etzelm/blog-in-golang/src/models"
	"github.com/etzelm/blog-in-golang/src/pagecache"
	"github.com/etzelm/blog-in-golang/src/pulls"
	"github.com/etzelm/blog-in-golang/src/seo"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

// HTMLCacheControl is sent with the cached HTML pages. Browsers revalidate
// every time (max-age=0), so a deploy shows up on the next visit; the CDN may
// keep a copy until the deploy's CloudFront invalidation (/*). The long CDN
// lifetime is safe because only complete 200 renders are cached (see
// src/pagecache) and degraded pages are sent with no-store; it also keeps the
// site up at the edge while the origin is down. The server's own page cache
// keeps a page for an hour. Static files under /public keep their one-year
// immutable caching (content-hashed URLs).
const HTMLCacheControl = "public, max-age=0, s-maxage=31536000, must-revalidate"

// HomeCacheControl is HTMLCacheControl for the home page, whose text carries a
// number that changes between deploys (MergedPulls). The CDN asks again after
// an hour. stale-if-error keeps the page up at the edge for the same year
// while the origin is down, which must-revalidate would forbid.
const HomeCacheControl = "public, max-age=0, s-maxage=3600, stale-if-error=31536000"

// MergedPulls is the current number of merged pull requests for the résumé
// text, 0 while unknown (the text in resume.json is shown then). Package
// pulls keeps it current; the server connects the two.
var MergedPulls atomic.Int64

// createAWSConfig creates the AWS configuration with the shared bounded
// retry and timeout settings (see models.AWSConfigOptions).
func createAWSConfig(ctx context.Context) (aws.Config, error) {
	return config.LoadDefaultConfig(ctx, models.AWSConfigOptions()...)
}

// createDynamoDBClient creates a DynamoDB client with proper configuration
func createDynamoDBClient(ctx context.Context) (*dynamodb.Client, error) {
	cfg, err := createAWSConfig(ctx)
	if err != nil {
		return nil, err
	}
	return dynamodb.NewFromConfig(cfg), nil
}

// PostPage : Gets All Article Panels and Dynamically Displays index.html Template
func PostPage(c *gin.Context) {
	c.Header("Cache-Control", HTMLCacheControl)
	panels, err := models.ArticlePanels(c.Request.Context())
	if err != nil {
		log.WithError(err).Error("PostPage: articles unavailable")
		renderUnavailable(c)
		return
	}

	// Call the HTML method of the Context to render a template
	c.HTML(
		// Set the HTTP status to 200 (OK)
		http.StatusOK,
		// Use the index.html template
		"index.html",
		// Pass the data that the page uses
		gin.H{
			"title":       "Blog Posts",
			"payload":     panels,
			"nav":         "posts",
			"categories":  uniqueCategories(panels),
			"head":        seo.PostsHead(),
			"description": "Writing by Mitchell Etzel on distributed systems, cloud infrastructure and the projects behind this site.",
		},
	)

}

// CategoryPage : Gets Category Article Panels and Dynamically Displays index.html Template
func CategoryPage(c *gin.Context) {
	c.Header("Cache-Control", HTMLCacheControl)
	if category := c.Param("category"); category != "" {
		panels, err := models.CategoryArticlePanels(c.Request.Context(), category)
		if err != nil {
			log.WithError(err).Error("CategoryPage: articles unavailable")
			renderUnavailable(c)
			return
		}
		if len(panels) <= 0 {
			// If an invalid category is specified in the URL, abort with an error
			renderErrorPage(c, 404, "404 (Not Found)", "Please provide a valid category")
			return
		}

		// Call the HTML method of the Context to render a template
		c.HTML(
			// Set the HTTP status to 200 (OK)
			http.StatusOK,
			// Use the index.html template
			"index.html",
			// Pass the data that the page uses
			gin.H{
				"payload":     panels,
				"category":    category,
				"title":       category,
				"IsCategory":  true,
				"nav":         "posts",
				"categories":  uniqueCategories(allPanelsOrDegrade(c)),
				"head":        seo.CategoryHead(category),
				"description": "Posts by Mitchell Etzel in the " + category + " category.",
			},
		)

	} else {
		// If an invalid category is specified in the URL, abort with an error
		renderErrorPage(c, 404, "404 (Not Found)", "Please provide a valid category")
	}

}

// ReactRealtorPostID is the stable PostID of the reactRealtor article (see
// daemon/articles/reactRealtor). Only that post carries the live demo links.
const ReactRealtorPostID = 3

// LiveDemo describes the call to action shown on the reactRealtor article.
type LiveDemo struct {
	Href    string
	Label   string
	Heading string
	Text    string
}

// liveDemoFor returns the live demo call to action for the reactRealtor
// article and nil for every other post.
func liveDemoFor(postID int) *LiveDemo {
	if postID != ReactRealtorPostID {
		return nil
	}
	return &LiveDemo{
		Href:    "/realtor",
		Label:   "Open the live demo",
		Heading: "Realtor web app",
		Text:    "React and Vite front end served by this site's Go server.",
	}
}

// ArticlePage : Queries DynamoDB for a Specific Article and Dynamically Displays article.html
func ArticlePage(c *gin.Context) {
	c.Header("Cache-Control", HTMLCacheControl)
	// Check if the article ID is valid
	if articleID, err := strconv.Atoi(c.Param("article_id")); err == nil {
		// Check if the article exists
		article, err := models.ArticleByID(c.Request.Context(), articleID)
		if err != nil && !errors.Is(err, models.ErrNotFound) {
			// The source could not answer, so the article may well exist:
			// 503, not 404. The page cache serves a stored copy instead when
			// it has one.
			log.WithError(err).Error("ArticlePage: article source unavailable")
			renderUnavailable(c)
			return
		}
		if err == nil {
			// Check the post type for appropriateness
			if article.PostType != "quote" && article.PostType != "" {
				newer, older := neighbors(allPanelsOrDegrade(c), article.PostID)
				// Call the HTML method of the Context to render a template
				c.HTML(
					// Set the HTTP status to 200 (OK)
					http.StatusOK,
					// Use the index.html template
					"article.html",
					// Pass the data that the page uses
					gin.H{
						"title":          article.ShortTitle,
						"payload":        article,
						"nav":            "posts",
						"ogType":         "article",
						"description":    article.Excerpt,
						"readingMinutes": readingMinutes(string(article.HTMLHold)),
						"newer":          newer,
						"older":          older,
						"liveDemo":       liveDemoFor(article.PostID),
						"head":           seo.ArticleHead(article),
					},
				)
			} else {
				// If the article is not appropriate, abort with an error
				renderErrorPage(c, 401, "401 (Unauthorized)", "Please provide a valid Article ID.")
			}
		} else {
			// If the article is not found, abort with an error
			renderErrorPage(c, 404, "404 (Not Found)", "Please provide a valid Article ID.")
		}
	} else {
		// If an invalid article ID is specified in the URL, abort with an error
		renderErrorPage(c, 404, "404 (Not Found)", "Please provide a valid Article ID.")
	}
}

// AboutPage : Renders the about.html résumé page from the resume.json single
// source of truth (shared with the distributed PDF — see blog/data/resume.json).
func AboutPage(c *gin.Context) {
	c.Header("Cache-Control", HomeCacheControl)
	// Load the résumé data. On failure, log and fall back to an empty Resume so
	// the home page still renders (degraded) rather than 500-ing — the static
	// intro/photo/headers come from the template, not the data file.
	resume, err := models.LoadResume()
	if err != nil {
		log.WithError(err).Error("AboutPage: failed to load resume data; rendering without work history")
		resume = &models.Resume{}
	}
	pulls.FillResume(resume, int(MergedPulls.Load()))
	// The hero terrain is decoration: without its data the page renders the
	// plain round 2 hero.
	terrain, err := models.LoadTerrain(models.TerrainDir)
	if err != nil {
		log.WithError(err).Warn("AboutPage: no terrain data; rendering the hero without it")
		terrain = nil
	}
	// The writing section needs the article source; without it the résumé
	// still renders, marked no-store so the full page returns with the data.
	posts := allPanelsOrDegrade(c)
	// Call the HTML method of the Context to render a template
	c.HTML(
		// Set the HTTP status to 200 (OK)
		http.StatusOK,
		// Use the about.html template
		"about.html",
		// Pass the data that the page uses
		gin.H{
			"title":       "Mitchell Etzel",
			"Resume":      resume,
			"Terrain":     terrain,
			"nav":         "resume",
			"posts":       posts,
			"head":        seo.HomeHead(resume),
			"description": resume.Summary,
		},
	)
}

// ContactPage : Displays the static contact.html page for GET requests
func ContactPage(numOne *int, numTwo *int) gin.HandlerFunc {
	fn := func(c *gin.Context) {
		c.Header("Cache-Control", "no-cache")
		// Call the HTML method of the Context to render a template
		c.HTML(
			// Set the HTTP status to 200 (OK)
			http.StatusOK,
			// Use the index.html template
			"contact.html",
			// Pass the data that the page uses
			gin.H{
				"title":       "Contact Me",
				"RandomOne":   *numOne,
				"RandomTwo":   *numTwo,
				"nav":         "contact",
				"head":        seo.ContactHead(),
				"description": "Send Mitchell Etzel a message, or reach him by email or on LinkedIn.",
			},
		)
	}
	return gin.HandlerFunc(fn)
}

// PreviousSum is the answer the contact form asked for before its last change,
// 0 before the first one. It still counts, so that a visitor who had the page
// open while the sum changed is not refused with the right answer.
var PreviousSum atomic.Int64

func rightAnswer(answer, sum int) bool {
	before := int(PreviousSum.Load())
	return answer == sum || (before != 0 && answer == before)
}

// contactName is a person's name as they write it: letters of any language with
// their accents (and the joiners some scripts spell with), numbers, spaces,
// hyphens, both apostrophes and periods, with a letter or a number among
// them. The pattern in templates/contact.html says the same to the browser.
var contactName = regexp.MustCompile(`^[\p{L}\p{M}\x{200C}\x{200D}0-9\p{Zs}.'’-]*[\p{L}0-9][\p{L}\p{M}\x{200C}\x{200D}0-9\p{Zs}.'’-]*$`)

// ContactResponse : Saves the user's data in DynamoDB and displays static response.html
func ContactResponse(numOne *int, numTwo *int) gin.HandlerFunc {
	fn := func(c *gin.Context) {
		c.Header("Cache-Control", "no-cache")
		var form models.ContactForm
		if err := c.Bind(&form); err != nil {
			renderErrorPage(c, 400, "400 (Bad Request)", "Invalid form data.")
			return
		}

		if form.RobotCheck != 1 || !rightAnswer(form.RobotNum, *numOne+*numTwo) {
			renderErrorPage(c, 401, "401 (Unauthorized)", "Don't be a robot please!")
			return
		}

		if !contactName.MatchString(form.Name) {
			renderErrorPage(c, 401, "401 (Unauthorized)", "Name can have letters, numbers, spaces, hyphens, apostrophes and periods only.")
			return
		}

		ctx, cancel := context.WithTimeout(c.Request.Context(), models.DataTimeout)
		defer cancel()
		dbSvc, err := createDynamoDBClient(ctx)
		if err != nil {
			log.Error("Unable to create DynamoDB client:", err)
			renderErrorPage(c, 500, "500 Internal Server Error", contactUnavailable)
			return
		}

		av, err := attributevalue.MarshalMap(form)
		if err != nil {
			log.Error("Error marshalling form:", err)
			renderErrorPage(c, 500, "500 Internal Server Error", "The message could not be saved.")
			return
		}

		// The name is in the table's key, and a plain write replaces what is
		// stored under the same key without a word. So write only where nothing
		// is, and give a second message from the same name its time as well.
		input := &dynamodb.PutItemInput{
			Item:                     av,
			TableName:                aws.String("Contact"),
			ConditionExpression:      aws.String("attribute_not_exists(#name)"),
			ExpressionAttributeNames: map[string]string{"#name": "name"},
		}

		_, err = dbSvc.PutItem(ctx, input)
		var taken *types.ConditionalCheckFailedException
		if errors.As(err, &taken) {
			av["name"] = &types.AttributeValueMemberS{Value: form.Name + time.Now().UTC().Format(" (2006-01-02 15:04:05.000000 UTC)")}
			_, err = dbSvc.PutItem(ctx, input)
		}

		if err != nil {
			log.Error("Got error calling PutItem:")
			log.Error(err.Error())
			renderErrorPage(c, 500, "500 Internal Server Error", contactUnavailable)
			return
		}

		// Call the HTML method of the Context to render a template
		c.HTML(
			// Set the HTTP status to 200 (OK)
			http.StatusOK,
			// Use the index.html template
			"response.html",
			// Pass the data that the page uses
			gin.H{
				"title": "Thank You!",
			},
		)
	}
	return gin.HandlerFunc(fn)
}

// NotFoundPage renders the styled 404 page for unmatched routes.
func NotFoundPage(c *gin.Context) {
	renderErrorPage(c, http.StatusNotFound, "404 (Not Found)", "There is no page at this address.")
}

// contactUnavailable is shown when the contact form cannot be saved. The
// underlying error goes to the log, never to the visitor.
const contactUnavailable = "Your message could not be saved right now. Please try again in a few minutes."

// ServerErrorPage renders the 500 page (used by the panic recovery).
func ServerErrorPage(c *gin.Context) {
	renderErrorPage(c, http.StatusInternalServerError, "500 (Internal Server Error)", "Something went wrong on our side. Please try again.")
}

// allPanelsOrDegrade returns every article panel for a page's secondary
// content (navigation, the home page's writing section). When the source is
// unavailable it returns none and marks the response degraded, so the page
// cache serves a stored copy or sends this one with no-store.
func allPanelsOrDegrade(c *gin.Context) []models.Article {
	panels, err := models.ArticlePanels(c.Request.Context())
	if err != nil {
		log.WithError(err).Warn("rendering without the article list")
		pagecache.MarkDegraded(c)
		return []models.Article{}
	}
	return panels
}

// UnavailableRetryAfter is the Retry-After value, in seconds, sent with the
// temporarily unavailable page.
const UnavailableRetryAfter = "60"

// renderUnavailable answers 503 with the "temporarily unavailable" page when
// the article source cannot be read. It only reaches the visitor when the
// page cache holds no copy of the page (with a copy, stored or stale, the
// cache serves that instead). It is never stored: no-store for CDNs and
// browsers, and MarkDegraded keeps it out of the page cache.
func renderUnavailable(c *gin.Context) {
	pagecache.MarkDegraded(c)
	c.Header("Cache-Control", "no-store")
	c.Header("Retry-After", UnavailableRetryAfter)
	c.HTML(
		http.StatusServiceUnavailable,
		"unavailable.html",
		gin.H{
			"title": "503 (Service Unavailable)",
			"error": "The articles cannot be loaded right now. Please try again in a minute.",
			"retry": c.Request.URL.Path,
		},
	)
}

// renderErrorPage renders error.html. An error page never keeps the long
// HTML lifetime: a 404 or 503 must not outlive its cause. A handler that
// already chose a non-cacheable policy (no-cache) keeps it.
func renderErrorPage(c *gin.Context, statusCode int, title, message string) {
	if cc := c.Writer.Header().Get("Cache-Control"); cc == "" || cc == HTMLCacheControl {
		c.Header("Cache-Control", "no-store")
	}
	c.HTML(
		statusCode,
		"error.html",
		gin.H{
			"title": title,
			"error": message,
		},
	)
}

// uniqueCategories lists each category once, in first-seen order.
func uniqueCategories(panels []models.Article) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, p := range panels {
		for _, c := range p.Categories {
			name := strings.TrimSpace(c.Category)
			if name != "" && !seen[name] {
				seen[name] = true
				out = append(out, name)
			}
		}
	}
	return out
}

var tagPattern = regexp.MustCompile(`<[^>]*>`)

// readingMinutes estimates reading time at 220 words a minute, at least 1.
func readingMinutes(body string) int {
	words := len(strings.Fields(tagPattern.ReplaceAllString(body, " ")))
	if m := (words + 219) / 220; m > 1 {
		return m
	}
	return 1
}

// neighbors returns the standard posts just before (newer) and just after
// (older) the post with this id in panels, which are listed newest first.
// Either may be nil, both when the post is not listed.
func neighbors(panels []models.Article, id int) (newer, older *models.Article) {
	var before *models.Article
	found := false
	for i := range panels {
		p := &panels[i]
		switch {
		case p.PostID == id:
			found, newer = true, before
		case p.PostType != "standard":
		case found:
			return newer, p
		default:
			before = p
		}
	}
	return newer, nil
}
