package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/propagation"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
	"go.opentelemetry.io/otel/trace"
)

// keepOTelGlobals restores the global tracer provider and propagator after t.
func keepOTelGlobals(t *testing.T) {
	prevTP, prevProp := otel.GetTracerProvider(), otel.GetTextMapPropagator()
	t.Cleanup(func() {
		otel.SetTracerProvider(prevTP)
		otel.SetTextMapPropagator(prevProp)
	})
}

func TestTraceparentJoinsServerSpanWithRoute(t *testing.T) {
	silenceLogrus(t)
	gin.SetMode(gin.TestMode)
	exp := tracetest.NewInMemoryExporter()
	tp := sdktrace.NewTracerProvider(sdktrace.WithSyncer(exp))
	t.Cleanup(func() { _ = tp.Shutdown(context.Background()) })
	keepOTelGlobals(t)
	otel.SetTracerProvider(tp)
	otel.SetTextMapPropagator(propagation.TraceContext{})

	engine, _, err := newEngine("templates/*")
	if err != nil {
		t.Fatal(err)
	}
	const traceID, parentID = "4bf92f3577b34da6a3ce929d0e0e4736", "00f067aa0ba902b7"
	for _, path := range []string{"/contact", "/healthz", "/metrics", "/public/css/none.css", "/realtor/assets/none.js"} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Header.Set("traceparent", "00-"+traceID+"-"+parentID+"-01")
		engine.ServeHTTP(httptest.NewRecorder(), req)
	}

	spans := exp.GetSpans()
	if len(spans) != 1 {
		t.Fatalf("want 1 span (only /contact is traced), got %d: %v", len(spans), spans)
	}
	s := spans[0]
	if got := s.SpanContext.TraceID().String(); got != traceID {
		t.Errorf("trace id = %s, want the incoming %s", got, traceID)
	}
	if got := s.Parent.SpanID().String(); got != parentID {
		t.Errorf("parent span id = %s, want the incoming %s", got, parentID)
	}
	if s.SpanKind != trace.SpanKindServer {
		t.Errorf("span kind = %v, want server", s.SpanKind)
	}
	route := ""
	for _, a := range s.Attributes {
		if a.Key == "http.route" {
			route = a.Value.AsString()
		}
	}
	if route != "/contact" {
		t.Errorf("http.route = %q, want /contact", route)
	}
}

func TestTracingOffWithoutEndpoint(t *testing.T) {
	before := otel.GetTracerProvider()
	shutdown, err := setupTracing(context.Background(), func(string) string { return "" })
	if err != nil || shutdown == nil {
		t.Fatalf("setupTracing with no env: shutdown nil=%v, err=%v", shutdown == nil, err)
	}
	if otel.GetTracerProvider() != before {
		t.Error("setupTracing with no env replaced the global tracer provider")
	}
	if err := shutdown(context.Background()); err != nil {
		t.Errorf("no-op shutdown: %v", err)
	}
}

func TestTracingOnWithEndpointStartsWithoutCollector(t *testing.T) {
	// Nothing listens on port 1: setup must not dial, and shutdown with no
	// spans must return promptly.
	t.Setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://127.0.0.1:1")
	keepOTelGlobals(t)
	start := time.Now()
	shutdown, err := setupTracing(context.Background(), os.Getenv)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := otel.GetTracerProvider().(*sdktrace.TracerProvider); !ok {
		t.Errorf("global tracer provider is %T, want the SDK provider", otel.GetTracerProvider())
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := shutdown(ctx); err != nil {
		t.Errorf("shutdown: %v", err)
	}
	if d := time.Since(start); d > 2*time.Second {
		t.Errorf("setup and shutdown took %s with no collector", d)
	}
}
