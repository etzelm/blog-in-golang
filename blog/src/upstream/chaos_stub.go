//go:build !chaos

package upstream

import (
	"net/http"
	"os"

	log "github.com/sirupsen/logrus"
)

// enableChaos is the default build's version: the fault injector is not
// compiled in, so UPSTREAM_CHAOS can only be reported and ignored.
func enableChaos(rt http.RoundTripper) http.RoundTripper {
	if os.Getenv("UPSTREAM_CHAOS") != "" {
		log.Error("UPSTREAM_CHAOS ignored: binary built without the chaos tag")
	}
	return rt
}
