package catalog

import (
	"strings"
	"unicode"
)

// spoolWeights is the weight in grams of an empty 1 kg spool, by brand.
// It prefills the "Empty spool" field, and people can always type another value.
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
