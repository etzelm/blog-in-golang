// Command fakeaws runs the fake DynamoDB endpoint (src/ddbfake) for local
// previews, chaos drills and test runs without AWS. It serves the articles
// from a fixture file (the JSON list of models.Item that ARTICLES_FIXTURE
// uses) and takes fault changes on a control path:
//
//	fakeaws -addr 127.0.0.1:8151 -articles articles.json
//	curl -X POST '127.0.0.1:8151/_fault?mode=blackhole'
//	curl -X POST '127.0.0.1:8151/_fault?mode=throttle&fail_first=2&latency=200ms'
//
// Point the server at it with AWS_ENDPOINT_URL_DYNAMODB=http://127.0.0.1:8151
// and any non-empty AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/etzelm/blog-in-golang/src/ddbfake"
	"github.com/etzelm/blog-in-golang/src/models"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8151", "listen address")
	articles := flag.String("articles", "", "fixture JSON (list of models.Item)")
	tables := flag.String("tables", "", "comma-separated tables that exist (empty: all)")
	flag.Parse()
	h, err := newHandler(*articles, splitList(*tables)...)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("fake DynamoDB on %s", *addr)
	srv := &http.Server{Addr: *addr, Handler: h, ReadHeaderTimeout: 5 * time.Second}
	log.Fatal(srv.ListenAndServe())
}

// records converts fixture Items to DynamoDB wire records.
func records(items []models.Item) []ddbfake.Record {
	out := make([]ddbfake.Record, 0, len(items))
	for _, it := range items {
		out = append(out, ddbfake.Record{
			"post-id": {"N": strconv.Itoa(it.PostID)}, "post-title": {"S": it.PostTitle}, "short-title": {"S": it.ShortTitle},
			"post-type": {"S": it.PostType}, "categories": {"S": it.Categories}, "author": {"S": it.Author},
			"excerpt": {"S": it.Excerpt}, "modified-date": {"S": it.ModifiedDate}, "created-date": {"S": it.CreatedDate},
			"panel-picture": {"S": it.PanelPicture}, "article-picture": {"S": it.ArticlePicture}, "html-hold": {"S": it.HTMLHold},
		})
	}
	return out
}

func splitList(s string) []string {
	var out []string
	for _, p := range strings.Split(s, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

func newHandler(path string, tables ...string) (http.Handler, error) {
	var items []models.Item
	if path != "" {
		raw, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal(raw, &items); err != nil {
			return nil, fmt.Errorf("%s: %w", path, err)
		}
	}
	fake := ddbfake.New(records(items))
	fake.SetTables(tables...)
	mux := http.NewServeMux()
	mux.HandleFunc("POST /_fault", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		n, _ := strconv.Atoi(q.Get("fail_first"))
		mode := ddbfake.Mode(q.Get("mode"))
		switch mode {
		case ddbfake.OK, ddbfake.Error500, ddbfake.Throttle, ddbfake.Denied, ddbfake.Blackhole:
		default:
			http.Error(w, "mode must be ok, error500, throttle, denied or blackhole", http.StatusBadRequest)
			return
		}
		fake.SetMode(mode, n)
		var lat time.Duration
		if l := q.Get("latency"); l != "" {
			d, err := time.ParseDuration(l)
			if err != nil {
				http.Error(w, "bad latency", http.StatusBadRequest)
				return
			}
			lat = d
		}
		fake.SetLatency(lat)
		fmt.Fprintf(w, "mode=%s fail_first=%d latency=%s requests=%d\n", mode, n, lat, fake.Requests())
	})
	mux.Handle("/", fake)
	return mux, nil
}
