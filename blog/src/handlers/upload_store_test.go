package handlers

import (
	"bytes"
	"context"
	"encoding/pem"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// putImage, through the real AWS SDK, writes to the bucket behind
// files.mitchelletzel.com and marks the object public-read, so the address
// the upload returns can show the photo. A local TLS server stands in for S3.
func TestPutImageStoresPublicPhotoInFilesBucket(t *testing.T) {
	silenceLogrus(t)
	var (
		mu                 sync.Mutex
		method, path, host string
		acl, contentType   string
		got                []byte
	)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		method, path, host = r.Method, r.URL.Path, r.Host
		acl, contentType, got = r.Header.Get("X-Amz-Acl"), r.Header.Get("Content-Type"), b
		mu.Unlock()
		w.Header().Set("ETag", `"x"`)
	}))
	defer srv.Close()
	ca := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(ca, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: srv.Certificate().Raw}), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("AWS_CA_BUNDLE", ca)
	t.Setenv("AWS_ENDPOINT_URL_S3", srv.URL)
	t.Setenv("AWS_ACCESS_KEY_ID", "fake-key-id")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "fake-secret")
	t.Setenv("AWS_EC2_METADATA_DISABLED", "true")

	photo := bytes.Repeat([]byte{0xff, 0xd8, 0xff, 0xe0}, 4096)
	key := "media/agent@example.com/0123456789abcdef0123456789abcdef.jpg"
	if err := putImage(context.Background(), key, "image/jpeg", io.MultiReader(bytes.NewReader(photo))); err != nil {
		t.Fatalf("putImage: %v", err)
	}
	mu.Lock()
	defer mu.Unlock()
	if method != http.MethodPut {
		t.Errorf("method %s, want PUT", method)
	}
	// path style (/bucket/key) or virtual host (bucket.host/key)
	inPath := strings.HasPrefix(path, "/"+imageBucket+"/") && strings.HasSuffix(path, "/"+key)
	inHost := strings.HasPrefix(host, imageBucket+".") && path == "/"+key
	if imageBucket != "blog-in-golang" || !(inPath || inHost) {
		t.Errorf("stored at host %q path %q, want bucket blog-in-golang key %s", host, path, key)
	}
	if acl != "public-read" {
		t.Errorf("x-amz-acl %q, want public-read", acl)
	}
	if contentType != "image/jpeg" {
		t.Errorf("Content-Type %q, want image/jpeg", contentType)
	}
	if !bytes.Contains(got, photo[:64]) || len(got) < len(photo) {
		t.Errorf("stored %d bytes, want the whole %d-byte photo", len(got), len(photo))
	}
	if imageURLBase+key != "https://files.mitchelletzel.com/"+key {
		t.Errorf("address %q is not on files.mitchelletzel.com", imageURLBase+key)
	}
}
