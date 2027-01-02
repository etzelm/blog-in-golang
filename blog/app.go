package main

import (
	"context"
	"math/rand/v2"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/etzelm/blog-in-golang/src/handlers"
	"github.com/etzelm/blog-in-golang/src/models"
	"github.com/etzelm/blog-in-golang/src/pagecache"
	"github.com/etzelm/blog-in-golang/src/view"
	"github.com/etzelm/blog-in-golang/src/weather"
	"github.com/gin-contrib/gzip"
	"github.com/gin-contrib/static"
	"github.com/gin-gonic/gin"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	log "github.com/sirupsen/logrus"
	"github.com/yukitsune/lokirus"
)

// Prometheus metrics. Labels:
//   - method:   HTTP method (GET, POST, …)
//   - route:    c.FullPath() — the route TEMPLATE (e.g. /article/:article_id),
//     never the raw path. Keeps label cardinality bounded and prevents
//     path parameters / query values from leaking into Prometheus.
//   - status:   HTTP status code as string.
var (
	httpRequestsTotal = prometheus.NewCounterVec(
		prometheus.CounterOpts{
			Name: "blog_http_requests_total",
			Help: "Total HTTP requests served, labeled by method, route template, and status code.",
		},
		[]string{"method", "route", "status"},
	)
	httpRequestDuration = prometheus.NewHistogramVec(
		prometheus.HistogramOpts{
			Name:    "blog_http_request_duration_seconds",
			Help:    "HTTP request duration in seconds, labeled by method, route template, and status code.",
			Buckets: prometheus.DefBuckets,
		},
		[]string{"method", "route", "status"},
	)
	pageCacheRequests = prometheus.NewCounterVec(
		prometheus.CounterOpts{
			Name: "blog_page_cache_requests_total",
			Help: "Page route requests by page cache result: hit, coalesced, miss, stale, bypass.",
		},
		[]string{"result"},
	)
	pageCacheEntries = prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "blog_page_cache_entries",
		Help: "Pages held in the in-memory page cache.",
	})
	pageCacheBytes = prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "blog_page_cache_bytes",
		Help: "Bytes held in the in-memory page cache (plain plus gzip bodies).",
	})
)

// pagePaths are the route templates served through the page cache. They are
// compressed by the page cache itself (after the cache), so the global gzip
// middleware skips them.
var pagePaths = []string{"/", "/posts", "/article/:article_id", "/category/:category", "/search.json"}

// pageGzipExclusions matches the request paths of pagePaths.
var pageGzipExclusions = []string{`^/$`, `^/posts$`, `^/article/`, `^/category/`, `^/search\.json$`}

// piecewiseFiles are packed already and read piece by piece with HTTP ranges
// (public/js/terrain/format.js), which a gzipped body has no room for.
var piecewiseFiles = []string{`^/public/terrain/(forest|homes)\.bin$`}

// weatherPaths compress their bodies once per build themselves
// (weather.encoded), so the global gzip middleware skips them.
var weatherPaths = []string{`^/api/(weather|clouds)$`}

// newPageCache builds the page cache with the server's settings. One hour
// fresh, seven days stale-on-error, at most 128 pages or 16 MiB. Requests with
// the realtor session cookies skip it. No query parameter is part of the key.
func newPageCache() *pagecache.Cache {
	return pagecache.New(pagecache.Options{
		TTL:           time.Hour,
		MaxStale:      7 * 24 * time.Hour,
		MaxEntries:    128,
		MaxBytes:      16 << 20,
		BypassCookies: []string{"userToken", "user"},
		Observe:       func(r pagecache.Result) { pageCacheRequests.WithLabelValues(string(r)).Inc() },
		OnSize: func(entries, bytes int) {
			pageCacheEntries.Set(float64(entries))
			pageCacheBytes.Set(float64(bytes))
		},
	})
}

// lokiHook is the background Loki delivery, nil when LOKI_URL is unset.
var lokiHook *asyncHook

type envHook struct{ env string }

func (h *envHook) Levels() []log.Level     { return log.AllLevels }
func (h *envHook) Fire(e *log.Entry) error { e.Data["env"] = h.env; return nil }

func init() {
	log.SetFormatter(&log.JSONFormatter{
		TimestampFormat: time.RFC3339Nano,
	})

	envName := os.Getenv("ENV_NAME")
	if envName == "" {
		envName = "dev"
	}
	log.AddHook(&envHook{env: envName})

	if lokiURL := os.Getenv("LOKI_URL"); lokiURL != "" {
		opts := lokirus.NewLokiHookOptions().
			WithBasicAuth(os.Getenv("LOKI_USERNAME"), os.Getenv("LOKI_PASSWORD")).
			WithFormatter(&log.JSONFormatter{
				TimestampFormat: time.RFC3339Nano,
			}).
			WithStaticLabels(lokirus.Labels{
				"service": "blog-in-golang-gcp",
				"env":     "gcp",
				"source":  "lokirus",
			}).
			WithHttpClient(&http.Client{Timeout: logSendTimeout})
		hook := lokirus.NewLokiHookWithOpts(
			lokiURL,
			opts,
			log.InfoLevel, log.WarnLevel, log.ErrorLevel, log.FatalLevel, log.PanicLevel,
		)
		// Shipped in the background: see loghook.go.
		lokiHook = newAsyncHook(hook, logQueueSize)
		log.AddHook(lokiHook)
	}

	countContactFromZero(httpRequestsTotal)
	prometheus.MustRegister(httpRequestsTotal, httpRequestDuration, pageCacheRequests, pageCacheEntries, pageCacheBytes)
}

// countContactFromZero makes the answers to a sent contact form exist at 0 from
// the start. Otherwise Prometheus first sees the counter at 1, which is no
// increase, and the alert for a new message misses the first one after every
// restart.
func countContactFromZero(requests *prometheus.CounterVec) {
	for _, status := range []int{http.StatusOK, http.StatusBadRequest, http.StatusUnauthorized, http.StatusInternalServerError} {
		requests.WithLabelValues(http.MethodPost, "/contact", strconv.Itoa(status))
	}
}

var RandomOne int = randRange(1, 9)
var RandomTwo int = randRange(1, 9)

// exit is os.Exit; tests replace it so a failed start does not end the test
// binary.
var exit = os.Exit

// main starts the server (see run in server.go). A configuration or start
// failure exits non-zero with a clear message, so the container restart
// policy and the deploy smoke test see it.
//
// Notes kept from the earlier main:
//   - gin.New() instead of gin.Default(): Default() adds Gin's text-format
//     access logger, which Loki's `| json` parser can't read. The JSON access
//     log lives in accessLogMiddleware; recoveryMiddleware logs panics.
//   - Template helpers (asset cache busting, lazy images) must be registered
//     before the templates are parsed (newEngine does that).
func main() {
	log.Info("Server is starting...")
	if err := run(context.Background(), os.Getenv); err != nil {
		log.WithError(err).Error("server stopped")
		exit(1)
	}
}

// Middlewares MUST be registered before routes — Gin snapshots
// engine.Handlers into each route's frozen handler chain at registration
// time (combineHandlers). Use() called AFTER routes are registered only
// affects the 404/405 handlers (rebuild404Handlers / rebuild405Handlers),
// not the real routes — which is why CSP, X-Frame-Options, Permissions-
// Policy, etc. were silently NOT being applied to any 200 response.
//
// metricsMiddleware is registered FIRST (in LoadMiddlewares) so it
// observes total end-to-end request time, including downstream middleware.
// Don't log the *gin.Engine as a structured field: it embeds gin.HandlerFunc
// slices that json.Marshal can't serialize.

// LoadStaticFileRoutes loads all api routes that serve static paths to server files.
func LoadStaticFileRoutes(server *gin.Engine) {

	server.StaticFile("/robots.txt", "./public/robots.txt")
	server.StaticFile("/favicon.ico", "./public/images/favicon.ico")
	server.Use(static.Serve("/public", static.LocalFile("./public", true)))
	server.Use(static.Serve("/realtor", static.LocalFile("./realtor/build", true)))
	server.Use(static.Serve("/realtor/new", static.LocalFile("./realtor/build", true)))
	server.Use(static.Serve("/realtor/search", static.LocalFile("./realtor/build", true)))
	server.Use(static.Serve("/realtor/listing", static.LocalFile("./realtor/build", true)))
	server.Use(static.Serve("/realtor/my-listing", static.LocalFile("./realtor/build", true)))
	server.Use(static.Serve("/realtor/my-listings", static.LocalFile("./realtor/build", true)))

}

// LoadServerRoutes loads all the custom api calls I've written for the server.
// It returns the page cache so the caller can purge it.
func LoadServerRoutes(server *gin.Engine) *pagecache.Cache {

	pages := newPageCache()
	pageHandlers := []gin.HandlerFunc{handlers.AboutPage, handlers.PostPage, handlers.ArticlePage, handlers.CategoryPage, handlers.SearchIndex}
	for i, p := range pagePaths {
		server.GET(p, pages.Handler(), pageHandlers[i])
		server.HEAD(p, pages.Handler(), pageHandlers[i])
	}
	server.GET("/sitemap.xml", handlers.Sitemap)
	server.HEAD("/sitemap.xml", handlers.Sitemap)
	server.GET("/contact", handlers.ContactPage(&RandomOne, &RandomTwo))
	server.POST("/contact", handlers.ContactResponse(&RandomOne, &RandomTwo))
	server.GET("/listing/:listing", handlers.ListingGETAPI)
	server.GET("/listings", handlers.ListingsGETAPI)
	server.GET("/realtor/photo", handlers.ListingPhotoGETAPI)
	server.GET("/auth", handlers.AuthPage)
	server.POST("/auth", handlers.AuthResponse)
	server.GET("/secure", handlers.SecurePage)
	server.POST("/listings/add", handlers.ListingPOSTAPI)
	server.POST("/upload/image", handlers.UploadImagePOSTAPI)

	// Live weather for the terrain scene. Our own small cache, not
	// cache.CachePage (see weather.Service); upstream calls only on demand.
	wx := weatherService()
	server.GET("/api/weather", wx.Handler)
	// The clouds as a grid of heights, for the devices that draw them as
	// volumes; 204 when there is none.
	server.GET("/api/clouds", wx.Sky().Handler)

	server.NoRoute(handlers.NotFoundPage)

	// Liveness probe — used by the container healthcheck and any external
	// uptime monitors. Deliberately cheap: no DynamoDB / S3 / external calls.
	// Just confirms the process is alive and the HTTP server is responding.
	server.GET("/healthz", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"status": "ok"})
	})

	// Prometheus scrape endpoint. Gated by metricsAuth (Bearer ${METRICS_TOKEN}
	// in prod; open if METRICS_TOKEN is unset, for local dev). Wrapped with
	// gin.WrapH because promhttp.Handler() is a stdlib http.Handler.
	server.GET("/metrics", metricsAuth(), gin.WrapH(promhttp.Handler()))

	return pages
}

// LoadMiddlewares loads third party and custom gin middlewares the server uses.
func LoadMiddlewares(server *gin.Engine) {

	server.Use(metricsMiddleware())
	server.Use(bodyLimitMiddleware())
	server.Use(accessLogMiddleware())
	server.Use(securityHeadersMiddleware())
	server.Use(staticCacheMiddleware())
	server.Use(unauthorizedMiddleware())
	// Exclude /metrics — promhttp.Handler() already compresses when the client
	// sends Accept-Encoding: gzip (Prometheus does). Wrapping it here would
	// gzip the response a second time, and Prometheus's single decompression
	// pass would leave it staring at "\x1f" (inner gzip magic) and emit:
	//   "expected a valid start token, got \"\\x1f\" (\"INVALID\")"
	// The page routes are compressed by the page cache, after the cache.
	server.Use(gzip.Gzip(gzip.BestCompression, gzip.WithExcludedPaths([]string{"/metrics"}),
		gzip.WithExcludedPathsRegexs(slices.Concat(pageGzipExclusions, piecewiseFiles, weatherPaths))))

}

// accessLogMiddleware emits one structured JSON line per request via
// logrus, replacing Gin's text-format access logger. Fields stay bounded
// (route TEMPLATE not raw path; numeric status; integer-µs latency), so
// Loki streams don't blow up on cardinality. Level escalates to Warn at
// 4xx and Error at 5xx so `{service="..."} | json | level="error"` in
// LogQL surfaces actual failures rather than every healthcheck ping.
func accessLogMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		c.Next()
		route := c.FullPath() // route TEMPLATE — same source as metrics labels
		if route == "" {
			route = "unmatched"
		}
		status := c.Writer.Status()
		latencyMicros := time.Since(start).Microseconds()
		entry := log.WithFields(log.Fields{
			"client_ip":  c.ClientIP(),
			"method":     c.Request.Method,
			"path":       c.Request.URL.Path,
			"route":      route,
			"status":     status,
			"latency_us": latencyMicros,
		})
		switch {
		case status >= 500:
			entry.Error("request")
		case status >= 400:
			entry.Warn("request")
		default:
			entry.Info("request")
		}
	}
}

// metricsMiddleware records request count + duration into the Prometheus
// counter/histogram vecs declared at package level. Skips /metrics itself so
// the scrape doesn't self-observe.
func metricsMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.Request.URL.Path == "/metrics" {
			c.Next()
			return
		}
		start := time.Now()
		c.Next()
		route := c.FullPath() // route TEMPLATE, not raw path — see vec docs
		if route == "" {
			route = "unmatched" // 404s without a registered template
		}
		status := strconv.Itoa(c.Writer.Status())
		method := c.Request.Method
		httpRequestsTotal.WithLabelValues(method, route, status).Inc()
		httpRequestDuration.WithLabelValues(method, route, status).Observe(time.Since(start).Seconds())
	}
}

// metricsAuth gates /metrics behind a bearer token when METRICS_TOKEN is set
// in the environment. If unset, /metrics is open — convenient for local dev,
// closed in prod by setting the secret. Token is captured at middleware
// construction time (process start) so we avoid a syscall per scrape.
func metricsAuth() gin.HandlerFunc {
	expected := os.Getenv("METRICS_TOKEN")
	return func(c *gin.Context) {
		if expected == "" {
			c.Next()
			return
		}
		if c.Request.Header.Get("Authorization") != "Bearer "+expected {
			c.AbortWithStatus(http.StatusUnauthorized)
			return
		}
		c.Next()
	}
}

// pageOnlyHeaders rule what a page may load, frame or use. On a script,
// picture, font or data file they do nothing (no workers here), and the home
// page would fetch them 60 times over, about 0.5 KiB each.
var pageOnlyHeaders = []string{"Content-Security-Policy", "X-Frame-Options", "Permissions-Policy"}

// notAPage tells files that a browser never shows as a page of their own: SVG,
// HTML and anything else keep every header.
func notAPage(path string) bool {
	switch filepath.Ext(path) {
	case ".js", ".css", ".bin", ".json", ".avif", ".webp", ".jpg", ".png", ".woff2":
		return true
	}
	return false
}

// noLastModified drops the file date the file server sets, just before the
// headers go out.
type noLastModified struct{ gin.ResponseWriter }

func (w noLastModified) WriteHeader(code int) {
	w.Header().Del("Last-Modified")
	w.ResponseWriter.WriteHeader(code)
}

func (w noLastModified) Write(b []byte) (int, error) {
	w.Header().Del("Last-Modified")
	return w.ResponseWriter.Write(b)
}

func (w noLastModified) WriteString(s string) (int, error) {
	w.Header().Del("Last-Modified")
	return w.ResponseWriter.WriteString(s)
}

// staticCacheMiddleware adds optimized caching headers for static files with proper cache strategies
func staticCacheMiddleware() gin.HandlerFunc {
	staticPrefixes := []string{
		"/public/", "/favicon.ico", "/robots.txt",
		"/realtor/assets/", "/realtor/js/", "/realtor/css/", "/realtor/images/", "/realtor/static/",
	}
	return func(c *gin.Context) {
		for _, prefix := range staticPrefixes {
			if strings.HasPrefix(c.Request.URL.Path, prefix) {
				// The realtor build hashes the names of what it writes to
				// assets/; the rest of it keeps its names, so it may change
				// under the same address and is kept for a day only.
				if strings.HasPrefix(prefix, "/realtor/") && prefix != "/realtor/assets/" {
					c.Header("Cache-Control", "public, max-age=86400")
					c.Header("Vary", "Accept-Encoding")
					c.Header("X-Content-Type-Options", "nosniff")
					break
				}
				// Enhanced caching with ETag support. The terrain modules import
				// each other by relative path; the import map in the page
				// (view.TerrainImportMap) sends them under a prefix with the hash
				// of all of them, served from the files themselves and kept only
				// while the hash is current. Unversioned requests must revalidate.
				immutable := true
				if file, current, ok := view.HashedModule(c.Request.URL.Path); ok {
					c.Request.URL.Path = file
					immutable = current
				} else if strings.HasPrefix(c.Request.URL.Path, "/public/js/terrain/") && c.Query("v") == "" {
					immutable = false
				}
				if immutable {
					c.Header("Cache-Control", "public, max-age=31536000, immutable")
					// never asked again, so nothing to compare a date with
					c.Writer = noLastModified{c.Writer}
				} else {
					c.Header("Cache-Control", "no-cache")
				}
				// the gzip middleware names Accept-Encoding itself when it compresses
				if !strings.Contains(c.GetHeader("Accept-Encoding"), "gzip") {
					c.Header("Vary", "Accept-Encoding")
				}
				// Add security headers for static assets
				c.Header("X-Content-Type-Options", "nosniff")
				if notAPage(c.Request.URL.Path) {
					h := c.Writer.Header()
					for _, k := range pageOnlyHeaders {
						h.Del(k)
					}
				}
				break
			}
		}
		c.Next()
	}
}

// unauthorizedMiddleware blocks access to common malicious request paths
func unauthorizedMiddleware() gin.HandlerFunc {
	blockedPatterns := []string{
		"wp-includes", "wp-content", "wp-login", ".git", "admin", ".php",
	}
	return func(c *gin.Context) {
		for _, pattern := range blockedPatterns {
			if strings.Contains(c.Request.URL.Path, pattern) {
				c.AbortWithStatus(401)
				return
			}
		}
		c.Next()
	}
}

// securityHeadersMiddleware adds comprehensive security and performance headers
func securityHeadersMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		// Security headers
		c.Header("X-Frame-Options", "DENY")
		c.Header("X-Content-Type-Options", "nosniff")
		// X-XSS-Protection deliberately NOT set — Chrome removed the XSSAuditor in
		// 2019 and the header has been known to introduce its own side-channel
		// vulnerabilities. Modern guidance (OWASP, MDN) is to omit it and rely on
		// the CSP below. https://owasp.org/www-project-secure-headers/#x-xss-protection
		c.Header("Referrer-Policy", "strict-origin-when-cross-origin")
		c.Header("Permissions-Policy", "geolocation=(), microphone=(), camera=()")

		// Content Security Policy (relaxed for external resources)
		csp := "default-src 'self'; " +
			"script-src 'self' 'unsafe-inline' https://files.mitchelletzel.com https://accounts.google.com; " +
			"style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com; " +
			"img-src 'self' data: https: blob:; " +
			"font-src 'self' https://fonts.gstatic.com; " +
			"connect-src 'self' https://files.mitchelletzel.com https://accounts.google.com; " +
			"frame-src https://accounts.google.com; " +
			"frame-ancestors 'none';"
		c.Header("Content-Security-Policy", csp)

		c.Next()
	}
}

// weatherService builds the weather endpoint. The User-Agent names the site
// and its public contact, both read from resume.json (the same data the
// site prints), so they are not written down twice.
func weatherService() *weather.Service {
	ua := ""
	if r, err := models.LoadResume(); err == nil && r.Basics.Blog != "" && r.Basics.Email != "" {
		ua = "(" + r.Basics.Blog + ", " + r.Basics.Email + ")"
	}
	return weather.FromEnv(ua)
}

// randRange generates a random integer between min and max, inclusive.
func randRange(min, max int) int {
	return rand.IntN(max-min+1) + min
}
