package grib2

// Kind is the coarse meaning of a PrecipFlag cell.
type Kind int

const (
	// KindUnknown is a code the MRMS table does not define.
	KindUnknown Kind = iota
	KindNone
	KindRain
	KindSnow
	// KindConvective covers convection, hail and tropical convective rain.
	KindConvective
	KindNoCoverage
	KindMissing
)

// ProductPrecipFlag is MRMS PrecipFlag (209/6/0). Missing is -1, no coverage -3.
var ProductPrecipFlag = Product{Discipline: 209, Category: 6, Number: 0}

// ProductRALA is MRMS ReflectivityAtLowestAltitude (209/3/57), dBZ.
var ProductRALA = Product{Discipline: 209, Category: 3, Number: 57}

// ProductRQI is MRMS RadarQualityIndex (209/8/0).
var ProductRQI = Product{Discipline: 209, Category: 8, Number: 0}

// PrecipKind classifies a PrecipFlag value.
//
// Source: NSSL MRMS GRIB2 tables, "Flag Table"
// (https://www.nssl.noaa.gov/projects/mrms/operational/tables.php):
//
//	-3 no coverage, 0 no precipitation, 1 warm stratiform rain, 3 snow,
//	6 convection, 7 hail, 10 cool stratiform rain, 91 tropical stratiform
//	rain, 96 tropical convective rain. Values 2, 4, 5, 8, 9 are unused.
//
// -1 is the product's Missing value.
func PrecipKind(code float32) Kind {
	switch code {
	case -3:
		return KindNoCoverage
	case -1:
		return KindMissing
	case 0:
		return KindNone
	case 1, 10, 91:
		return KindRain
	case 3:
		return KindSnow
	case 6, 7, 96:
		return KindConvective
	}
	return KindUnknown
}
