package handlers

import (
	"net/http"

	"github.com/etzelm/blog-in-golang/src/models"
	"github.com/etzelm/blog-in-golang/src/seo"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

// Sitemap lists the public pages for search engines, from the same article
// source as the pages (see seo.Sitemap). Without that source it answers 503
// and nothing keeps the answer, so a crawler asks again later.
func Sitemap(c *gin.Context) {
	panels, err := models.ArticlePanels(c.Request.Context())
	if err != nil {
		log.WithError(err).Error("Sitemap: articles unavailable")
		c.Header("Cache-Control", "no-store")
		c.Status(http.StatusServiceUnavailable)
		return
	}
	c.Header("Cache-Control", HTMLCacheControl)
	c.Data(http.StatusOK, "application/xml; charset=utf-8", seo.Sitemap(panels))
}
