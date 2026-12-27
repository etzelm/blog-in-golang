package upstream

import (
	"context"
	"net/http"
)

// The chaos injector (chaos.go, built only with -tags chaos) needs to know
// which source a request belongs to. The fetch layer puts the name on the
// request context; nothing else reads it in a normal build.

type sourceKey struct{}

func withSource(ctx context.Context, name string) context.Context {
	return context.WithValue(ctx, sourceKey{}, name)
}

func sourceName(r *http.Request) string {
	n, _ := r.Context().Value(sourceKey{}).(string)
	return n
}
