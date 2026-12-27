// Package ddbfake is a fake DynamoDB endpoint for tests and local chaos
// drills. It speaks the DynamoDB JSON protocol for Scan and GetItem (enough
// for the article lookups) and can inject faults: errors, throttling,
// latency and a blackhole that never answers. Point the AWS SDK at it with
// AWS_ENDPOINT_URL_DYNAMODB. It never talks to AWS.
package ddbfake

import (
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Attr is one DynamoDB attribute value in wire form, e.g. {"S": "x"} or {"N": "1"}.
type Attr map[string]string

// Record is one item in wire form.
type Record map[string]Attr

// Mode is the injected fault.
type Mode string

// Fault modes.
const (
	OK        Mode = "ok"        // answer normally
	Error500  Mode = "error500"  // HTTP 500 InternalServerError
	Throttle  Mode = "throttle"  // HTTP 400 ThrottlingException
	Denied    Mode = "denied"    // HTTP 400 UnrecognizedClientException (bad or expired credentials)
	Blackhole Mode = "blackhole" // accept the request and never answer (until the client gives up)
)

// Fake is an http.Handler. The zero value is not usable; use New.
type Fake struct {
	mu        sync.Mutex
	records   []Record
	mode      Mode
	failFirst int // when > 0, the first failFirst requests get the mode's fault, then OK
	latency   time.Duration
	pageSize  int
	requests  int
	tables    map[string]bool // nil: every table exists
	sleep     func(time.Duration, <-chan struct{})
}

// SetTables limits the tables that exist; others answer
// ResourceNotFoundException. No names: every table exists.
func (f *Fake) SetTables(names ...string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(names) == 0 {
		f.tables = nil
		return
	}
	f.tables = map[string]bool{}
	for _, n := range names {
		f.tables[n] = true
	}
}

// New returns a Fake serving records.
func New(records []Record) *Fake {
	return &Fake{records: records, mode: OK, sleep: func(d time.Duration, done <-chan struct{}) {
		t := time.NewTimer(d)
		defer t.Stop()
		select {
		case <-t.C:
		case <-done:
		}
	}}
}

// Article builds an article record with the fields the panels use.
func Article(id int, title, postType, categories string) Record {
	return Record{
		"post-id": {"N": strconv.Itoa(id)}, "post-title": {"S": title}, "short-title": {"S": title},
		"post-type": {"S": postType}, "categories": {"S": categories}, "author": {"S": "Mitchell Etzel"},
		"excerpt": {"S": "Excerpt of " + title}, "modified-date": {"S": "2026-12-27"},
		"panel-picture": {"S": "/public/images/awesome.png"}, "html-hold": {"S": "<p>" + title + "</p>"},
	}
}

// SetRecords replaces the data.
func (f *Fake) SetRecords(r []Record) { f.mu.Lock(); f.records = r; f.mu.Unlock() }

// SetMode sets the fault for every request, or only the next failFirst
// requests when failFirst > 0.
func (f *Fake) SetMode(m Mode, failFirst int) {
	f.mu.Lock()
	f.mode, f.failFirst = m, failFirst
	f.mu.Unlock()
}

// SetLatency delays every answer.
func (f *Fake) SetLatency(d time.Duration) { f.mu.Lock(); f.latency = d; f.mu.Unlock() }

// SetPageSize makes Scan return at most n items per page (0 = all).
func (f *Fake) SetPageSize(n int) { f.mu.Lock(); f.pageSize = n; f.mu.Unlock() }

// Requests is the number of requests received.
func (f *Fake) Requests() int { f.mu.Lock(); defer f.mu.Unlock(); return f.requests }

func writeErr(w http.ResponseWriter, status int, typ, msg string) {
	w.Header().Set("Content-Type", "application/x-amz-json-1.0")
	w.Header().Set("X-Amzn-ErrorType", typ)
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"__type": "com.amazonaws.dynamodb.v20120810#" + typ, "message": msg})
}

// ServeHTTP implements the DynamoDB JSON protocol subset.
func (f *Fake) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	f.mu.Lock()
	f.requests++
	mode := f.mode
	if f.failFirst > 0 {
		f.failFirst--
		if f.failFirst == 0 {
			f.mode = OK
		}
	}
	latency, pageSize, tables := f.latency, f.pageSize, f.tables
	records := append([]Record(nil), f.records...)
	f.mu.Unlock()

	if latency > 0 {
		f.sleep(latency, r.Context().Done())
	}
	switch mode {
	case Blackhole:
		<-r.Context().Done()
		return
	case Error500:
		writeErr(w, http.StatusInternalServerError, "InternalServerError", "injected fault")
		return
	case Throttle:
		writeErr(w, http.StatusBadRequest, "ThrottlingException", "injected throttling")
		return
	case Denied:
		writeErr(w, http.StatusBadRequest, "UnrecognizedClientException", "The security token included in the request is invalid.")
		return
	}

	var in struct {
		TableName                 string
		Key                       Record
		ExclusiveStartKey         Record
		FilterExpression          string
		ExpressionAttributeNames  map[string]string
		ExpressionAttributeValues Record
	}
	_ = json.Unmarshal(body, &in)
	if tables != nil && !tables[in.TableName] {
		writeErr(w, http.StatusBadRequest, "ResourceNotFoundException", "Requested resource not found")
		return
	}
	w.Header().Set("Content-Type", "application/x-amz-json-1.0")
	switch target := r.Header.Get("X-Amz-Target"); {
	case strings.HasSuffix(target, ".Scan"):
		start := 0
		if k, ok := in.ExclusiveStartKey["post-id"]; ok {
			start, _ = strconv.Atoi(k["N"])
		}
		end := len(records)
		out := map[string]any{}
		if pageSize > 0 && start+pageSize < end {
			end = start + pageSize
			out["LastEvaluatedKey"] = Record{"post-id": {"N": strconv.Itoa(end)}}
		}
		if start > end {
			start = end
		}
		items := filterContains(records[start:end], in.FilterExpression, in.ExpressionAttributeNames, in.ExpressionAttributeValues)
		out["Items"] = items
		out["Count"] = len(items)
		out["ScannedCount"] = end - start
		_ = json.NewEncoder(w).Encode(out)
	case strings.HasSuffix(target, ".GetItem"):
		want := in.Key["post-id"]["N"]
		for _, rec := range records {
			if rec["post-id"]["N"] == want {
				_ = json.NewEncoder(w).Encode(map[string]any{"Item": rec})
				return
			}
		}
		_, _ = w.Write([]byte("{}"))
	case strings.HasSuffix(target, ".PutItem"):
		_, _ = w.Write([]byte("{}"))
	default:
		writeErr(w, http.StatusBadRequest, "UnknownOperationException", "operation not faked: "+target)
	}
}

// containsExpr matches a filter that is exactly one contains(#name, :value),
// the only filter the server sends (category pages).
var containsExpr = regexp.MustCompile(`^\s*contains\s*\(\s*(#\w+)\s*,\s*(:\w+)\s*\)\s*$`)

// filterContains applies a single contains() filter on a string attribute.
// Any other filter expression is ignored and every item is returned.
func filterContains(items []Record, expr string, names map[string]string, values Record) []Record {
	m := containsExpr.FindStringSubmatch(expr)
	if m == nil {
		return items
	}
	attr, want := names[m[1]], values[m[2]]["S"]
	out := []Record{}
	for _, it := range items {
		if strings.Contains(it[attr]["S"], want) {
			out = append(out, it)
		}
	}
	return out
}
