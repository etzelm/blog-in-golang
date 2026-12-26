package models

import (
	"encoding/json"
	"fmt"
	"html"
	"html/template"
	"os"
	"sort"
	"strings"
)

// ArticlesFixtureEnv names a JSON file of Items that replaces DynamoDB as the
// article source. It exists only for local previews without AWS credentials
// (see blog/dev/fixture). Production never sets it.
const ArticlesFixtureEnv = "ARTICLES_FIXTURE"

// fixtureItems returns the fixture Items and true when ARTICLES_FIXTURE is set.
func fixtureItems() ([]Item, bool, error) {
	path := os.Getenv(ArticlesFixtureEnv)
	if path == "" {
		return nil, false, nil
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, true, err
	}
	var items []Item
	if err := json.Unmarshal(raw, &items); err != nil {
		return nil, true, err
	}
	return items, true, nil
}

func splitCategories(s string) []Category {
	categories := []Category{}
	for _, category := range strings.Split(s, ",") {
		categories = append(categories, Category{category})
	}
	return categories
}

// panelFromItem maps the fields the panel scans project.
func panelFromItem(item Item) Article {
	return Article{
		Author:       template.HTML(item.Author),
		Categories:   splitCategories(item.Categories),
		Excerpt:      template.HTML(item.Excerpt),
		ModifiedDate: item.ModifiedDate,
		PanelPicture: template.HTML(item.PanelPicture),
		PostID:       item.PostID,
		PostTitle:    item.PostTitle,
		PostType:     item.PostType,
	}
}

func fixturePanels(items []Item, category string) []Article {
	articles := []Article{}
	for _, item := range items {
		if category == "" && item.PostID < 0 {
			continue
		}
		if category != "" && !strings.Contains(item.Categories, html.UnescapeString(category)) {
			continue
		}
		articles = append(articles, panelFromItem(item))
	}
	sort.Slice(articles, func(i, j int) bool {
		if category == "" {
			return articles[i].PostID > articles[j].PostID
		}
		return articles[i].PostID < articles[j].PostID
	})
	return articles
}

func fixtureArticle(items []Item, id int) (*Article, error) {
	for _, item := range items {
		if item.PostID != id {
			continue
		}
		return &Article{
			ArticlePicture: template.HTML(item.ArticlePicture),
			Author:         template.HTML(item.Author),
			Categories:     splitCategories(item.Categories),
			CreatedDate:    item.CreatedDate,
			Excerpt:        template.HTML(item.Excerpt),
			HTMLHold:       template.HTML(item.HTMLHold),
			ModifiedDate:   item.ModifiedDate,
			PostID:         item.PostID,
			PostTitle:      item.PostTitle,
			ShortTitle:     item.ShortTitle,
			PostType:       item.PostType,
		}, nil
	}
	return nil, fmt.Errorf("article with ID %d not found", id)
}
