package models

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
)

// ListingsFixtureEnv names a directory of listing JSON files (for example
// realtor/test-data) that replaces DynamoDB for GET /listings and
// /listing/:listing. Dev previews and the e2e suite only; production never
// sets it.
const ListingsFixtureEnv = "LISTINGS_FIXTURE_DIR"

// fixtureListings returns the fixture listings sorted like the DynamoDB scan
// (newest Last Modified first) and true when LISTINGS_FIXTURE_DIR is set.
func fixtureListings() ([]Listing, bool) {
	dir := os.Getenv(ListingsFixtureEnv)
	if dir == "" {
		return nil, false
	}
	files, _ := filepath.Glob(filepath.Join(dir, "*.json"))
	listings := []Listing{}
	for _, f := range files {
		raw, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		var l Listing
		if err := json.Unmarshal(raw, &l); err != nil || l.MLS == "" {
			continue
		}
		listings = append(listings, l)
	}
	sort.Slice(listings, func(i, j int) bool { return listings[i].LastModified > listings[j].LastModified })
	return listings, true
}
