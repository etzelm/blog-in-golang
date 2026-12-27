package upstream

import "github.com/prometheus/client_golang/prometheus"

// Metrics on the existing /metrics endpoint. Labels are bounded: source
// names and keys come from constants.
var (
	upstreamCalls = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "blog_upstream_calls_total",
		Help: "Upstream data calls and refusals by source and result (ok, not_modified, error, invalid, interval, backoff, breaker, ceiling, peer).",
	}, []string{"source", "result"})
	upstreamErrors = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "blog_upstream_errors_total",
		Help: "Failed upstream calls by source.",
	}, []string{"source"})
	cacheResults = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "blog_upstream_cache_total",
		Help: "Upstream cache lookups by source and outcome (fresh, stale, unavailable).",
	}, []string{"source", "outcome"})
	dataAge = prometheus.NewGaugeVec(prometheus.GaugeOpts{
		Name: "blog_upstream_data_age_seconds",
		Help: "Age of the data served per source key, at the last lookup.",
	}, []string{"source", "key"})
)

func init() {
	prometheus.MustRegister(upstreamCalls, upstreamErrors, cacheResults, dataAge)
}
