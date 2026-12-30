package models

import (
	"context"
	"errors"
	"fmt"
	"html"
	"html/template"
	"net"
	"os"
	"regexp"
	"sort"
	"strconv"
	"sync"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/aws/retry"
	awshttp "github.com/aws/aws-sdk-go-v2/aws/transport/http"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/attributevalue"
	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/expression"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	log "github.com/sirupsen/logrus"
)

// Failure handling for the article source (DynamoDB, or the fixture file in
// local previews):
//   - every call runs under a deadline (DataTimeout, or the caller's context
//     if that is shorter) tied to the visitor's request;
//   - the SDK retries throttling and transient errors at most MaxAttempts
//     times with jittered exponential backoff, and its retry quota stops
//     retries during a sustained outage;
//   - each attempt has its own connect and response timeouts;
//   - a missing article is ErrNotFound (a real answer); anything else is
//     ErrUnavailable, so pages can show a "temporarily unavailable" state
//     instead of an empty list or a false 404;
//   - a table that does not exist (ResourceNotFoundException) is a definite
//     answer, not an outage: scans return no articles and lookups return
//     ErrNotFound, logged at error level and counted as missing_table. The
//     deploy smoke test checks that /posts lists articles.

// DataTimeout bounds one page's article lookups.
const DataTimeout = 2500 * time.Millisecond

// Retry and per-attempt limits for DynamoDB calls.
const (
	MaxAttempts     = 3
	MaxBackoff      = 400 * time.Millisecond
	AttemptTimeout  = time.Second
	DialTimeout     = 800 * time.Millisecond
	maxScanPages    = 10
	defaultArticles = "Test-Articles"
)

// ErrNotFound means the article does not exist.
var ErrNotFound = errors.New("not found")

// ErrUnavailable means the article source could not answer.
var ErrUnavailable = errors.New("article source unavailable")

// errMissingTable marks a ResourceNotFoundException for the metrics.
var errMissingTable = errors.New("article table does not exist")

func isMissingTable(err error) bool {
	var rnf *types.ResourceNotFoundException
	return errors.As(err, &rnf)
}

// ObserveUpstream, when set, receives one observation per DynamoDB call:
// dependency "dynamodb", the operation, the outcome (ok, not_found, timeout,
// error) and the duration. The server points it at Prometheus.
var ObserveUpstream func(dependency, operation, outcome string, d time.Duration)

func observe(op string, start time.Time, err error) {
	if ObserveUpstream == nil {
		return
	}
	outcome := "ok"
	switch {
	case err == nil:
	case errors.Is(err, errMissingTable):
		outcome = "missing_table"
	case errors.Is(err, ErrNotFound):
		outcome = "not_found"
	case errors.Is(err, context.DeadlineExceeded):
		outcome = "timeout"
	default:
		outcome = "error"
	}
	ObserveUpstream("dynamodb", op, outcome, time.Since(start))
}

// articleAPI is the part of the DynamoDB client the article lookups use.
type articleAPI interface {
	dynamodb.ScanAPIClient
	GetItem(ctx context.Context, in *dynamodb.GetItemInput, optFns ...func(*dynamodb.Options)) (*dynamodb.GetItemOutput, error)
}

// AWSConfigOptions are the shared SDK settings: region, static credentials
// from the environment when present, bounded retries and an HTTP client
// with per-attempt timeouts.
func AWSConfigOptions() []func(*config.LoadOptions) error {
	opts := []func(*config.LoadOptions) error{
		config.WithRegion("us-west-1"),
		config.WithRetryer(func() aws.Retryer {
			return retry.NewStandard(func(o *retry.StandardOptions) {
				o.MaxAttempts = MaxAttempts
				o.MaxBackoff = MaxBackoff
			})
		}),
		config.WithHTTPClient(awshttp.NewBuildableClient().
			WithTimeout(AttemptTimeout).
			WithDialerOptions(func(d *net.Dialer) { d.Timeout = DialTimeout })),
	}
	aid, key := os.Getenv("AWS_ACCESS_KEY_ID"), os.Getenv("AWS_SECRET_ACCESS_KEY")
	if aid != "" && key != "" {
		opts = append(opts, config.WithCredentialsProvider(credentials.NewStaticCredentialsProvider(aid, key, "")))
	}
	return opts
}

var (
	clientMu  sync.Mutex
	clientKey string
	client    articleAPI
)

// articleClient returns a DynamoDB client shared across requests, so the
// SDK's retry quota spans requests. It is rebuilt when the credentials or the
// endpoint in the environment change (tests and local runs).
func articleClient(ctx context.Context) (articleAPI, error) {
	key := os.Getenv("AWS_ACCESS_KEY_ID") + "\x00" + os.Getenv("AWS_ENDPOINT_URL_DYNAMODB") + "\x00" + os.Getenv("AWS_ENDPOINT_URL")
	clientMu.Lock()
	defer clientMu.Unlock()
	if client != nil && key == clientKey {
		return client, nil
	}
	cfg, err := config.LoadDefaultConfig(ctx, AWSConfigOptions()...)
	if err != nil {
		return nil, err
	}
	client, clientKey = dynamodb.NewFromConfig(cfg), key
	return client, nil
}

func articlesTable() string {
	if t := os.Getenv("ARTICLES"); t != "" {
		return t
	}
	return defaultArticles
}

func unavailable(op string, err error) error {
	return fmt.Errorf("%w: %s: %w", ErrUnavailable, op, err)
}

// ArticlePanels lists every article panel, newest first.
func ArticlePanels(ctx context.Context) ([]Article, error) {
	if items, ok, err := fixtureItems(); ok {
		if err != nil {
			return nil, unavailable("fixture", err)
		}
		return fixturePanels(items, ""), nil
	}
	filt := expression.Name("post-id").GreaterThanEqual(expression.Value(0))
	items, err := scanPanels(ctx, "scan_panels", filt)
	if err != nil {
		return nil, err
	}
	newestFirst(items)
	return items, nil
}

// CategoryArticlePanels lists the panels in one category, newest first.
func CategoryArticlePanels(ctx context.Context, category string) ([]Article, error) {
	if items, ok, err := fixtureItems(); ok {
		if err != nil {
			return nil, unavailable("fixture", err)
		}
		return fixturePanels(items, category), nil
	}
	filt := expression.Name("categories").Contains(html.UnescapeString(category))
	items, err := scanPanels(ctx, "scan_category", filt)
	if err != nil {
		return nil, err
	}
	newestFirst(items)
	return items, nil
}

var ordinal = regexp.MustCompile(`(\d)(st|nd|rd|th)\b`)

// shownDate reads the date a card shows ("March 20th, 2022"). A date written
// any other way is the zero time and sorts last.
func shownDate(a Article) time.Time {
	d, err := time.Parse("January 2, 2006", ordinal.ReplaceAllString(a.ModifiedDate, "$1"))
	if err != nil {
		return time.Time{}
	}
	return d
}

// newestFirst sorts articles by the date their cards show, so a list reads in
// date order. PostID, the order they were first written in, breaks ties.
func newestFirst(articles []Article) {
	sort.SliceStable(articles, func(i, j int) bool {
		a, b := shownDate(articles[i]), shownDate(articles[j])
		if !a.Equal(b) {
			return a.After(b)
		}
		return articles[i].PostID > articles[j].PostID
	})
}

// scanPanels runs a filtered, projected scan through every result page (at
// most maxScanPages). Items that do not decode are skipped and logged; if
// every item is bad the source counts as unavailable. more names fields to read
// on top of the panel's (html-hold is the only one it keeps).
func scanPanels(ctx context.Context, op string, filt expression.ConditionBuilder, more ...string) (articles []Article, err error) {
	start := time.Now()
	missing := false
	defer func() {
		if missing {
			observe(op, start, errMissingTable)
			return
		}
		observe(op, start, err)
	}()
	ctx, cancel := context.WithTimeout(ctx, DataTimeout)
	defer cancel()
	db, err := articleClient(ctx)
	if err != nil {
		return nil, unavailable("client", err)
	}
	proj := expression.NamesList(expression.Name("post-title"), expression.Name("post-id"), expression.Name("post-type"),
		expression.Name("author"), expression.Name("categories"), expression.Name("excerpt"),
		expression.Name("modified-date"), expression.Name("panel-picture"))
	for _, name := range more {
		proj = proj.AddNames(expression.Name(name))
	}
	expr, err := expression.NewBuilder().WithFilter(filt).WithProjection(proj).Build()
	if err != nil {
		return nil, unavailable("expression", err)
	}
	pager := dynamodb.NewScanPaginator(db, &dynamodb.ScanInput{
		ExpressionAttributeNames:  expr.Names(),
		ExpressionAttributeValues: expr.Values(),
		FilterExpression:          expr.Filter(),
		ProjectionExpression:      expr.Projection(),
		TableName:                 aws.String(articlesTable()),
	})
	articles = []Article{}
	seen, bad := 0, 0
	for page := 0; pager.HasMorePages(); page++ {
		if page == maxScanPages {
			log.WithField("pages", page).Warn("article scan stopped at the page limit")
			break
		}
		out, err := pager.NextPage(ctx)
		if err != nil && isMissingTable(err) {
			missing = true
			log.WithField("table", articlesTable()).Error("article table does not exist; serving no articles")
			return []Article{}, nil
		}
		if err != nil {
			return nil, unavailable(op, err)
		}
		for _, raw := range out.Items {
			seen++
			item := Item{}
			if err := attributevalue.UnmarshalMap(raw, &item); err != nil {
				bad++
				log.WithError(err).Warn("skipping an article item that does not decode")
				continue
			}
			panel := panelFromItem(item)
			if len(more) > 0 {
				panel.HTMLHold = articleHTML(item.HTMLHold)
			}
			articles = append(articles, panel)
		}
	}
	if seen > 0 && bad == seen {
		return nil, unavailable(op, fmt.Errorf("all %d items failed to decode", seen))
	}
	return articles, nil
}

// ArticleByID returns one full article, ErrNotFound when it does not exist.
func ArticleByID(ctx context.Context, id int) (article *Article, err error) {
	if items, ok, err := fixtureItems(); ok {
		if err != nil {
			return nil, unavailable("fixture", err)
		}
		a, err := fixtureArticle(items, id)
		if err != nil {
			return nil, fmt.Errorf("article with ID %d not found: %w", id, ErrNotFound)
		}
		return a, nil
	}
	start := time.Now()
	defer func() { observe("get_item", start, err) }()
	ctx, cancel := context.WithTimeout(ctx, DataTimeout)
	defer cancel()
	db, err := articleClient(ctx)
	if err != nil {
		return nil, unavailable("client", err)
	}
	out, err := db.GetItem(ctx, &dynamodb.GetItemInput{
		TableName: aws.String(articlesTable()),
		Key: map[string]types.AttributeValue{
			"post-id": &types.AttributeValueMemberN{Value: strconv.Itoa(id)},
		},
	})
	if err != nil && isMissingTable(err) {
		log.WithField("table", articlesTable()).Error("article table does not exist")
		return nil, fmt.Errorf("article with ID %d not found: %w: %w", id, ErrNotFound, errMissingTable)
	}
	if err != nil {
		return nil, unavailable("get_item", err)
	}
	if out.Item == nil {
		return nil, fmt.Errorf("article with ID %d not found: %w", id, ErrNotFound)
	}
	item := Item{}
	if err := attributevalue.UnmarshalMap(out.Item, &item); err != nil {
		return nil, unavailable("decode", err)
	}
	return articleFromItem(item), nil
}

// articleHTML marks article markup from the trusted article source as HTML.
func articleHTML(s string) template.HTML { return template.HTML(s) }

// articleFromItem maps every field of a full article.
func articleFromItem(item Item) *Article {
	a := panelFromItem(item)
	a.ArticlePicture = articleHTML(item.ArticlePicture)
	a.CreatedDate = item.CreatedDate
	a.HTMLHold = articleHTML(item.HTMLHold)
	a.ShortTitle = item.ShortTitle
	return &a
}

// ArticleTexts lists every article with its text, for the search box.
func ArticleTexts(ctx context.Context) ([]Article, error) {
	if items, ok, err := fixtureItems(); ok {
		if err != nil {
			return nil, unavailable("fixture", err)
		}
		out := fixturePanels(items, "")
		for i := range out {
			full, err := fixtureArticle(items, out[i].PostID)
			if err != nil {
				return nil, unavailable("fixture", err)
			}
			out[i].HTMLHold = full.HTMLHold
		}
		return out, nil
	}
	items, err := scanPanels(ctx, "scan_texts", expression.Name("post-id").GreaterThanEqual(expression.Value(0)), "html-hold")
	if err != nil {
		return nil, err
	}
	sort.Slice(items, func(i, j int) bool { return items[i].PostID > items[j].PostID })
	return items, nil
}
