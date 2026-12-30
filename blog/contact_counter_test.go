package main

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/testutil"
)

// The alert for a new contact message watches how much this counter grew. The
// first message after a restart counts only if the counter was there before it.
func TestContactAnswersAreCountedFromZero(t *testing.T) {
	requests := prometheus.NewCounterVec(prometheus.CounterOpts{Name: "blog_http_requests_total", Help: "h"}, []string{"method", "route", "status"})
	countContactFromZero(requests)
	want := "# HELP blog_http_requests_total h\n# TYPE blog_http_requests_total counter\n"
	for _, status := range []int{200, 400, 401, 500} {
		want += fmt.Sprintf("blog_http_requests_total{method=\"POST\",route=\"/contact\",status=\"%d\"} 0\n", status)
	}
	if err := testutil.CollectAndCompare(requests, strings.NewReader(want)); err != nil {
		t.Error(err)
	}

	// and the server does so before anyone has sent the form
	r, _ := integrationServer(t)
	metrics := get(r, http.MethodGet, "/metrics", "").Body.String()
	for _, status := range []int{200, 400, 401, 500} {
		if s := fmt.Sprintf(`blog_http_requests_total{method="POST",route="/contact",status="%d"}`, status); !strings.Contains(metrics, s) {
			t.Errorf("/metrics has no %s", s)
		}
	}
}
