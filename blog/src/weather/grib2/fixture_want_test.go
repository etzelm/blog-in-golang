package grib2

type fixtureCheck struct {
	flag     bool
	lat, lon float64
	want     float32
}

// Values read from the real MRMS files of 2026-12-27 01:04Z (see testdata/README.md).
var fixtureWant = []fixtureCheck{
	{false, 44.445, -122.395, 32},   // north-west cell, strongest echo of the box
	{false, 44.435, -122.365, 26.5}, // half dBZ steps (D=1)
	{false, 44.425, -122.335, 26},
	{false, 44.405, -122.275, 24.5},
	{false, 44.375, -122.185, 8.5},
	{false, 44.445, -120.955, -99},   // north-east cell: no echo
	{false, 43.705, -122.395, -99},   // south-west cell
	{false, 43.705, -120.955, -99},   // south-east cell
	{false, 44.0582, -121.3153, -99}, // Bend
	{true, 44.445, -122.395, 10},     // cool stratiform rain
	{true, 44.445, -122.175, 3},      // snow
	{true, 44.395, -122.385, 1},      // warm stratiform rain
	{true, 44.0582, -121.3153, 0},    // Bend: no precipitation
	{true, 43.705, -120.955, 0},
}
