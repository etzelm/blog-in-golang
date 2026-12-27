package handlers

import (
	"context"
	"html/template"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/attributevalue"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/etzelm/blog-in-golang/src/models"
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

// createAWSConfig creates AWS configuration with proper credentials
func createAWSConfig(ctx context.Context) (aws.Config, error) {
	aid := os.Getenv("AWS_ACCESS_KEY_ID")
	key := os.Getenv("AWS_SECRET_ACCESS_KEY")

	var cfg aws.Config
	var err error

	if aid != "" && key != "" {
		cfg, err = config.LoadDefaultConfig(ctx,
			config.WithRegion("us-west-1"),
			config.WithCredentialsProvider(credentials.NewStaticCredentialsProvider(aid, key, "")),
		)
	} else {
		cfg, err = config.LoadDefaultConfig(ctx,
			config.WithRegion("us-west-1"),
		)
	}

	return cfg, err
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
	panels := models.GetArticlePanels()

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
			"description": "Writing by Mitchell Etzel on distributed systems, cloud infrastructure and the projects behind this site.",
		},
	)

}

// CategoryPage : Gets Category Article Panels and Dynamically Displays index.html Template
func CategoryPage(c *gin.Context) {
	c.Header("Cache-Control", HTMLCacheControl)
	if category := c.Param("category"); category != "" {
		panels := models.GetCategoryPageArticlePanels(category)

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
				"categories":  uniqueCategories(models.GetArticlePanels()),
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
		if article, err := models.GetArticleByID(articleID); err == nil {
			// Check the post type for appropriateness
			if article.PostType != "quote" && article.PostType != "" {
				newer, older := neighbors(models.GetArticlePanels(), article.PostID)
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
	c.Header("Cache-Control", HTMLCacheControl)
	// Load the résumé data. On failure, log and fall back to an empty Resume so
	// the home page still renders (degraded) rather than 500-ing — the static
	// intro/photo/headers come from the template, not the data file.
	resume, err := models.LoadResume()
	if err != nil {
		log.WithError(err).Error("AboutPage: failed to load resume data; rendering without work history")
		resume = &models.Resume{}
	}
	// The hero terrain is decoration: without its data the page renders the
	// plain round 2 hero.
	terrain, err := models.LoadTerrain(models.TerrainDir)
	if err != nil {
		log.WithError(err).Warn("AboutPage: no terrain data; rendering the hero without it")
		terrain = nil
	}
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
			"posts":       models.GetArticlePanels(),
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
				"title":     "Contact Me",
				"RandomOne": *numOne,
				"RandomTwo": *numTwo,
				"nav":       "contact",
			},
		)
	}
	return gin.HandlerFunc(fn)
}

// ContactResponse : Saves the user's data in DynamoDB and displays static response.html
func ContactResponse(numOne *int, numTwo *int) gin.HandlerFunc {
	fn := func(c *gin.Context) {
		c.Header("Cache-Control", "no-cache")
		var form models.ContactForm
		if err := c.Bind(&form); err != nil {
			renderErrorPage(c, 400, "400 (Bad Request)", "Invalid form data.")
			return
		}

		if form.RobotCheck != 1 || form.RobotNum != *numOne+*numTwo {
			renderErrorPage(c, 401, "401 (Unauthorized)", "Don't be a robot please!")
			return
		}

		name := template.HTMLEscapeString(form.Name)
		m, err := regexp.MatchString("^[ a-zA-Z0-9]+( +[a-zA-Z0-9]+)*$", name)
		if err != nil || !m {
			renderErrorPage(c, 401, "401 (Unauthorized)", "Name should contain only alphanumeric characters & spaces!")
			return
		}

		ctx := context.TODO()
		dbSvc, err := createDynamoDBClient(ctx)
		if err != nil {
			log.Error("Unable to create DynamoDB client:", err)
			renderErrorPage(c, 500, "500 Internal Server Error", err.Error())
			return
		}

		av, err := attributevalue.MarshalMap(form)
		if err != nil {
			log.Error("Error marshalling form:", err)
			renderErrorPage(c, 500, "500 Internal Server Error", err.Error())
			return
		}

		input := &dynamodb.PutItemInput{
			Item:      av,
			TableName: aws.String("Contact"),
		}

		_, err = dbSvc.PutItem(ctx, input)

		if err != nil {
			log.Error("Got error calling PutItem:")
			log.Error(err.Error())
			renderErrorPage(c, 500, "500 Internal Server Error", err.Error())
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

func renderErrorPage(c *gin.Context, statusCode int, title, message string) {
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

// neighbors returns the standard posts with the next higher (newer) and next
// lower (older) PostID around id; either may be nil.
func neighbors(panels []models.Article, id int) (newer, older *models.Article) {
	for i := range panels {
		p := &panels[i]
		if p.PostType != "standard" || p.PostID == id {
			continue
		}
		if p.PostID > id && (newer == nil || p.PostID < newer.PostID) {
			newer = p
		}
		if p.PostID < id && (older == nil || p.PostID > older.PostID) {
			older = p
		}
	}
	return newer, older
}
