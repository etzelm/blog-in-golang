package models

import (
	"os"
	"path/filepath"
	"testing"
)

const peaksFixture = `{"peaks":[
{"id":"1","name":"North Sister","kind":"summit","lat":44.17,"lon":-121.77,"elevM":3062.9,"elevFt":10049,"x":-12106,"y":10826},
{"id":"2","name":"Pilot Butte","kind":"summit","elevFt":4140,"x":26908,"y":-1034},
{"id":"3","name":"Bend","kind":"place","gnisLat":44.0581728,"gnisLon":-121.3153096,"elevM":1104.9,"elevFt":3625,"x":24342,"y":-1315},
{"id":"4","name":"Mount Bachelor","kind":"summit","elevFt":9066,"x":-5514,"y":-10084}]}`

func writeTerrain(t *testing.T, peaks, static string) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "peaks.json"), []byte(peaks), 0o644); err != nil {
		t.Fatal(err)
	}
	if static != "" {
		if err := os.WriteFile(filepath.Join(dir, "static-labels.json"), []byte(static), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestLoadTerrainOrdersSkylineSouthToNorth(t *testing.T) {
	dir := writeTerrain(t, peaksFixture, `{"desktop":{"4":{"x":10,"y":60,"ly":40}},"mobile":{}}`)
	tr, err := LoadTerrain(dir)
	if err != nil {
		t.Fatal(err)
	}
	if tr.Bend.Name != "Bend" || tr.Bend.ElevFt != 3625 {
		t.Fatalf("bend %+v", tr.Bend)
	}
	if len(tr.Peaks) != 2 || tr.Peaks[0].Name != "Mount Bachelor" || tr.Peaks[1].Name != "North Sister" {
		t.Fatalf("peaks %+v", tr.Peaks)
	}
	if got := tr.Peaks[0].Static["desktop"]; got.X != 10 || got.LY != 40 {
		t.Fatalf("static %+v", got)
	}
	if _, ok := tr.Peaks[1].Static["desktop"]; ok {
		t.Fatal("unexpected static position")
	}
}

func TestLoadTerrainWithoutStaticLabels(t *testing.T) {
	tr, err := LoadTerrain(writeTerrain(t, peaksFixture, ""))
	if err != nil || len(tr.Peaks) != 2 {
		t.Fatalf("%v %+v", err, tr)
	}
}

func TestLoadTerrainErrors(t *testing.T) {
	if _, err := LoadTerrain(t.TempDir()); err == nil {
		t.Fatal("missing peaks.json should fail")
	}
	if _, err := LoadTerrain(writeTerrain(t, "{", "")); err == nil {
		t.Fatal("bad peaks.json should fail")
	}
	if _, err := LoadTerrain(writeTerrain(t, peaksFixture, "{")); err == nil {
		t.Fatal("bad static-labels.json should fail")
	}
}

func TestLoadTerrainCommittedAssets(t *testing.T) {
	tr, err := LoadTerrain(filepath.Join("..", "..", TerrainDir))
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"Mount Bachelor", "Tumalo Mountain", "Broken Top", "South Sister", "Middle Sister", "North Sister"}
	if len(tr.Peaks) != len(want) {
		t.Fatalf("got %d peaks", len(tr.Peaks))
	}
	for i, n := range want {
		if tr.Peaks[i].Name != n {
			t.Fatalf("peak %d = %s, want %s", i, tr.Peaks[i].Name, n)
		}
	}
	if tr.Bend.Name != "Bend" {
		t.Fatalf("bend %+v", tr.Bend)
	}
}
