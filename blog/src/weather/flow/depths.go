package flow

import "fmt"

// Depth is the mean depth of one lake of water.bin, for the ice model: deep
// water holds its summer heat longer and freezes later, or not at all.
// HeightM is the lake's height in water.bin, so two lakes of one name
// (there are two Lava Lakes) are told apart.
type Depth struct {
	Name    string
	HeightM int
	M       float64
}

// DepthsByLake is Depths as the browser reads them, by "name height".
func DepthsByLake() map[string]float64 {
	out := make(map[string]float64, len(Depths))
	for _, d := range Depths {
		out[fmt.Sprintf("%s %d", d.Name, d.HeightM)] = d.M
	}
	return out
}

// Depths: the Atlas of Oregon Lakes (Johnson and others, 1985, Oregon State
// University Press; online at Portland State University) gives mean depths
// for the first group, read 2027-01-01. The second group has only a
// maximum depth in the atlas's bathymetry layer; their mean is taken as 0.4
// of it, near the median ratio (0.37) of the lakes in the first group.
// Every other lake uses the browser's default (flow.js DEPTH_M).
var Depths = []Depth{
	// mean depth from the atlas, feet converted to metres
	{"Waldo Lake", 1651, 39.0},
	{"Paulina Lake", 1932, 49.7},
	{"East Lake", 1945, 20.4},
	{"Suttle Lake", 1049, 13.4},
	{"Elk Lake", 1488, 3.7},
	{"Lava Lake", 1446, 6.1},
	{"Todd Lake", 1876, 6.4},
	{"Sparks Lake", 1654, 0.3},
	{"Cougar Reservoir", 496, 52.1},
	{"Little Lava Lake", 1446, 2.4},
	{"Wickiup Reservoir", 1320, 6.1},
	{"Crane Prairie Reservoir", 1355, 4.7},
	{"Hosmer Lake", 1512, 0.9},
	{"Doris Lake", 1618, 7.3},
	{"Three Creek Lake", 1990, 6.1},
	// 0.4 of the atlas's maximum depth
	{"Cultus Lake", 1423, 25.7},
	{"Little Cultus Lake", 1452, 7.3},
	{"Big Lake", 1417, 9.4},
	{"Blue River Lake", 388, 30.2},
	{"Charlton Lake", 1736, 11.6},
	{"Clear Lake", 921, 21.3},
	{"Deer Lake", 1492, 3.2},
	{"Lower Erma Bell Lake", 1368, 11.2},
	{"Linton Lake", 1069, 11.6},
	{"Mink Lake", 1536, 10.4},
	{"Lost Lake", 1215, 1.1},
	{"North Twin Lake", 1323, 8.0},
	{"South Twin Lake", 1321, 7.1},
	{"Smith Reservoir", 794, 25.6},
	{"Torrey Lake", 1613, 1.6},
	{"Trail Bridge Reservoir", 635, 7.9},
	{"Upper Tumalo Reservoir", 1068, 1.5},
	{"Winopee Lake", 1511, 5.1},
	{"Scott Lake", 1468, 2.3},
}
