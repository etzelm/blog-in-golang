package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"io"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/caddyserver/certmagic"
)

// selfSigned returns a server certificate for 127.0.0.1 and a pool that
// trusts it. No network, no CA.
func selfSigned(t *testing.T) (tls.Certificate, *x509.CertPool) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "blog test"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(leaf)
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key, Leaf: leaf}, pool
}

// startTLS runs tlsServers on ephemeral loopback ports through serve and
// returns the listeners, the trust pool, a cancel func and a wait func for
// serve's result (ok is false if serve has not returned within d).
func startTLS(t *testing.T, redirect, app http.Handler, grace time.Duration) ([]listener, *x509.CertPool, context.CancelFunc, func(d time.Duration) (error, bool)) {
	t.Helper()
	cert, pool := selfSigned(t)
	in := &tls.Config{Certificates: []tls.Certificate{cert}, NextProtos: []string{"acme-tls/1"}}
	ls, err := tlsServers(in, redirect, app, "127.0.0.1:0", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(in.NextProtos, []string{"acme-tls/1"}) {
		t.Fatalf("input config changed: NextProtos %v", in.NextProtos)
	}
	ctx, cancel := context.WithCancel(context.Background())
	finished := make(chan struct{})
	var serveErr error
	go func() { serveErr = serve(ctx, ls, grace); close(finished) }()
	wait := func(d time.Duration) (error, bool) {
		select {
		case <-finished:
			return serveErr, true
		case <-time.After(d):
			return nil, false
		}
	}
	t.Cleanup(func() {
		cancel()
		if _, ok := wait(10 * time.Second); !ok {
			t.Error("serve did not return after cancel")
		}
	})
	return ls, pool, cancel, wait
}

func appHandler(w http.ResponseWriter, r *http.Request) {
	io.WriteString(w, "app "+r.Proto+" "+r.URL.RequestURI())
}

func TestTLSServersServeAppWithH2AndHTTP1(t *testing.T) {
	ls, pool, _, _ := startTLS(t, http.HandlerFunc(httpsRedirect), http.HandlerFunc(appHandler), 2*time.Second)
	if got, want := ls[1].srv.TLSConfig.NextProtos, []string{"h2", "http/1.1", "acme-tls/1"}; !slices.Equal(got, want) {
		t.Fatalf("NextProtos = %v, want %v (acme-tls/1 must survive the prepend)", got, want)
	}
	url := "https://" + ls[1].ln.Addr().String() + "/posts?page=2"

	for _, tc := range []struct {
		name  string
		h2    bool
		proto string
	}{{"h2", true, "HTTP/2.0"}, {"http1", false, "HTTP/1.1"}} {
		t.Run(tc.name, func(t *testing.T) {
			tr := &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool}, ForceAttemptHTTP2: tc.h2}
			if !tc.h2 {
				tr.TLSNextProto = map[string]func(string, *tls.Conn) http.RoundTripper{}
			}
			defer tr.CloseIdleConnections()
			res, err := (&http.Client{Transport: tr}).Get(url)
			if err != nil {
				t.Fatal(err)
			}
			body, _ := io.ReadAll(res.Body)
			res.Body.Close()
			if res.StatusCode != 200 || res.Proto != tc.proto || string(body) != "app "+tc.proto+" /posts?page=2" {
				t.Fatalf("got %d %s %q", res.StatusCode, res.Proto, body)
			}
		})
	}

	// ALPN at the TLS layer, including the ACME TLS-ALPN protocol.
	for _, proto := range []string{"h2", "http/1.1", "acme-tls/1"} {
		conn, err := tls.Dial("tcp", ls[1].ln.Addr().String(), &tls.Config{RootCAs: pool, NextProtos: []string{proto}})
		if err != nil {
			t.Fatalf("%s: %v", proto, err)
		}
		if got := conn.ConnectionState().NegotiatedProtocol; got != proto {
			t.Errorf("offered %s, negotiated %q", proto, got)
		}
		conn.Close()
	}
}

func noFollow(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

func TestTLSServersRedirectPlainHTTP(t *testing.T) {
	ls, _, _, _ := startTLS(t, redirectHandler(nil), http.HandlerFunc(appHandler), 2*time.Second)
	req, _ := http.NewRequest("GET", "http://"+ls[0].ln.Addr().String()+"/article/7?x=1&y=two", nil)
	req.Host = "www.example.test:8080"
	res, err := (&http.Client{CheckRedirect: noFollow}).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusMovedPermanently {
		t.Fatalf("status %d, want 301", res.StatusCode)
	}
	if got, want := res.Header.Get("Location"), "https://www.example.test/article/7?x=1&y=two"; got != want {
		t.Fatalf("Location %q, want %q", got, want)
	}
	if !res.Close {
		t.Error("redirect should close the plain HTTP connection")
	}
}

// A pending HTTP-01 challenge, stored the way certmagic's distributed solver
// stores it (this is how renewals reach the :80 server), is answered on the
// plain HTTP server before the redirect; other paths still redirect.
func TestRedirectHandlerAnswersACMEChallengeFirst(t *testing.T) {
	const host, token, keyAuth = "www.example.test", "tok_123-abc", "tok_123-abc.thumbprint"
	dir := t.TempDir()
	var cfg *certmagic.Config
	cache := certmagic.NewCache(certmagic.CacheOptions{
		GetConfigForCert: func(certmagic.Certificate) (*certmagic.Config, error) { return cfg, nil },
	})
	t.Cleanup(cache.Stop)
	cfg = certmagic.New(cache, certmagic.Config{Storage: &certmagic.FileStorage{Path: dir}})
	issuer := certmagic.NewACMEIssuer(cfg, certmagic.ACMEIssuer{CA: "https://ca.example.test/directory", Agreed: true})
	cfg.Issuers = []certmagic.Issuer{issuer}

	chal, _ := json.Marshal(map[string]any{
		"type": "http-01", "url": "https://ca.example.test/chal/1", "status": "pending",
		"token": token, "keyAuthorization": keyAuth,
		"identifier": map[string]string{"type": "dns", "value": host},
	})
	p := filepath.Join(dir, "acme", certmagic.StorageKeys.Safe(issuer.IssuerKey()), "challenge_tokens", certmagic.StorageKeys.Safe(host)+".json")
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, chal, 0o600); err != nil {
		t.Fatal(err)
	}

	ls, _, _, _ := startTLS(t, redirectHandler(cfg.Issuers), http.HandlerFunc(appHandler), 2*time.Second)
	get := func(path string) (int, string, string) {
		req, _ := http.NewRequest("GET", "http://"+ls[0].ln.Addr().String()+path, nil)
		req.Host = host
		res, err := (&http.Client{CheckRedirect: noFollow}).Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(b), res.Header.Get("Location")
	}
	if code, body, _ := get("/.well-known/acme-challenge/" + token); code != 200 || body != keyAuth {
		t.Fatalf("challenge: %d %q, want 200 %q", code, body, keyAuth)
	}
	if code, _, loc := get("/.well-known/acme-challenge/other"); code != 301 || loc != "https://"+host+"/.well-known/acme-challenge/other" {
		t.Fatalf("unknown token: %d %q, want the redirect", code, loc)
	}
	if code, _, loc := get("/posts"); code != 301 || loc != "https://"+host+"/posts" {
		t.Fatalf("page: %d %q, want the redirect", code, loc)
	}
}

func TestTLSServersTimeouts(t *testing.T) {
	ls, err := tlsServers(&tls.Config{}, http.NotFoundHandler(), http.NotFoundHandler(), "127.0.0.1:0", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ls[0].ln.Close()
	defer ls[1].ln.Close()
	r, s := ls[0].srv, ls[1].srv
	if r.ReadHeaderTimeout != 5*time.Second || r.ReadTimeout != 5*time.Second || r.WriteTimeout != 5*time.Second ||
		r.IdleTimeout != 5*time.Second || r.MaxHeaderBytes != maxHeaderBytes || r.TLSConfig != nil {
		t.Errorf("redirect server limits: %+v", r)
	}
	if s.ReadHeaderTimeout != readHeaderTimeout || s.ReadTimeout != readTimeout || s.WriteTimeout != writeTimeout ||
		s.IdleTimeout != idleTimeout || s.MaxHeaderBytes != maxHeaderBytes || s.TLSConfig == nil {
		t.Errorf("https server limits: %+v", s)
	}
}

func TestTLSServersDrainOnCancel(t *testing.T) {
	started, release := make(chan struct{}), make(chan struct{})
	slow := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		<-release
		io.WriteString(w, "done")
	})
	const grace = 3 * time.Second
	ls, pool, cancel, wait := startTLS(t, redirectHandler(nil), slow, grace)
	tr := &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool}, ForceAttemptHTTP2: true}
	defer tr.CloseIdleConnections()
	type result struct {
		body string
		err  error
	}
	got := make(chan result, 1)
	go func() {
		res, err := (&http.Client{Transport: tr}).Get("https://" + ls[1].ln.Addr().String() + "/")
		if err != nil {
			got <- result{err: err}
			return
		}
		b, _ := io.ReadAll(res.Body)
		res.Body.Close()
		got <- result{body: string(b)}
	}()
	<-started
	t0 := time.Now()
	cancel()
	time.Sleep(200 * time.Millisecond)
	close(release)
	if r := <-got; r.err != nil || r.body != "done" {
		t.Fatalf("in-flight request: %q %v", r.body, r.err)
	}
	err, ok := wait(grace + time.Second)
	if !ok {
		t.Fatal("serve did not return within grace")
	}
	if err != nil {
		t.Fatalf("serve = %v, want nil", err)
	}
	if d := time.Since(t0); d > grace {
		t.Errorf("drain took %s, grace is %s", d, grace)
	}
	for i, l := range ls {
		if c, err := net.DialTimeout("tcp", l.ln.Addr().String(), time.Second); err == nil {
			c.Close()
			t.Errorf("listener %d still accepts after drain", i)
		}
	}
}

func TestTLSServersSecondListenFailureClosesFirst(t *testing.T) {
	busy, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer busy.Close()
	free, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	freeAddr := free.Addr().String()
	free.Close()

	if _, err := tlsServers(&tls.Config{}, http.NotFoundHandler(), http.NotFoundHandler(), freeAddr, busy.Addr().String()); err == nil {
		t.Fatal("want an error when the HTTPS address is taken")
	}
	again, err := net.Listen("tcp", freeAddr)
	if err != nil {
		t.Fatalf("the first listener was left open: %v", err)
	}
	again.Close()
}
