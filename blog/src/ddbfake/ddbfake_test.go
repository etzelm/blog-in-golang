package ddbfake

import "testing"

func TestFilterContains(t *testing.T) {
	recs := []Record{Article(1, "One", "standard", "Disciplines, Cloud"), Article(2, "Two", "standard", "My Projects")}
	names := map[string]string{"#0": "categories"}
	vals := Record{":0": {"S": "Cloud"}}
	if got := filterContains(recs, "contains (#0, :0)", names, vals); len(got) != 1 || got[0]["post-id"]["N"] != "1" {
		t.Errorf("contains filter: %v", got)
	}
	if got := filterContains(recs, "contains (#0, :0)", names, Record{":0": {"S": "Nope"}}); len(got) != 0 {
		t.Errorf("no match: %v", got)
	}
	if got := filterContains(recs, "#0 >= :0", names, Record{":0": {"N": "0"}}); len(got) != 2 {
		t.Errorf("other filters are ignored: %v", got)
	}
}
