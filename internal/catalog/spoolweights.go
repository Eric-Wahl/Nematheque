package catalog

import (
	"strings"
	"unicode"
)

// spoolWeights is the weight in grams of an empty 1 kg spool, by brand.
// It prefills the "Empty spool" field and wins over the catalog, where many
// values are missing or wrong. People can always type another value.
//
// To add a brand, add a line and publish a release: spools already in an
// inventory pick it up too. Case, spaces and punctuation do not matter.
var spoolWeights = map[string]int{
	"Bambu Lab": 255, // reusable plastic
	"Creality":  140,
	"Elegoo":    154,
	"eSUN":      225, // plastic
	"Overture":  237, // cardboard
	"Polymaker": 145, // cardboard
	"Rosa3D":    250, // estimate, not published by the brand
	"Slic3D":    115,
	"Sunlu":     133,
}

var spoolWeightsByKey = func() map[string]int {
	out := make(map[string]int, len(spoolWeights))
	for brand, g := range spoolWeights {
		out[brandKey(brand)] = g
	}
	return out
}()

func brandKey(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, s)
}

// EmptySpool returns the usual weight of a brand's empty spool, or 0 when it is
// unknown. The brand of a generic filament is read from the start of its name,
// such as "Slic3D PETG". Mini and bulk spools are left out: they weigh something else.
func EmptySpool(brand, label string, fullG float64) int {
	if fullG < 700 || fullG > 1200 {
		return 0
	}
	if brand != "Generic" {
		return spoolWeightsByKey[brandKey(brand)]
	}
	words := strings.Fields(label)
	for n := min(len(words), 3); n > 0; n-- {
		if g := spoolWeightsByKey[brandKey(strings.Join(words[:n], ""))]; g > 0 {
			return g
		}
	}
	return 0
}

// SameSize tells whether a spool holds about as much as the one a weight was given for.
func SameSize(fullG float64, weightG int) bool {
	return fullG >= 0.7*float64(weightG) && fullG <= 1.2*float64(weightG)
}

// SpoolGuess is what the sources say about one filament.
type SpoolGuess struct {
	Brand   string
	WeightG int
	SpoolG  int
}

// FillSpools works out the empty spool of each filament: the brand table above,
// then the filament's own value, then the most common one of its brand for that
// size. Values that are not measurements are dropped, since a wrong weight is
// worse than none.
func FillSpools(all []SpoolGuess) {
	type group struct {
		brand string
		size  int
	}
	groupOf := func(f SpoolGuess) group {
		size := f.WeightG
		if size >= 900 && size <= 1200 {
			size = 1000
		}
		return group{brandKey(f.Brand), size}
	}
	counts := map[group]map[int]int{}
	for i, f := range all {
		// 250 g is the default of slicer profiles. Below 90 g, it is the core of a refill.
		if f.SpoolG == 250 || f.SpoolG < 90 || f.SpoolG > max(500, f.WeightG/2) {
			all[i].SpoolG = 0
			continue
		}
		g := groupOf(f)
		if counts[g] == nil {
			counts[g] = map[int]int{}
		}
		counts[g][f.SpoolG]++
	}
	usual := map[group]int{}
	for g, seen := range counts {
		most := 0
		for v, n := range seen {
			if n > most || n == most && v < usual[g] {
				usual[g], most = v, n
			}
		}
	}
	for i, f := range all {
		if f.Brand == "Generic" {
			continue
		}
		if own := EmptySpool(f.Brand, "", float64(f.WeightG)); own > 0 {
			all[i].SpoolG = own
		} else if f.SpoolG == 0 {
			all[i].SpoolG = usual[groupOf(f)]
		}
	}
}
