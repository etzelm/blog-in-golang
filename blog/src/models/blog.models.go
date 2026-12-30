package models

import (
	"context"
	"html/template"
	"os"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	log "github.com/sirupsen/logrus"
)

// ContactForm : structure used to grab user data from /contact POST requests.
// The dynamodbav names are the ones messages are stored under, the table's key
// among them. The SDK does not read the json names, and without a name of its
// own a field is stored under its Go name, which DynamoDB takes for another one.
type ContactForm struct {
	Name       string `json:"name" form:"name" binding:"required" dynamodbav:"name"`
	Email      string `json:"email" form:"email" binding:"required" dynamodbav:"email"`
	Website    string `json:"website" form:"website" dynamodbav:"website"`
	Message    string `json:"message" form:"message" binding:"required" dynamodbav:"message"`
	RobotCheck int    `json:"robot" form:"robot" dynamodbav:"robot"`
	RobotNum   int    `json:"number" form:"number" dynamodbav:"number"`
}

// Item : structure used to get data from DynamoDB requests
type Item struct {
	ArticlePicture string `dynamodbav:"article-picture"`
	Author         string `dynamodbav:"author"`
	Categories     string `dynamodbav:"categories"`
	CreatedDate    string `dynamodbav:"created-date"`
	Excerpt        string `dynamodbav:"excerpt"`
	HTMLHold       string `dynamodbav:"html-hold"`
	ModifiedDate   string `dynamodbav:"modified-date"`
	PanelPicture   string `dynamodbav:"panel-picture"`
	PostID         int    `dynamodbav:"post-id"`
	PostTitle      string `dynamodbav:"post-title"`
	ShortTitle     string `dynamodbav:"short-title"`
	PostType       string `dynamodbav:"post-type"`
}

// Article : structure used to make DynamoDB data functional
type Article struct {
	ArticlePicture template.HTML `json:"article-picture"`
	Author         template.HTML `json:"author"`
	Categories     []Category    `json:"categories"`
	CreatedDate    string        `json:"created-date"`
	Excerpt        template.HTML `json:"excerpt"`
	HTMLHold       template.HTML `json:"html-hold"`
	ModifiedDate   string        `json:"modified-date"`
	PanelPicture   template.HTML `json:"panel-picture"`
	PostID         int           `json:"post-id"`
	PostTitle      string        `json:"post-title"`
	ShortTitle     string        `json:"short-title"`
	PostType       string        `json:"post-type"`
}

// Category : structure used to access data in HTML Templates
type Category struct {
	Category string `json:"category"`
}

// createDynamoDBClient creates a DynamoDB client with proper configuration
func createDynamoDBClient(ctx context.Context) (*dynamodb.Client, error) {
	aid := os.Getenv("AWS_ACCESS_KEY_ID")
	key := os.Getenv("AWS_SECRET_ACCESS_KEY")

	var cfg aws.Config
	var err error

	if aid != "" && key != "" {
		cfg, err = config.LoadDefaultConfig(ctx,
			config.WithRegion("us-west-1"),
			config.WithCredentialsProvider(credentials.NewStaticCredentialsProvider(aid, key, "")),
		)
	} else {
		cfg, err = config.LoadDefaultConfig(ctx,
			config.WithRegion("us-west-1"),
		)
	}

	if err != nil {
		return nil, err
	}

	return dynamodb.NewFromConfig(cfg), nil
}

// GetArticlePanels returns every article panel, newest first, or an empty
// list when the article source is unavailable (the error is logged). Pages use
// ArticlePanels, which reports the error.
func GetArticlePanels() []Article {
	panels, err := ArticlePanels(context.Background())
	if err != nil {
		log.WithError(err).Error("article panels unavailable")
		return []Article{}
	}
	return panels
}

// GetCategoryPageArticlePanels returns the panels in one category, oldest
// first, or an empty list when the article source is unavailable.
func GetCategoryPageArticlePanels(category string) []Article {
	panels, err := CategoryArticlePanels(context.Background(), category)
	if err != nil {
		log.WithError(err).Error("category panels unavailable")
		return []Article{}
	}
	return panels
}

// GetArticleByID returns one article; the error wraps ErrNotFound or
// ErrUnavailable.
func GetArticleByID(id int) (*Article, error) {
	return ArticleByID(context.Background(), id)
}
