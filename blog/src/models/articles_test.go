package models

import (
	"context"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/etzelm/blog-in-golang/src/ddbfake"
)

// Fault-injection tests for the article source: a fake DynamoDB endpoint on
// loopback (src/ddbfake), reached through the real AWS SDK with the server's
// retry and timeout settings. No AWS, no external network.

func fakeDynamo(t *testing.T, records []ddbfake.Record) *ddbfake.Fake {
	t.Helper()
	f := ddbfake.New(records)
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	t.Setenv("AWS_ENDPOINT_URL_DYNAMODB", srv.URL)
	t.Setenv("AWS_ACCESS_KEY_ID", "fake-key-id")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "fake-secret")
	t.Setenv("AWS_EC2_METADATA_DISABLED", "true")
	t.Setenv(ArticlesFixtureEnv, "")
	t.Setenv("ARTICLES", "Test-Articles")
	return f
}

func threeArticles() []ddbfake.Record {
	return []ddbfake.Record{
		ddbfake.Article(2, "Two", "standard", "Disciplines"),
		ddbfake.Article(5, "Five", "standard", "Cloud Services"),
		ddbfake.Article(3, "Three", "standard", "My Projects"),
	}
}

type observation struct{ op, outcome string }

func recordObservations(t *testing.T) func() []observation {
	t.Helper()
	var mu sync.Mutex
	var got []observation
	prev := ObserveUpstream
	ObserveUpstream = func(dep, op, outcome string, _ time.Duration) {
		mu.Lock()
		got = append(got, observation{op, outcome})
		mu.Unlock()
	}
	t.Cleanup(func() { ObserveUpstream = prev })
	return func() []observation { mu.Lock(); defer mu.Unlock(); return append([]observation(nil), got...) }
}

func TestArticlePanels_HealthySourceSortedNewestFirst(t *testing.T) {
	fakeDynamo(t, threeArticles())
	obs := recordObservations(t)
	panels, err := ArticlePanels(context.Background())
	if err != nil || len(panels) != 3 || panels[0].PostID != 5 || panels[2].PostID != 2 {
		t.Fatalf("panels %v err %v", panels, err)
	}
	if o := obs(); len(o) != 1 || o[0] != (observation{"scan_panels", "ok"}) {
		t.Errorf("observations %v", o)
	}
}

func TestArticlePanels_ThrottledThenRecovers(t *testing.T) {
	f := fakeDynamo(t, threeArticles())
	f.SetMode(ddbfake.Throttle, 2)
	panels, err := ArticlePanels(context.Background())
	if err != nil || len(panels) != 3 {
		t.Fatalf("after 2 throttles: %d panels, err %v", len(panels), err)
	}
	if f.Requests() != 3 {
		t.Errorf("requests %d, want 3 (2 throttled + 1 retry that succeeds)", f.Requests())
	}
}

func TestArticlePanels_PersistentErrorsGiveUpAfterMaxAttempts(t *testing.T) {
	f := fakeDynamo(t, threeArticles())
	f.SetMode(ddbfake.Error500, 0)
	obs := recordObservations(t)
	_, err := ArticlePanels(context.Background())
	if !errors.Is(err, ErrUnavailable) {
		t.Fatalf("err %v, want ErrUnavailable", err)
	}
	if f.Requests() != MaxAttempts {
		t.Errorf("requests %d, want %d", f.Requests(), MaxAttempts)
	}
	if o := obs(); len(o) != 1 || o[0].outcome != "error" {
		t.Errorf("observations %v", o)
	}
	// The wrapper keeps its old contract: an empty, non-nil list.
	if p := GetArticlePanels(); p == nil || len(p) != 0 {
		t.Errorf("GetArticlePanels during outage: %v", p)
	}
}

func TestArticlePanels_BlackholeEndsAtTheCallersDeadline(t *testing.T) {
	f := fakeDynamo(t, threeArticles())
	f.SetMode(ddbfake.Blackhole, 0)
	obs := recordObservations(t)
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := ArticlePanels(ctx)
	elapsed := time.Since(start)
	if !errors.Is(err, ErrUnavailable) {
		t.Fatalf("err %v", err)
	}
	// Bounded by the request's deadline, not by the dependency.
	if elapsed > 2*time.Second {
		t.Errorf("blackholed call took %s", elapsed)
	}
	if o := obs(); len(o) != 1 || o[0].outcome != "timeout" {
		t.Errorf("observations %v", o)
	}
}

func TestArticlePanels_SlowSourceWithinBudgetSucceeds(t *testing.T) {
	f := fakeDynamo(t, threeArticles())
	f.SetLatency(150 * time.Millisecond)
	if p, err := ArticlePanels(context.Background()); err != nil || len(p) != 3 {
		t.Fatalf("slow source: %d panels, err %v", len(p), err)
	}
}

func TestArticlePanels_RejectedCredentials(t *testing.T) {
	f := fakeDynamo(t, threeArticles())
	f.SetMode(ddbfake.Denied, 0)
	_, err := ArticlePanels(context.Background())
	if !errors.Is(err, ErrUnavailable) {
		t.Fatalf("err %v", err)
	}
	if f.Requests() != 1 {
		t.Errorf("a credential rejection was retried: %d requests", f.Requests())
	}
}

func TestArticlePanels_NoCredentialsAnywhereFailsFast(t *testing.T) {
	fakeDynamo(t, threeArticles())
	t.Setenv("AWS_ACCESS_KEY_ID", "")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "")
	t.Setenv("AWS_PROFILE", "")
	dir := t.TempDir()
	t.Setenv("AWS_CONFIG_FILE", filepath.Join(dir, "none"))
	t.Setenv("AWS_SHARED_CREDENTIALS_FILE", filepath.Join(dir, "none"))
	start := time.Now()
	_, err := ArticlePanels(context.Background())
	if !errors.Is(err, ErrUnavailable) {
		t.Fatalf("err %v", err)
	}
	if time.Since(start) > DataTimeout+time.Second {
		t.Errorf("took %s", time.Since(start))
	}
}

func TestArticlePanels_MalformedItemsAreSkipped(t *testing.T) {
	recs := threeArticles()
	bad := ddbfake.Article(9, "Bad", "standard", "x")
	bad["post-id"] = ddbfake.Attr{"S": "not-a-number"}
	f := fakeDynamo(t, append(recs, bad))
	panels, err := ArticlePanels(context.Background())
	if err != nil || len(panels) != 3 {
		t.Fatalf("partial data: %d panels, err %v", len(panels), err)
	}
	f.SetRecords([]ddbfake.Record{bad})
	if _, err := ArticlePanels(context.Background()); !errors.Is(err, ErrUnavailable) {
		t.Errorf("all items malformed: err %v", err)
	}
}

func TestArticlePanels_FollowsScanPages(t *testing.T) {
	f := fakeDynamo(t, threeArticles())
	f.SetPageSize(1)
	panels, err := ArticlePanels(context.Background())
	if err != nil || len(panels) != 3 || f.Requests() != 3 {
		t.Fatalf("paged scan: %d panels, %d requests, err %v", len(panels), f.Requests(), err)
	}
}

func TestCategoryArticlePanels_OutageIsAnErrorNotAnEmptyCategory(t *testing.T) {
	f := fakeDynamo(t, threeArticles())
	if p, err := CategoryArticlePanels(context.Background(), "Disciplines"); err != nil || len(p) == 0 {
		t.Fatalf("healthy: %d, %v", len(p), err)
	}
	f.SetMode(ddbfake.Error500, 0)
	if _, err := CategoryArticlePanels(context.Background(), "Disciplines"); !errors.Is(err, ErrUnavailable) {
		t.Errorf("outage: err %v", err)
	}
	if p := GetCategoryPageArticlePanels("Disciplines"); p == nil || len(p) != 0 {
		t.Errorf("wrapper during outage: %v", p)
	}
}

func TestArticleByID_NotFoundVersusUnavailable(t *testing.T) {
	f := fakeDynamo(t, threeArticles())
	a, err := ArticleByID(context.Background(), 3)
	if err != nil || a.PostTitle != "Three" || string(a.HTMLHold) != "<p>Three</p>" {
		t.Fatalf("found: %+v %v", a, err)
	}
	if _, err := ArticleByID(context.Background(), 404); !errors.Is(err, ErrNotFound) || errors.Is(err, ErrUnavailable) {
		t.Errorf("missing: %v", err)
	}
	f.SetMode(ddbfake.Error500, 0)
	if _, err := GetArticleByID(3); !errors.Is(err, ErrUnavailable) || errors.Is(err, ErrNotFound) {
		t.Errorf("outage: %v", err)
	}
	bad := ddbfake.Article(7, "Bad", "standard", "x")
	bad["post-id"] = ddbfake.Attr{"S": "x"}
	f.SetMode(ddbfake.OK, 0)
	f.SetRecords([]ddbfake.Record{bad})
	if _, err := ArticleByID(context.Background(), 0); err == nil {
		t.Errorf("malformed item: no error")
	}
}

func TestMissingTableIsADefiniteAnswer(t *testing.T) {
	f := fakeDynamo(t, threeArticles())
	f.SetTables("Live-Articles")
	obs := recordObservations(t)
	panels, err := ArticlePanels(context.Background())
	if err != nil || panels == nil || len(panels) != 0 {
		t.Fatalf("missing table scan: %v %v", panels, err)
	}
	if _, err := ArticleByID(context.Background(), 3); !errors.Is(err, ErrNotFound) {
		t.Errorf("missing table lookup: %v", err)
	}
	if f.Requests() != 2 {
		t.Errorf("a missing table was retried: %d requests", f.Requests())
	}
	if o := obs(); len(o) != 2 || o[0].outcome != "missing_table" || o[1].outcome != "missing_table" {
		t.Errorf("observations %v", o)
	}
	t.Setenv("ARTICLES", "Live-Articles")
	if p, err := ArticlePanels(context.Background()); err != nil || len(p) != 3 {
		t.Errorf("existing table: %d %v", len(p), err)
	}
}

func TestFixtureErrorsAreUnavailable(t *testing.T) {
	path := filepath.Join(t.TempDir(), "articles.json")
	if err := os.WriteFile(path, []byte("{not json"), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv(ArticlesFixtureEnv, path)
	if _, err := ArticlePanels(context.Background()); !errors.Is(err, ErrUnavailable) {
		t.Errorf("panels: %v", err)
	}
	if _, err := CategoryArticlePanels(context.Background(), "x"); !errors.Is(err, ErrUnavailable) {
		t.Errorf("category: %v", err)
	}
	if _, err := ArticleByID(context.Background(), 1); !errors.Is(err, ErrUnavailable) {
		t.Errorf("article: %v", err)
	}
	if err := os.WriteFile(path, []byte("[]"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := ArticleByID(context.Background(), 1); !errors.Is(err, ErrNotFound) {
		t.Errorf("fixture miss: %v", err)
	}
}

func TestArticleTexts(t *testing.T) {
	f := fakeDynamo(t, threeArticles())
	obs := recordObservations(t)
	texts, err := ArticleTexts(context.Background())
	if err != nil || len(texts) != 3 || texts[0].PostID != 5 || texts[0].HTMLHold != "<p>Five</p>" {
		t.Fatalf("texts %+v err %v", texts, err)
	}
	if o := obs(); len(o) != 1 || o[0] != (observation{"scan_texts", "ok"}) {
		t.Errorf("observations %v", o)
	}
	// the panels still come without the text
	if p, err := ArticlePanels(context.Background()); err != nil || p[0].HTMLHold != "" {
		t.Errorf("panels carry the text: %+v %v", p, err)
	}
	f.SetMode(ddbfake.Error500, 0)
	if _, err := ArticleTexts(context.Background()); !errors.Is(err, ErrUnavailable) {
		t.Errorf("outage: err %v", err)
	}
	t.Setenv(ArticlesFixtureEnv, filepath.Join(t.TempDir(), "missing.json"))
	if _, err := ArticleTexts(context.Background()); !errors.Is(err, ErrUnavailable) {
		t.Errorf("fixture: err %v", err)
	}
}
