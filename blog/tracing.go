package main

import (
	"context"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"go.opentelemetry.io/contrib/instrumentation/github.com/gin-gonic/gin/otelgin"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
)

// serviceName is the default service.name; OTEL_SERVICE_NAME overrides it.
const serviceName = "blog-in-golang"

// setupTracing exports OTLP/HTTP server spans when OTEL_EXPORTER_OTLP_ENDPOINT
// or OTEL_EXPORTER_OTLP_TRACES_ENDPOINT is set. The exporter reads the rest of
// the standard OTEL_* env itself. With neither set, nothing is installed: the
// middleware runs on OTel's no-op defaults and ignores traceparent. An
// unreachable collector only drops spans; requests are never blocked. The
// returned shutdown flushes pending spans; it is never nil.
func setupTracing(ctx context.Context, getenv func(string) string) (func(context.Context) error, error) {
	noop := func(context.Context) error { return nil }
	if getenv("OTEL_EXPORTER_OTLP_ENDPOINT") == "" && getenv("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT") == "" {
		return noop, nil
	}
	exp, err := otlptracehttp.New(ctx)
	if err != nil {
		return noop, err
	}
	res, err := resource.New(ctx,
		resource.WithAttributes(attribute.String("service.name", serviceName)),
		resource.WithFromEnv(), // OTEL_SERVICE_NAME, OTEL_RESOURCE_ATTRIBUTES
		resource.WithTelemetrySDK(),
	)
	if err != nil {
		return noop, err
	}
	tp := newTracerProvider(exp, sdktrace.WithResource(res))
	otel.SetTracerProvider(tp)
	otel.SetTextMapPropagator(propagation.NewCompositeTextMapPropagator(propagation.TraceContext{}, propagation.Baggage{}))
	return tp.Shutdown, nil
}

// newTracerProvider batches spans to exp with sensitive attributes removed.
// Sampling is parent-based: a request that arrives through Traefik is kept
// or dropped as Traefik decided, so the blog span is in the trace exactly
// when the edge span is. OTEL_TRACES_SAMPLER and OTEL_TRACES_SAMPLER_ARG
// still override this (read by the SDK when no sampler option is given).
func newTracerProvider(exp sdktrace.SpanExporter, opts ...sdktrace.TracerProviderOption) *sdktrace.TracerProvider {
	opts = append([]sdktrace.TracerProviderOption{sdktrace.WithBatcher(redactingExporter{exp})}, opts...)
	return sdktrace.NewTracerProvider(opts...)
}

// redactingExporter drops attributes that can carry personal data before
// export. otelgin records url.query (search terms, tokens, email addresses in
// links) and url.path; a path with "@" in it (an unmatched URL holding an
// address) is replaced. Bodies, cookies and other headers are never recorded
// by otelgin, so http.route, method, status and sizes are what remain.
type redactingExporter struct{ sdktrace.SpanExporter }

func (e redactingExporter) ExportSpans(ctx context.Context, spans []sdktrace.ReadOnlySpan) error {
	out := make([]sdktrace.ReadOnlySpan, len(spans))
	for i, s := range spans {
		out[i] = redactedSpan{s}
	}
	return e.SpanExporter.ExportSpans(ctx, out)
}

type redactedSpan struct{ sdktrace.ReadOnlySpan }

func (s redactedSpan) Attributes() []attribute.KeyValue {
	in := s.ReadOnlySpan.Attributes()
	out := make([]attribute.KeyValue, 0, len(in))
	for _, a := range in {
		switch {
		case a.Key == "url.query", a.Key == "url.full", a.Key == "http.request.header.cookie":
			continue
		case a.Key == "url.path" && strings.Contains(a.Value.Emit(), "@"):
			out = append(out, attribute.String("url.path", "REDACTED"))
		default:
			out = append(out, a)
		}
	}
	return out
}

// untracedPaths and untracedPrefixes get no span: the healthcheck (every 30 s),
// the Prometheus scrape and static files (the staticCacheMiddleware list plus
// the Vite build's /realtor/assets/).
var (
	untracedPaths    = map[string]bool{"/healthz": true, "/metrics": true, "/favicon.ico": true, "/robots.txt": true, "/sitemap.xml": true}
	untracedPrefixes = []string{"/public/", "/realtor/assets/", "/realtor/js/", "/realtor/css/", "/realtor/images/", "/realtor/static/"}
)

// traced reports whether a request gets a server span.
func traced(r *http.Request) bool {
	if untracedPaths[r.URL.Path] {
		return false
	}
	for _, p := range untracedPrefixes {
		if strings.HasPrefix(r.URL.Path, p) {
			return false
		}
	}
	return true
}

// tracingMiddleware starts a server span per request, joined to an incoming
// W3C traceparent and named by the gin route (http.route).
func tracingMiddleware() gin.HandlerFunc {
	return otelgin.Middleware(serviceName, otelgin.WithFilter(traced))
}
