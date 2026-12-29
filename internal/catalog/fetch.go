package catalog

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
)

const (
	ofdURL      = "https://api.openfilamentdatabase.org/json/all.json.gz"
	spoolmanURL = "https://donkie.github.io/SpoolmanDB/filaments.json"
	maxDownload = 256 << 20 // decompressed
)

type ofdData struct {
	Version     string    `json:"version"`
	GeneratedAt string    `json:"generated_at"`
	Brands      []ofdRef  `json:"brands"`
	Filaments   []ofdFil  `json:"filaments"`
	Variants    []ofdVar  `json:"variants"`
	Sizes       []ofdSize `json:"sizes"`
}

type ofdRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type ofdFil struct {
	ID           string          `json:"id"`
	BrandID      string          `json:"brand_id"`
	Name         string          `json:"name"`
	Material     string          `json:"material"`
	Density      float64         `json:"density"`
	NozzleMin    float64         `json:"min_print_temperature"`
	NozzleMax    float64         `json:"max_print_temperature"`
	BedMin       float64         `json:"min_bed_temperature"`
	BedMax       float64         `json:"max_bed_temperature"`
	ChamberMin   float64         `json:"min_chamber_temperature"`
	ChamberMax   float64         `json:"max_chamber_temperature"`
	Chamber      float64         `json:"chamber_temperature"`
	DryTemp      float64         `json:"dry_temperature"`
	DryHours     float64         `json:"dry_time"`
	FanMin       float64         `json:"min_fan_speed"`
	FanMax       float64         `json:"max_fan_speed"`
	SpeedMax     float64         `json:"max_print_speed"`
	FlowMax      float64         `json:"max_volumetric_speed"`
	Discontinued bool            `json:"discontinued"`
	Traits       map[string]bool `json:"traits"`
}

type ofdVar struct {
	UUID         string          `json:"uuid"`
	ID           string          `json:"id"`
	FilamentID   string          `json:"filament_id"`
	Name         string          `json:"name"`
	Color        json.RawMessage `json:"color_hex"`
	Discontinued bool            `json:"discontinued"`
	Traits       map[string]bool `json:"traits"`
	TD           float64         `json:"transmission_distance"`
}

type ofdSize struct {
	VariantID string  `json:"variant_id"`
	Weight    float64 `json:"filament_weight"`
	Diameter  float64 `json:"diameter"`
	SpoolG    float64 `json:"empty_spool_weight"`
	Refill    bool    `json:"spool_refill"`
}

type smFil struct {
	Manufacturer string    `json:"manufacturer"`
	Name         string    `json:"name"`
	Material     string    `json:"material"`
	Density      float64   `json:"density"`
	Weight       float64   `json:"weight"`
	SpoolWeight  float64   `json:"spool_weight"`
	Diameter     float64   `json:"diameter"`
	Color        string    `json:"color_hex"`
	Colors       []string  `json:"color_hexes"`
	Extruder     float64   `json:"extruder_temp"`
	ExtruderR    []float64 `json:"extruder_temp_range"`
	Bed          float64   `json:"bed_temp"`
	BedR         []float64 `json:"bed_temp_range"`
	Finish       string    `json:"finish"`
	Pattern      string    `json:"pattern"`
	Translucent  bool      `json:"translucent"`
	Glow         bool      `json:"glow"`
	TD           float64   `json:"transmission_distance"`
}

func getJSON(ctx context.Context, url string, gz bool, v any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "nematheque-catalog")
	res, err := (&http.Client{Timeout: 3 * time.Minute}).Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("%s answered %s", url, res.Status)
	}
	var body io.Reader = res.Body
	if gz {
		zr, err := gzip.NewReader(res.Body)
		if err != nil {
			return err
		}
		body = zr
	}
	return json.NewDecoder(io.LimitReader(body, maxDownload)).Decode(v)
}

// Fetch downloads both sources and merges them.
func Fetch(ctx context.Context) (*Data, error) {
	var o ofdData
	if err := getJSON(ctx, ofdURL, true, &o); err != nil {
		return nil, fmt.Errorf("open filament database: %w", err)
	}
	var sm []smFil
	if err := getJSON(ctx, spoolmanURL, false, &sm); err != nil {
		return nil, fmt.Errorf("spoolmandb: %w", err)
	}
	out := &Data{Version: o.GeneratedAt}
	brands := map[string]string{}
	known := map[string]bool{}
	for _, b := range o.Brands {
		brands[b.ID] = brandName(b.Name)
		known[slug(brandName(b.Name))] = true
	}
	fils := map[string]*ofdFil{}
	for i := range o.Filaments {
		fils[o.Filaments[i].ID] = &o.Filaments[i]
	}
	sizes := map[string][]ofdSize{}
	for _, s := range o.Sizes {
		sizes[s.VariantID] = append(sizes[s.VariantID], s)
	}
	for _, v := range o.Variants {
		f := fils[v.FilamentID]
		if f == nil {
			continue
		}
		colors := parseColors(v.Color)
		brand := brands[f.BrandID]
		if len(colors) == 0 || brand == "" {
			continue
		}
		size := bestSize(sizes[v.ID])
		typ := typeName(f.Name, f.Material, brand)
		cMin, cMax := f.ChamberMin, f.ChamberMax
		if cMin == 0 && cMax == 0 {
			cMin, cMax = f.Chamber, f.Chamber
		}
		out.Filaments = append(out.Filaments, Filament{
			UID: "ofd:" + v.UUID, Brand: brand, Material: f.Material, Type: typ, Name: strings.TrimSpace(v.Name),
			Colors: colors, Finishes: finishes(typ+" "+v.Name, v.Traits, f.Traits, len(colors)),
			Density: f.Density, Diameter: size.Diameter, WeightG: round(size.Weight), SpoolG: round(size.SpoolG),
			NozzleMin: round(f.NozzleMin), NozzleMax: round(f.NozzleMax), BedMin: round(f.BedMin), BedMax: round(f.BedMax),
			ChamberMin: round(cMin), ChamberMax: round(cMax), DryTemp: round(f.DryTemp), DryHours: round(f.DryHours),
			FanMin: round(f.FanMin), FanMax: round(f.FanMax), SpeedMax: round(f.SpeedMax), FlowMax: f.FlowMax,
			TD: v.TD, Discontinued: v.Discontinued || f.Discontinued,
		})
	}

	seen := map[string]bool{}
	for _, s := range sm {
		brand := brandName(s.Manufacturer)
		if known[slug(brand)] {
			continue
		}
		material := baseMaterial(s.Material)
		typ := typeName(s.Material, material, brand)
		uid := "smdb:" + slug(brand+" "+s.Material+" "+s.Name)
		colors := s.Colors
		if len(colors) == 0 {
			colors = []string{s.Color}
		}
		colors = cleanColors(colors)
		if seen[uid] || len(colors) == 0 {
			continue
		}
		seen[uid] = true
		nMin, nMax := span(s.ExtruderR, s.Extruder)
		bMin, bMax := span(s.BedR, s.Bed)
		traits := map[string]bool{"translucent": s.Translucent, "glow": s.Glow, "matte": s.Finish == "matte", "glitter": s.Pattern == "sparkle", "imitates_marble": s.Pattern == "marble"}
		out.Filaments = append(out.Filaments, Filament{
			UID: uid, Brand: brand, Material: material, Type: typ, Name: strings.TrimSpace(s.Name), Colors: colors,
			Finishes: finishes(typ+" "+s.Name, traits, nil, len(colors)), Density: s.Density, Diameter: s.Diameter,
			WeightG: round(s.Weight), SpoolG: round(s.SpoolWeight), NozzleMin: nMin, NozzleMax: nMax, BedMin: bMin, BedMax: bMax, TD: s.TD,
		})
	}
	if len(out.Filaments) < 1000 {
		return nil, fmt.Errorf("sources returned only %d filaments, refusing to use them", len(out.Filaments))
	}
	sort.Slice(out.Filaments, func(i, j int) bool { return out.Filaments[i].UID < out.Filaments[j].UID })
	return out, nil
}

func round(f float64) int { return int(math.Round(f)) }

func span(r []float64, one float64) (int, int) {
	if len(r) == 2 {
		return round(r[0]), round(r[1])
	}
	return round(one), round(one)
}

func parseColors(raw json.RawMessage) []string {
	var one string
	if json.Unmarshal(raw, &one) == nil {
		return cleanColors([]string{one})
	}
	var many []string
	_ = json.Unmarshal(raw, &many)
	return cleanColors(many)
}

func cleanColors(in []string) []string {
	out := []string{}
	for _, c := range in {
		if h := NormalizeHex(c); h != "" && len(out) < 8 {
			out = append(out, h)
		}
	}
	return out
}

// bestSize prefers what most people buy: 1.75 mm, 1 kg, on a spool.
func bestSize(sizes []ofdSize) ofdSize {
	best, score := ofdSize{Weight: 1000, Diameter: 1.75}, -1
	for _, s := range sizes {
		n := 0
		if math.Abs(s.Diameter-1.75) < 0.01 {
			n += 8
		}
		if s.Weight == 1000 {
			n += 4
		}
		if !s.Refill {
			n += 2
		}
		if s.SpoolG > 0 {
			n++
		}
		if n > score {
			best, score = s, n
		}
	}
	return best
}

var brandFixes = map[string]string{
	"esun 3d": "eSUN", "esun": "eSUN", "rosa3d filaments": "Rosa3D", "rosa 3d filaments": "Rosa3D", "sunlu": "SUNLU",
	"slic3d by jaycar": "Slic3D", "printed solid": "PrintedSolid",
}

func brandName(s string) string {
	s = strings.TrimSpace(s)
	if v, ok := brandFixes[strings.ToLower(s)]; ok {
		return v
	}
	return s
}

func baseMaterial(s string) string {
	s = strings.ToUpper(strings.TrimSpace(s))
	if i := strings.IndexAny(s, "+- "); i > 0 {
		s = s[:i]
	}
	for _, prefix := range []string{"HT", "EASY"} {
		if rest := strings.TrimPrefix(s, prefix); rest != s && len(rest) >= 3 {
			return rest
		}
	}
	return s
}

var (
	filamentWord = regexp.MustCompile(`(?i)\bfilaments?\b`)
	fiberSuffix  = regexp.MustCompile(`(?i)\s+[(]?(CF|GF)(\d*)[)]?$`)
	fiberWords   = regexp.MustCompile(`(?i)\s+(carbon|glass)[ -]?fib(?:er|re)$`)
	petG         = regexp.MustCompile(`(?i)\bpet[- ]g\b`)
	joined       = regexp.MustCompile(`(?i)^(PLA|PETG|ABS|ASA|TPU|TPE)-?(\d+A\b|[a-z]{3,}|HS\b|HF\b|LW\b|ST\b)`)
	spaces       = regexp.MustCompile(`\s+`)
)

// typeName turns "Silk PLA", "PLA CF" or "Acme PLA filament" into
// "PLA Silk", "PLA-CF" and "PLA", so that types line up across brands.
func typeName(name, material, brand string) string {
	n := strings.NewReplacer("™", "", "®", "", "_", " ").Replace(name)
	if len(brand) > 2 {
		n = regexp.MustCompile(`(?i)(^|\s)`+regexp.QuoteMeta(brand)+`(\s|$)`).ReplaceAllString(n, " ")
	}
	n = petG.ReplaceAllString(n, "PETG")
	n = filamentWord.ReplaceAllString(n, " ")
	n = strings.TrimSpace(spaces.ReplaceAllString(n, " "))
	words := strings.Fields(n)
	at := -1
	for i, w := range words {
		if strings.HasPrefix(strings.ToUpper(w), strings.ToUpper(material)) {
			at = i
			break
		}
	}
	switch {
	case at > 0:
		w := words[at]
		rest := append(append([]string{}, words[:at]...), words[at+1:]...)
		n = w + " " + strings.Join(rest, " ")
	case at < 0 && !strings.Contains(strings.ToUpper(n), strings.ToUpper(material)):
		n = strings.TrimSpace(material + " " + n)
	}
	// "PETG Galaxy PETG" repeats itself.
	if words = strings.Fields(n); len(words) > 1 {
		kept := words[:1]
		for _, w := range words[1:] {
			if !strings.EqualFold(w, material) {
				kept = append(kept, w)
			}
		}
		n = strings.Join(kept, " ")
	}
	n = joined.ReplaceAllString(n, "$1 $2")
	n = fiberWords.ReplaceAllStringFunc(n, func(m string) string {
		if strings.Contains(strings.ToLower(m), "glass") {
			return "-GF"
		}
		return "-CF"
	})
	if strings.EqualFold(n, material) {
		return material
	}
	return fiberSuffix.ReplaceAllString(n, "-$1$2")
}

var finishRules = []struct {
	label  string
	traits []string
	re     *regexp.Regexp
}{
	{"silk", []string{"silk"}, regexp.MustCompile(`(?i)silk`)},
	{"matte", []string{"matte"}, regexp.MustCompile(`(?i)\bmatt?e?\b`)},
	{"high speed", []string{"high_flow"}, regexp.MustCompile(`(?i)high[ -]?speed|high[ -]?flow|\bHS\b|\bHF\b|rapid|hyper`)},
	{"translucent", []string{"translucent", "transparent"}, regexp.MustCompile(`(?i)translucent|transparent|crystal`)},
	{"gradient", []string{"gradual_color_change"}, regexp.MustCompile(`(?i)gradient|rainbow`)},
	{"multicolor", []string{"coextruded"}, regexp.MustCompile(`(?i)dual|tri[- ]?colou?r|multi[- ]?colou?r`)},
	{"sparkle", []string{"glitter"}, regexp.MustCompile(`(?i)sparkle|glitter|galaxy|twinkl|starlight`)},
	{"glow", []string{"glow"}, regexp.MustCompile(`(?i)glow|luminous`)},
	{"marble", []string{"imitates_marble", "imitates_stone"}, regexp.MustCompile(`(?i)marble|stone|granite`)},
	{"wood", []string{"contains_wood", "imitates_wood"}, regexp.MustCompile(`(?i)\bwood`)},
	{"metal", []string{"imitates_metal", "contains_metal", "contains_copper", "contains_bronze", "contains_steel", "contains_iron", "contains_aluminium"}, regexp.MustCompile(`(?i)metal`)},
	{"neon", []string{"neon"}, regexp.MustCompile(`(?i)neon|fluo`)},
	{"color change", []string{"temperature_color_change", "illuminescent_color_change"}, nil},
	{"carbon fiber", []string{"contains_carbon_fiber"}, regexp.MustCompile(`(?i)[- ]CF\d*\b|carbon`)},
	{"glass fiber", []string{"contains_glass_fiber"}, regexp.MustCompile(`(?i)[- ]GF\d*\b|glass fib`)},
	{"foaming", []string{"foaming"}, regexp.MustCompile(`(?i)\bLW\b|aero\b|light ?weight`)},
	{"recycled", []string{"recycled"}, regexp.MustCompile(`(?i)recycled`)},
}

// Finishes lists every finish label, in display order.
func Finishes() []string {
	out := []string{}
	for _, r := range finishRules {
		out = append(out, r.label)
	}
	return out
}

func finishes(text string, a, b map[string]bool, colors int) []string {
	out := []string{}
	for _, r := range finishRules {
		ok := r.re != nil && r.re.MatchString(text)
		for _, t := range r.traits {
			ok = ok || a[t] || b[t]
		}
		if r.label == "multicolor" && colors > 1 && !contains(out, "gradient") {
			ok = true
		}
		if ok {
			out = append(out, r.label)
		}
	}
	return out
}

func contains(s []string, v string) bool {
	for _, x := range s {
		if x == v {
			return true
		}
	}
	return false
}

func slug(s string) string {
	var b strings.Builder
	dash := false
	for _, r := range strings.ToLower(s) {
		switch {
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			b.WriteRune(r)
			dash = false
		case r == '+':
			b.WriteString("plus")
			dash = false
		case !dash && b.Len() > 0:
			b.WriteByte('-')
			dash = true
		}
	}
	return strings.Trim(b.String(), "-")
}
