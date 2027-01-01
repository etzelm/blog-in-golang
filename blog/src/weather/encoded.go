package weather

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"strconv"
	"strings"

	"github.com/etzelm/blog-in-golang/src/pagecache"
	"github.com/gin-gonic/gin"
)

// encoded is a response body made once per build: the plain bytes, a gzip copy
// and their ETag (one for both, as before: the copies are equivalent). Handlers send the copy the client accepts, so no
// request compresses anything, and a client that does not ask for gzip always
// gets the plain bytes (card f45d9838). The global gzip middleware skips these
// routes (app.go).
type encoded struct {
	plain, gz []byte
	etag      string
}

// encode makes the gzip copy of body. tag is its quoted ETag.
func encode(body []byte, tag string) encoded {
	var buf bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&buf, gzip.BestCompression)
	_, _ = zw.Write(body)
	_ = zw.Close()
	return encoded{plain: body, gz: buf.Bytes(), etag: tag}
}

// strongTag is the ETag of exactly these bytes.
func strongTag(prefix string, body []byte) string {
	sum := sha256.Sum256(body)
	return `"` + prefix + hex.EncodeToString(sum[:8]) + `"`
}

// opaque is a tag without its weak mark: If-None-Match compares weakly.
func opaque(tag string) string { return strings.TrimPrefix(tag, "W/") }

// write answers 304 when If-None-Match names the tag, else 200 with the
// copy the client accepts. The caller has set Cache-Control.
func (e encoded) write(c *gin.Context, contentType string) {
	h := c.Writer.Header()
	// an outer gzip layer (a router without the app's exclusions) compresses
	// already: it gets the plain bytes, since it would strip the headers of
	// bytes compressed here
	outer := h.Get("Content-Encoding") == "gzip"
	h.Set("Vary", "Accept-Encoding")
	body := e.plain
	if !outer && pagecache.AcceptsGzip(c.Request) {
		body = e.gz
		h.Set("Content-Encoding", "gzip")
	}
	h.Set("ETag", e.etag)
	if match := c.GetHeader("If-None-Match"); match != "" && strings.Contains(match, opaque(e.etag)) {
		if !outer {
			h.Del("Content-Encoding")
		}
		c.Status(http.StatusNotModified)
		return
	}
	if !outer {
		h.Set("Content-Length", strconv.Itoa(len(body)))
	}
	c.Data(http.StatusOK, contentType, body)
}
