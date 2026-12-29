package catalog

import (
	"math"
	"regexp"
	"strconv"
	"strings"
)

// LCH is a colour in OKLCH, where equal distances look equally different.
// H is in degrees and is meaningless when C is close to zero.
type LCH struct {
	L float64 `json:"l"`
	C float64 `json:"c"`
	H float64 `json:"h"`
}

var hexRe = regexp.MustCompile(`^#?[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$`)

// NormalizeHex returns "#RRGGBB" in upper case, or "" if s is not a hex colour.
func NormalizeHex(s string) string {
	s = strings.TrimSpace(s)
	if !hexRe.MatchString(s) {
		return ""
	}
	return "#" + strings.ToUpper(strings.TrimPrefix(s, "#")[:6])
}

func ToLCH(hex string) LCH {
	hex = strings.TrimPrefix(NormalizeHex(hex), "#")
	if hex == "" {
		return LCH{L: 0.6}
	}
	n, _ := strconv.ParseUint(hex, 16, 32)
	lin := func(v uint64) float64 {
		c := float64(v&255) / 255
		if c <= 0.04045 {
			return c / 12.92
		}
		return math.Pow((c+0.055)/1.055, 2.4)
	}
	r, g, b := lin(n>>16), lin(n>>8), lin(n)
	l := math.Cbrt(0.4122214708*r + 0.5363325363*g + 0.0514459929*b)
	m := math.Cbrt(0.2119034982*r + 0.6806995451*g + 0.1073969566*b)
	s := math.Cbrt(0.0883024619*r + 0.2817188376*g + 0.6299787005*b)
	L := 0.2104542553*l + 0.7936177850*m - 0.0040720468*s
	A := 1.9779984951*l - 2.4285922050*m + 0.4505937099*s
	B := 0.0259040371*l + 0.7827717662*m - 0.8086757660*s
	h := math.Atan2(B, A) * 180 / math.Pi
	if h < 0 {
		h += 360
	}
	round := func(v float64) float64 { return math.Round(v*10000) / 10000 }
	return LCH{round(L), round(math.Hypot(A, B)), round(h)}
}

// Families lists every colour family, in display order.
var Families = []string{"red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "brown", "beige", "white", "grey", "black"}

// Family names the colour the way a person would when looking for a spool.
func Family(c LCH) string {
	switch {
	case c.L < 0.26 || (c.C < 0.035 && c.L < 0.36):
		return "black"
	case c.L > 0.93 && c.C < 0.04:
		return "white"
	case c.C < 0.03:
		return "grey"
	case c.H >= 45 && c.H < 112 && c.L >= 0.68 && c.C < 0.085:
		return "beige"
	case c.H >= 35 && c.H < 105 && c.L < 0.6 && c.C < 0.14:
		return "brown"
	case c.H < 18:
		if c.L > 0.58 {
			return "pink"
		}
		return "red"
	case c.H < 38:
		if c.L > 0.76 {
			return "pink"
		}
		return "red"
	case c.H < 76:
		return "orange"
	case c.H < 115:
		return "yellow"
	case c.H < 168:
		return "green"
	case c.H < 226:
		return "teal"
	case c.H < 286:
		return "blue"
	case c.H < 336:
		if c.H >= 320 && c.L > 0.62 {
			return "pink"
		}
		return "purple"
	default:
		if c.L < 0.45 {
			return "purple"
		}
		return "pink"
	}
}

// FamiliesOf returns the distinct families of a possibly multi-colour filament.
func FamiliesOf(hexes []string) []string {
	out := []string{}
	seen := map[string]bool{}
	for _, h := range hexes {
		if f := Family(ToLCH(h)); !seen[f] {
			seen[f] = true
			out = append(out, f)
		}
	}
	return out
}

// SortKey orders colours as a person would lay them out: a hue sweep first,
// then neutrals from white to black.
func SortKey(c LCH) float64 {
	switch Family(c) {
	case "white", "grey", "black":
		return 1000 + (1-c.L)*100
	}
	// Start the sweep at red rather than in the middle of the pinks.
	h := math.Mod(c.H-15+360, 360)
	return math.Floor(h/12)*12 + (1 - c.L)
}
