package main

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime/debug"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/caddyserver/certmagic"
	"github.com/etzelm/blog-in-golang/src/handlers"
	"github.com/etzelm/blog-in-golang/src/models"
	"github.com/etzelm/blog-in-golang/src/pagecache"
	"github.com/etzelm/blog-in-golang/src/pulls"
	"github.com/etzelm/blog-in-golang/src/view"
	"github.com/gin-gonic/gin"
	"github.com/prometheus/client_golang/prometheus"
	log "github.com/sirupsen/logrus"
)

// Server limits. The HTTP timeouts stop slow clients from holding
// connections (ReadHeaderTimeout is the slow-header defence); the shutdown
// grace fits inside Docker's default 10 s stop timeout.
const (
	readHeaderTimeout = 10 * time.Second
	readTimeout       = 30 * time.Second
	writeTimeout      = 2 * time.Minute
	idleTimeout       = 2 * time.Minute
	maxHeaderBytes    = 64 << 10
	defaultGrace      = 8 * time.Second

	defaultBodyLimit = 64 << 10 // forms and JSON
	listingBodyLimit = 1 << 20  // one listing as JSON
	uploadBodyLimit  = 11 << 20 // one image upload: 10 MiB image plus form framing
)

var (
	panicsTotal = prometheus.NewCounter(prometheus.CounterOpts{
		Name: "blog_panics_total",
		Help: "Handler panics recovered (each one was answered with a 500 page).",
	})
	upstreamRequests = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "blog_dependency_requests_total",
		Help: "Calls to data dependencies by dependency, operation and outcome (ok, not_found, timeout, error).",
	}, []string{"dependency", "operation", "outcome"})
	upstreamDuration = prometheus.NewHistogramVec(prometheus.HistogramOpts{
		Name:    "blog_dependency_request_duration_seconds",
		Help:    "Duration of calls to data dependencies, retries included.",
		Buckets: []float64{0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5},
	}, []string{"dependency", "operation"})
	buildInfo = prometheus.NewGaugeVec(prometheus.GaugeOpts{
		Name: "blog_build_info",
		Help: "Always 1; the version label is the VCS revision the binary was built from.",
	}, []string{"version"})
)

func init() {
	prometheus.MustRegister(panicsTotal, upstreamRequests, upstreamDuration, buildInfo)
	buildInfo.WithLabelValues(buildVersion()).Set(1)
	models.ObserveUpstream = func(dep, op, outcome string, d time.Duration) {
		upstreamRequests.WithLabelValues(dep, op, outcome).Inc()
		upstreamDuration.WithLabelValues(dep, op).Observe(d.Seconds())
	}
}

func buildVersion() string {
	if bi, ok := debug.ReadBuildInfo(); ok {
		for _, s := range bi.Settings {
			if s.Key == "vcs.revision" && len(s.Value) >= 12 {
				return s.Value[:12]
			}
		}
	}
	return "unknown"
}

// serverConfig is the environment the server needs, checked at start.
type serverConfig struct {
	deployment string
	domain     string
	addr       string
	grace      time.Duration
	tls        bool
}

// loadConfig reads and checks the environment. A wrong value is an error
// (the process exits with a clear message); a missing optional dependency is
// a warning (the server starts degraded).
func loadConfig(getenv func(string) string) (serverConfig, []string, error) {
	cfg := serverConfig{deployment: getenv("DEPLOYMENT"), domain: getenv("DOMAIN"), grace: defaultGrace}
	switch cfg.deployment {
	case "", "local":
	case "NAS", "GCP":
		cfg.tls = true
		if cfg.domain == "" {
			return cfg, nil, fmt.Errorf("DEPLOYMENT=%s serves HTTPS and needs DOMAIN (the certificate name)", cfg.deployment)
		}
	default:
		return cfg, nil, fmt.Errorf("DEPLOYMENT=%q is not one of local, NAS, GCP (or empty)", cfg.deployment)
	}
	port := getenv("PORT")
	if port == "" {
		port = "8080"
	}
	if n, err := strconv.Atoi(port); err != nil || n < 1 || n > 65535 {
		return cfg, nil, fmt.Errorf("PORT=%q is not a TCP port", port)
	}
	cfg.addr = ":" + port
	if g := getenv("SHUTDOWN_GRACE"); g != "" {
		d, err := time.ParseDuration(g)
		if err != nil || d <= 0 {
			return cfg, nil, fmt.Errorf("SHUTDOWN_GRACE=%q is not a positive duration (e.g. 8s)", g)
		}
		cfg.grace = d
	}
	var warn []string
	if getenv(models.ArticlesFixtureEnv) == "" && (getenv("AWS_ACCESS_KEY_ID") == "" || getenv("AWS_SECRET_ACCESS_KEY") == "") {
		warn = append(warn, "AWS credentials are not set: articles come from the SDK default chain or show as temporarily unavailable; the résumé page still renders")
	}
	if env := getenv("ENV_NAME"); (env == "prod" || env == "gcp") && getenv("METRICS_TOKEN") == "" {
		warn = append(warn, "METRICS_TOKEN is not set in "+env+": /metrics is open")
	}
	if _, err := models.LoadResume(); err != nil {
		warn = append(warn, "résumé data does not load ("+err.Error()+"): the home page renders without work history")
	}
	return cfg, warn, nil
}

// newEngine builds the gin engine with templates, middleware and routes.
// Missing or broken templates are an error: no page could render.
func newEngine(templateGlob string) (engine *gin.Engine, pages *pagecache.Cache, err error) {
	files, _ := filepath.Glob(templateGlob)
	if len(files) == 0 {
		return nil, nil, fmt.Errorf("no templates match %s: the image or working directory is incomplete", templateGlob)
	}
	engine = gin.New()
	engine.Use(tracingMiddleware())
	engine.Use(recoveryMiddleware())
	engine.SetFuncMap(view.Funcs())
	defer func() {
		if r := recover(); r != nil {
			engine, pages, err = nil, nil, fmt.Errorf("templates do not parse: %v", r)
		}
	}()
	engine.LoadHTMLGlob(templateGlob)
	LoadMiddlewares(engine)
	LoadStaticFileRoutes(engine)
	pages = LoadServerRoutes(engine)
	return engine, pages, nil
}

// recoveryMiddleware turns a handler panic into a logged error, a counted
// metric and the 500 page. The process keeps serving.
func recoveryMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		defer func() {
			r := recover()
			if r == nil {
				return
			}
			if r == http.ErrAbortHandler {
				panic(r) // net/http's own signal to drop the connection
			}
			panicsTotal.Inc()
			route := c.FullPath()
			if route == "" {
				route = "unmatched"
			}
			log.WithFields(log.Fields{"route": route, "panic": fmt.Sprint(r), "stack": string(debug.Stack())}).Error("handler panic recovered")
			if c.Writer.Written() {
				c.Abort()
				return
			}
			c.Abort()
			handlers.ServerErrorPage(c)
		}()
		c.Next()
	}
}

// bodyLimitMiddleware caps request bodies: uploads 10 MiB, a listing 1 MiB,
// everything else 64 KiB. A declared oversize body is refused with 413 before
// any handler reads it; an undeclared one fails when the handler reads past
// the cap.
func bodyLimitMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.Request.Body == nil || c.Request.Body == http.NoBody {
			c.Next()
			return
		}
		limit := int64(defaultBodyLimit)
		switch {
		case strings.HasPrefix(c.FullPath(), "/upload/image"):
			limit = uploadBodyLimit
		case strings.HasPrefix(c.FullPath(), "/listings/add"):
			limit = listingBodyLimit
		}
		if c.Request.ContentLength > limit {
			c.Header("Connection", "close")
			c.AbortWithStatus(http.StatusRequestEntityTooLarge)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, limit)
		c.Next()
	}
}

// newServer is an http.Server with the limits above.
func newServer(h http.Handler) *http.Server {
	return &http.Server{
		Handler:           h,
		ReadHeaderTimeout: readHeaderTimeout,
		ReadTimeout:       readTimeout,
		WriteTimeout:      writeTimeout,
		IdleTimeout:       idleTimeout,
		MaxHeaderBytes:    maxHeaderBytes,
	}
}

// listener pairs a server with the socket it serves.
type listener struct {
	srv *http.Server
	ln  net.Listener
}

// serve runs every server until ctx ends, then drains: new connections are
// refused and in-flight requests get up to grace to finish. A server that
// fails stops the others. It returns nil after a clean drain.
func serve(ctx context.Context, ls []listener, grace time.Duration) error {
	errc := make(chan error, len(ls))
	for _, l := range ls {
		go func(l listener) {
			var err error
			if l.srv.TLSConfig != nil {
				err = l.srv.ServeTLS(l.ln, "", "")
			} else {
				err = l.srv.Serve(l.ln)
			}
			if errors.Is(err, http.ErrServerClosed) {
				err = nil
			}
			errc <- err
		}(l)
	}
	var first error
	select {
	case <-ctx.Done():
		log.WithField("grace", grace.String()).Info("shutting down: draining in-flight requests")
	case first = <-errc:
		log.WithError(first).Error("a server stopped; shutting down the rest")
	}
	sctx, cancel := context.WithTimeout(context.Background(), grace)
	defer cancel()
	for _, l := range ls {
		if err := l.srv.Shutdown(sctx); err != nil && first == nil {
			first = fmt.Errorf("drain did not finish within %s: %w", grace, err)
		}
	}
	if first != nil {
		return first
	}
	log.Info("shutdown complete")
	return nil
}

// plainListeners serves HTTP on addr (behind the CDN or a proxy).
func plainListeners(addr string, h http.Handler) ([]listener, error) {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return nil, err
	}
	return []listener{{srv: newServer(h), ln: ln}}, nil
}

// tlsListeners obtains or loads the certificate for domain with certmagic
// (as certmagic.HTTPS did), then serves it with tlsServers on :80 and :443.
func tlsListeners(ctx context.Context, domain string, h http.Handler) ([]listener, error) {
	certmagic.DefaultACME.Agreed = true
	certmagic.DefaultACME.Email = "etzelm@live.com"
	cm := certmagic.NewDefault()
	if err := cm.ManageSync(ctx, []string{domain}); err != nil {
		return nil, fmt.Errorf("certificate for %s: %w", domain, err)
	}
	return tlsServers(cm.TLSConfig(), redirectHandler(cm.Issuers), h,
		fmt.Sprintf(":%d", certmagic.HTTPPort), fmt.Sprintf(":%d", certmagic.HTTPSPort))
}

// redirectHandler answers plain HTTP: the first issuer's ACME HTTP-01
// challenge when it is an ACME issuer (as certmagic.HTTPS did), and a
// redirect to HTTPS for everything else.
func redirectHandler(issuers []certmagic.Issuer) http.Handler {
	var h http.Handler = http.HandlerFunc(httpsRedirect)
	if len(issuers) > 0 {
		if am, ok := issuers[0].(*certmagic.ACMEIssuer); ok {
			h = am.HTTPChallengeHandler(h)
		}
	}
	return h
}

// tlsServers serves app over HTTPS on httpsAddr with a copy of tlsCfg that
// offers h2 and http/1.1 ahead of the config's own protocols (so acme-tls/1
// stays for the TLS-ALPN challenge), and redirect on httpAddr with short
// timeouts. If the second listen fails, the first listener is closed.
func tlsServers(tlsCfg *tls.Config, redirect, app http.Handler, httpAddr, httpsAddr string) ([]listener, error) {
	tlsCfg = tlsCfg.Clone()
	tlsCfg.NextProtos = append([]string{"h2", "http/1.1"}, tlsCfg.NextProtos...)
	http80 := &http.Server{Handler: redirect, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 5 * time.Second,
		WriteTimeout: 5 * time.Second, IdleTimeout: 5 * time.Second, MaxHeaderBytes: maxHeaderBytes}
	https := newServer(app)
	https.TLSConfig = tlsCfg
	ln80, err := net.Listen("tcp", httpAddr)
	if err != nil {
		return nil, err
	}
	ln443, err := net.Listen("tcp", httpsAddr)
	if err != nil {
		ln80.Close()
		return nil, err
	}
	return []listener{{srv: http80, ln: ln80}, {srv: https, ln: ln443}}, nil
}

// httpsRedirect sends plain HTTP visitors to the same URL over HTTPS.
func httpsRedirect(w http.ResponseWriter, r *http.Request) {
	host := r.Host
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	w.Header().Set("Connection", "close")
	http.Redirect(w, r, "https://"+host+r.URL.RequestURI(), http.StatusMovedPermanently)
}

// startPictureCheck reads the list of article picture copies and starts asking
// the files host for them (view.CheckPictures): a page names the AVIF and WebP
// copies only once they are uploaded, which is at a release. PICTURES_LIVE=1
// takes them as uploaded (test runs without a network).
func startPictureCheck(ctx context.Context, getenv func(string) string, purge func()) {
	if err := view.LoadPictures(); err != nil {
		log.WithError(err).Warn("article pictures stay PNG only")
		return
	}
	if getenv("PICTURES_LIVE") == "1" {
		view.MarkPicturesLive()
		return
	}
	client := &http.Client{Timeout: 5 * time.Second}
	go view.CheckPictures(ctx, client, 10*time.Minute, func() {
		purge()
		log.Info("article picture copies found on the files host, page cache purged")
	})
}

// run starts the server and blocks until SIGTERM or SIGINT, then drains.
// SIGHUP purges the page cache.
func run(parent context.Context, getenv func(string) string) error {
	cfg, warnings, err := loadConfig(getenv)
	if err != nil {
		return err
	}
	for _, w := range warnings {
		log.Warn(w)
	}
	shutdownTracing, err := setupTracing(parent, getenv)
	if err != nil {
		log.WithError(err).Warn("tracing is off: OTLP exporter setup failed")
	}
	defer func() {
		tctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := shutdownTracing(tctx); err != nil {
			log.WithError(err).Warn("tracing shutdown did not flush")
		}
	}()
	gin.SetMode(gin.ReleaseMode)
	engine, pages, err := newEngine("templates/*")
	if err != nil {
		return err
	}
	log.WithField("version", buildVersion()).Info("Gin server created.")

	ctx, stop := signal.NotifyContext(parent, syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	hup := make(chan os.Signal, 1)
	signal.Notify(hup, syscall.SIGHUP)
	defer signal.Stop(hup)
	go func() {
		for {
			select {
			case <-hup:
				pages.Purge()
				log.Info("page cache purged (SIGHUP)")
			case <-ctx.Done():
				return
			}
		}
	}()
	go rotateRobotCheck(ctx)
	startPictureCheck(ctx, getenv, pages.Purge)
	count := pulls.FromEnv(getenv, showPullCount(pages))
	count.Restore()
	go count.Run(ctx)

	var ls []listener
	if cfg.tls {
		ls, err = tlsListeners(ctx, cfg.domain, engine)
	} else {
		ls, err = plainListeners(cfg.addr, engine)
	}
	if err != nil {
		return err
	}
	log.WithFields(log.Fields{"deployment": cfg.deployment, "tls": cfg.tls}).Info("serving")
	err = serve(ctx, ls, cfg.grace)
	if lokiHook != nil {
		lokiHook.Close(logSendTimeout)
	}
	return err
}

// showPullCount puts a new pull request count on the home page: the next visit
// renders it again. A render already under way can still store the old number;
// that page lives for the cache's hour at most.
func showPullCount(pages *pagecache.Cache) func(int) {
	return func(n int) {
		handlers.MergedPulls.Store(int64(n))
		pages.Expire("/")
	}
}

// changeRobotCheck gives the contact form a new sum; the old one still counts
// until the next change.
func changeRobotCheck() {
	handlers.PreviousSum.Store(int64(RandomOne + RandomTwo))
	RandomOne = randRange(1, 9)
	RandomTwo = randRange(1, 9)
}

// rotateRobotCheck changes the contact form's sum every three hours.
func rotateRobotCheck(ctx context.Context) {
	t := time.NewTicker(3 * time.Hour)
	defer t.Stop()
	for {
		select {
		case <-t.C:
			changeRobotCheck()
		case <-ctx.Done():
			return
		}
	}
}
