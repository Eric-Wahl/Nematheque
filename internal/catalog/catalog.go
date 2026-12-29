// Package catalog builds and ships the filament catalog.
//
// Data comes from the Open Filament Database (MIT) and is completed with
// brands that only exist in SpoolmanDB (MIT).
package catalog

import (
	"bytes"
	"compress/gzip"
	_ "embed"
	"encoding/json"
)

type Filament struct {
	UID          string   `json:"uid"`
	Brand        string   `json:"brand"`
	Material     string   `json:"material"`
	Type         string   `json:"type"`
	Name         string   `json:"name"`
	Colors       []string `json:"colors"`
	Finishes     []string `json:"finishes,omitempty"`
	Density      float64  `json:"density,omitempty"`
	Diameter     float64  `json:"diameter,omitempty"`
	WeightG      int      `json:"weight_g,omitempty"`
	SpoolG       int      `json:"spool_g,omitempty"`
	NozzleMin    int      `json:"nozzle_min,omitempty"`
	NozzleMax    int      `json:"nozzle_max,omitempty"`
	BedMin       int      `json:"bed_min,omitempty"`
	BedMax       int      `json:"bed_max,omitempty"`
	ChamberMin   int      `json:"chamber_min,omitempty"`
	ChamberMax   int      `json:"chamber_max,omitempty"`
	DryTemp      int      `json:"dry_temp,omitempty"`
	DryHours     int      `json:"dry_hours,omitempty"`
	FanMin       int      `json:"fan_min,omitempty"`
	FanMax       int      `json:"fan_max,omitempty"`
	SpeedMax     int      `json:"speed_max,omitempty"`
	FlowMax      float64  `json:"flow_max,omitempty"`
	TD           float64  `json:"td,omitempty"`
	Discontinued bool     `json:"discontinued,omitempty"`
}

type Data struct {
	Version   string     `json:"version"`
	Filaments []Filament `json:"filaments"`
}

//go:embed catalog.json.gz
var embedded []byte

// Embedded returns the snapshot compiled into the binary, plus the generics.
func Embedded() (*Data, error) {
	zr, err := gzip.NewReader(bytes.NewReader(embedded))
	if err != nil {
		return nil, err
	}
	var d Data
	if err := json.NewDecoder(zr).Decode(&d); err != nil {
		return nil, err
	}
	return &d, nil
}

// Generics cover every brand that is not in the catalog. The colour is chosen
// when the spool is added.
func Generics() []Filament {
	g := func(material, typ string, density float64, nMin, nMax, bMin, bMax, dryT, dryH int, finishes ...string) Filament {
		return Filament{
			UID: "generic:" + slug(typ), Brand: "Generic", Material: material, Type: typ, Name: "Any color",
			Colors: []string{"#9A9A9A"}, Finishes: finishes, Density: density, Diameter: 1.75, WeightG: 1000,
			NozzleMin: nMin, NozzleMax: nMax, BedMin: bMin, BedMax: bMax, DryTemp: dryT, DryHours: dryH,
		}
	}
	return []Filament{
		g("PLA", "PLA", 1.24, 190, 230, 45, 65, 50, 8),
		g("PLA", "PLA+", 1.24, 205, 230, 45, 65, 50, 8),
		g("PLA", "PLA Matte", 1.31, 190, 230, 45, 65, 50, 8, "matte"),
		g("PLA", "PLA Silk", 1.27, 205, 235, 45, 65, 50, 8, "silk"),
		g("PLA", "PLA High Speed", 1.24, 200, 240, 45, 65, 50, 8, "high speed"),
		g("PLA", "PLA Marble", 1.24, 190, 230, 45, 65, 50, 8, "marble"),
		g("PLA", "PLA Wood", 1.2, 190, 220, 45, 65, 50, 8, "wood"),
		g("PLA", "PLA Glow", 1.26, 200, 230, 45, 65, 50, 8, "glow"),
		g("PLA", "PLA-CF", 1.22, 210, 240, 45, 65, 55, 8, "carbon fiber"),
		g("PETG", "PETG", 1.27, 230, 260, 70, 85, 65, 8),
		g("PETG", "PETG Matte", 1.3, 230, 260, 70, 85, 65, 8, "matte"),
		g("PETG", "PETG High Speed", 1.27, 230, 270, 70, 85, 65, 8, "high speed"),
		g("PETG", "PETG-CF", 1.25, 240, 270, 70, 85, 65, 8, "carbon fiber"),
		g("TPU", "TPU 95A", 1.21, 210, 240, 35, 55, 65, 8),
		g("TPU", "TPU 85A", 1.2, 210, 235, 35, 55, 65, 8),
		g("PEBA", "PEBA", 1.03, 220, 260, 35, 60, 75, 8),
		g("ASA", "ASA", 1.07, 240, 270, 90, 110, 80, 8),
		g("ABS", "ABS", 1.04, 240, 270, 90, 110, 80, 8),
		g("PCTG", "PCTG", 1.23, 240, 270, 70, 85, 65, 8),
		g("PC", "PC", 1.2, 260, 290, 100, 115, 80, 8),
		g("PA", "PA", 1.12, 250, 290, 70, 100, 80, 12),
		g("PA", "PA-CF", 1.15, 270, 300, 80, 110, 80, 12, "carbon fiber"),
		g("PVA", "PVA", 1.23, 200, 225, 45, 60, 80, 12),
		g("HIPS", "HIPS", 1.04, 225, 245, 90, 105, 65, 8),
	}
}
