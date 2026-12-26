package models

import (
	"os"
	"path/filepath"
	"testing"
)

func TestListingFixture(t *testing.T) {
	dir := t.TempDir()
	write := func(name, body string) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("a.json", `{"MLS":"1","Last Modified":"100","City":"Bend","Photo Array":["x.jpg"]}`)
	write("b.json", `{"MLS":"2","Last Modified":"300","Zip Code":"97701"}`)
	write("broken.json", `{not json`)
	write("nomls.json", `{"City":"Nowhere"}`)
	write("index.js", `export {}`)
	t.Setenv(ListingsFixtureEnv, dir)

	all := GetRealtorListings()
	if len(all) != 2 || all[0].MLS != "2" || all[1].MLS != "1" {
		t.Fatalf("want MLS 2 then 1 (newest first), got %+v", all)
	}
	if all[1].City != "Bend" || len(all[1].PhotoArray) != 1 || all[0].ZipCode != "97701" {
		t.Errorf("json tags not applied: %+v", all)
	}
	one := GetRealtorListing("1")
	if len(one) != 1 || one[0].MLS != "1" {
		t.Errorf("GetRealtorListing(1) = %+v", one)
	}
	if none := GetRealtorListing("9"); len(none) != 0 {
		t.Errorf("unknown MLS should be empty, got %+v", none)
	}
}

func TestListingFixtureRealTestData(t *testing.T) {
	dir := "../../../realtor/test-data"
	if _, err := os.Stat(dir); err != nil {
		t.Skip("realtor/test-data not available (Docker build copies only blog/)")
	}
	t.Setenv(ListingsFixtureEnv, dir)
	if got := GetRealtorListings(); len(got) != 5 {
		t.Fatalf("want the 5 realtor test-data listings, got %d", len(got))
	}
}
