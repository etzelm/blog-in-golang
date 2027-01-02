package handlers

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/attributevalue"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	s3types "github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/etzelm/blog-in-golang/src/models"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

// createS3Client creates an S3 client with proper configuration
func createS3Client(ctx context.Context) (*s3.Client, error) {
	cfg, err := createAWSConfig(ctx)
	if err != nil {
		return nil, err
	}
	return s3.NewFromConfig(cfg), nil
}

// ListingsGETAPI : Gets All Realtor Listings, without their owners' emails
func ListingsGETAPI(c *gin.Context) {
	readHeaders(c)
	listings := listingViews(models.GetRealtorListings(), viewerEmail(c))

	// Call the JSON method of the Context to return the results
	c.JSON(200, listings)

}

// ListingGETAPI : Gets A Realtor Listing, without its owner's email
func ListingGETAPI(c *gin.Context) {
	readHeaders(c)

	if listing := c.Param("listing"); listing != "" {

		card := listingViews(models.GetRealtorListing(listing), viewerEmail(c))

		// Call the JSON method of the Context to return the results
		c.JSON(200, card)

	} else {

		empty := []byte(``)

		// Call the JSON method of the Context to 404
		c.JSON(404, empty)

	}

}

const (
	maxListingField = 5000
	maxListingPhoto = 30
	maxMLSLength    = 64
	// maxImageBytes is the largest image accepted.
	maxImageBytes = 10 << 20
	// multipartOverhead leaves room for the form framing around the file.
	multipartOverhead = 1 << 20
	// imageBucket holds uploaded photos. files.mitchelletzel.com is the
	// CloudFront address in front of it; the stored listing photos are all
	// read from there. (The old address, bucket realtor-site-images, no
	// longer exists.)
	imageBucket  = "blog-in-golang"
	imageURLBase = "https://files.mitchelletzel.com/"
)

var mlsPattern = regexp.MustCompile(`^[A-Za-z0-9-]+$`)

// putImage stores one image in S3; a seam for tests.
var putImage = func(ctx context.Context, key, contentType string, body io.Reader) error {
	svc, err := createS3Client(ctx)
	if err != nil {
		return err
	}
	_, err = svc.PutObject(ctx, &s3.PutObjectInput{
		Bucket:      aws.String(imageBucket),
		Key:         aws.String(key),
		Body:        body,
		ContentType: aws.String(contentType),
		// Objects in this bucket are private unless they say otherwise
		// (the résumé PDF needed the same, commit 134167b1).
		ACL: s3types.ObjectCannedACLPublicRead,
	})
	return err
}

func listingFieldsValid(l *models.Listing) bool {
	fields := []string{l.MLS, l.Street1, l.Street2, l.City, l.State, l.ZipCode, l.Neighborhood,
		l.SalesPrice, l.DateListed, l.LastModified, l.Bedrooms, l.ListPhoto, l.Bathrooms,
		l.GarageSize, l.SquareFeet, l.LotSize, l.Description, l.User, l.Deleted}
	fields = append(fields, l.PhotoArray...)
	for _, f := range fields {
		if len(f) > maxListingField {
			return false
		}
	}
	return len(l.PhotoArray) <= maxListingPhoto
}

// ListingPOSTAPI : Saves a listing in DynamoDB for the signed-in Google user
func ListingPOSTAPI(c *gin.Context) {
	c.Header("Cache-Control", "no-cache")

	email, ok := requireGoogleUser(c)
	if !ok {
		return
	}
	if rateLimited(c, listingLimiter, email) {
		return
	}

	var listing models.Listing
	if err := c.ShouldBindJSON(&listing); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid listing"})
		return
	}
	if listing.MLS == "" || len(listing.MLS) > maxMLSLength || !mlsPattern.MatchString(listing.MLS) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid MLS"})
		return
	}
	if !listingFieldsValid(&listing) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "listing too large"})
		return
	}
	// Reads no longer send User: an empty one is the signed-in user.
	if listing.User != "" && !strings.EqualFold(listing.User, email) {
		c.JSON(http.StatusForbidden, gin.H{"error": "listing belongs to another user"})
		return
	}
	listing.User = email
	// A visitor's stand-in photo address is not a stored photo; saving it
	// would lose the real one.
	for _, p := range append([]string{listing.ListPhoto}, listing.PhotoArray...) {
		if strings.HasPrefix(p, photoByID) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "photo address not accepted"})
			return
		}
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), models.DataTimeout)
	defer cancel()
	dbSvc, err := createDynamoDBClient(ctx)
	if err != nil {
		log.Error("Unable to create DynamoDB client:", err)
		c.HTML(
			http.StatusInternalServerError,
			"error.html",
			gin.H{
				"title": "500 Internal Server Error",
				"error": err.Error(),
			},
		)
		return
	}

	av, err := attributevalue.MarshalMap(listing)
	if err != nil {
		log.Error("Error marshalling listing:", err)
		c.HTML(
			http.StatusInternalServerError,
			"error.html",
			gin.H{
				"title": "500 Internal Server Error",
				"error": err.Error(),
			},
		)
		return
	}

	// The write only lands on a new MLS or on one this user already owns.
	// DynamoDB checks that atomically, and any error refuses the write.
	input := &dynamodb.PutItemInput{
		Item:                     av,
		TableName:                aws.String("Listings"),
		ConditionExpression:      aws.String("attribute_not_exists(MLS) OR #u = :u"),
		ExpressionAttributeNames: map[string]string{"#u": "User"},
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":u": &types.AttributeValueMemberS{Value: email},
		},
	}

	_, err = dbSvc.PutItem(ctx, input)

	var notOwner *types.ConditionalCheckFailedException
	if errors.As(err, &notOwner) {
		log.Info("listing write refused: MLS owned by another user")
		c.JSON(http.StatusForbidden, gin.H{"error": "listing belongs to another user"})
		return
	}
	if err != nil {
		log.Error("Got error calling PutItem:")
		log.Error(err.Error())
		c.HTML(
			http.StatusInternalServerError,
			"error.html",
			gin.H{
				"title": "500 Internal Server Error",
				"error": err.Error(),
			},
		)
		return
	}

	success := []byte(`{"status":"success"}`)

	// Call the JSON method of the Context to return the results
	c.JSON(200, success)
}

// uploadTimeout bounds one image upload request to S3.
const uploadTimeout = 30 * time.Second

var imageExtensions = map[string]string{
	"image/jpeg": ".jpg",
	"image/png":  ".png",
	"image/gif":  ".gif",
	"image/webp": ".webp",
}

// UploadImagePOSTAPI : Upload an image to S3 for the signed-in Google user
func UploadImagePOSTAPI(c *gin.Context) {
	c.Header("Cache-Control", "no-cache")

	email, ok := requireGoogleUser(c)
	if !ok {
		return
	}
	if rateLimited(c, uploadLimiter, email) {
		return
	}

	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxImageBytes+multipartOverhead)
	form, err := c.MultipartForm()
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "image too large"})
			return
		}
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid upload"})
		return
	}
	defer form.RemoveAll()

	files := form.File["file"]
	if len(files) != 1 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "send exactly one file"})
		return
	}
	fh := files[0]
	if fh.Size > maxImageBytes {
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "image too large"})
		return
	}
	f, err := fh.Open()
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid upload"})
		return
	}
	head := make([]byte, 512)
	n, err := io.ReadFull(f, head)
	if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) && !errors.Is(err, io.EOF) {
		f.Close()
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid upload"})
		return
	}
	head = head[:n]
	contentType := http.DetectContentType(head)
	ext, allowed := imageExtensions[contentType]
	if !allowed {
		f.Close()
		c.JSON(http.StatusUnsupportedMediaType, gin.H{"error": "unsupported image type"})
		return
	}
	rnd := make([]byte, 16)
	if _, err := rand.Read(rnd); err != nil {
		f.Close()
		c.JSON(http.StatusInternalServerError, gin.H{"error": "upload failed"})
		return
	}
	key := "media/" + email + "/" + hex.EncodeToString(rnd) + ext

	ctx, cancel := context.WithTimeout(c.Request.Context(), uploadTimeout)
	defer cancel()
	// The first 512 bytes were already read; send them again, then the rest.
	err = putImage(ctx, key, contentType, io.MultiReader(bytes.NewReader(head), io.LimitReader(f, maxImageBytes)))
	f.Close()
	if err != nil {
		log.Error("Error uploading to S3:", err)
		c.JSON(http.StatusBadGateway, gin.H{"error": "upload failed"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"url": imageURLBase + key})
}
