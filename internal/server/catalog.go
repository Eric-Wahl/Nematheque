package server

import (
	"context"
	"fmt"
	"log"
	"math"
	"net/http"
	"runtime/debug"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"nematheque/internal/catalog"
)

type Filament struct {
	ID int64 `json:"id"`
	catalog.Filament
	Families []string    `json:"families"`
	LCH      catalog.LCH `json:"lch"`
}

const filamentCols = `f.id, f.uid, f.brand, f.material, f.type, f.name, f.colors, f.finishes, f.density, f.diameter, f.weight_g, f.spool_g,
	f.nozzle_min, f.nozzle_max, f.bed_min, f.bed_max, f.chamber_min, f.chamber_max, f.dry_temp, f.dry_hours, f.fan_min, f.fan_max,
	f.speed_max, f.flow_max, f.td, f.discontinued, f.families`

func (f *Filament) dest() []any {
	return []any{&f.ID, &f.UID, &f.Brand, &f.Material, &f.Type, &f.Name, &f.Colors, &f.Finishes, &f.Density, &f.Diameter, &f.WeightG, &f.SpoolG,
		&f.NozzleMin, &f.NozzleMax, &f.BedMin, &f.BedMax, &f.ChamberMin, &f.ChamberMax, &f.DryTemp, &f.DryHours, &f.FanMin, &f.FanMax,
		&f.SpeedMax, &f.FlowMax, &f.TD, &f.Discontinued, &f.Families}
}

func scanFilament(r pgx.Row, extra ...any) (*Filament, error) {
	var f Filament
	if err := r.Scan(append(f.dest(), extra...)...); err != nil {
		return nil, err
	}
	f.LCH = catalog.ToLCH(f.Colors[0])
	return &f, nil
}

func getFilament(ctx context.Context, db querier, id int64) (*Filament, error) {
	return scanFilament(db.QueryRow(ctx, `SELECT `+filamentCols+` FROM filaments f WHERE f.id=$1 AND NOT f.hidden`, id))
}

// ---- writing ----

var writeCols = []string{"uid", "brand", "material", "type", "name", "colors", "finishes", "density", "diameter", "weight_g", "spool_g",
	"nozzle_min", "nozzle_max", "bed_min", "bed_max", "chamber_min", "chamber_max", "dry_temp", "dry_hours", "fan_min", "fan_max",
	"speed_max", "flow_max", "td", "discontinued", "search", "families", "color_key", "lab_l", "lab_a", "lab_b"}

func lab(c catalog.LCH) (l, a, b float64) {
	rad := c.H * math.Pi / 180
	return c.L, c.C * math.Cos(rad), c.C * math.Sin(rad)
}

func fold(s string) string {
	return strings.NewReplacer("gray", "grey", "é", "e", "è", "e", "ê", "e", "ü", "u", "ö", "o", "ä", "a").Replace(strings.ToLower(s))
}

func writeRow(f catalog.Filament) []any {
	lch := catalog.ToLCH(f.Colors[0])
	l, a, b := lab(lch)
	families := catalog.FamiliesOf(f.Colors)
	if f.Finishes == nil {
		f.Finishes = []string{}
	}
	if f.Diameter == 0 {
		f.Diameter = 1.75
	}
	if f.WeightG == 0 {
		f.WeightG = 1000
	}
	search := fold(strings.Join([]string{f.Brand, strings.ReplaceAll(f.Brand, " ", ""), f.Material, f.Type, f.Name, strings.Join(f.Finishes, " "), strings.Join(families, " ")}, " "))
	return []any{f.UID, f.Brand, f.Material, f.Type, f.Name, f.Colors, f.Finishes, f.Density, f.Diameter, f.WeightG, f.SpoolG,
		f.NozzleMin, f.NozzleMax, f.BedMin, f.BedMax, f.ChamberMin, f.ChamberMax, f.DryTemp, f.DryHours, f.FanMin, f.FanMax,
		f.SpeedMax, f.FlowMax, f.TD, f.Discontinued, search, families, catalog.SortKey(lch), l, a, b}
}

// importCatalog merges a snapshot. Admin edits and removals always win, and
// entries still used by someone are kept even if the source dropped them.
func (s *Server) importCatalog(ctx context.Context, d *catalog.Data) error {
	all := append(catalog.Generics(), d.Filaments...)
	return s.tx(ctx, func(tx pgx.Tx) error {
		cols := strings.Join(writeCols, ",")
		if _, err := tx.Exec(ctx, `CREATE TEMP TABLE incoming ON COMMIT DROP AS SELECT `+cols+` FROM filaments WITH NO DATA`); err != nil {
			return err
		}
		if _, err := tx.CopyFrom(ctx, pgx.Identifier{"incoming"}, writeCols, pgx.CopyFromSlice(len(all), func(i int) ([]any, error) { return writeRow(all[i]), nil })); err != nil {
			return err
		}
		set := []string{}
		for _, c := range writeCols[1:] {
			set = append(set, c+"=excluded."+c)
		}
		if _, err := tx.Exec(ctx, `INSERT INTO filaments (`+cols+`) SELECT DISTINCT ON (uid) `+cols+` FROM incoming ORDER BY uid
			ON CONFLICT (uid) DO UPDATE SET `+strings.Join(set, ",")+` WHERE NOT filaments.edited AND NOT filaments.hidden`); err != nil {
			return err
		}
		gone := `f.uid NOT LIKE 'custom:%' AND NOT f.edited AND NOT f.hidden AND NOT EXISTS (SELECT 1 FROM incoming i WHERE i.uid=f.uid)`
		if _, err := tx.Exec(ctx, `DELETE FROM filaments f WHERE `+gone+`
			AND NOT EXISTS (SELECT 1 FROM spools s WHERE s.filament_id=f.id) AND NOT EXISTS (SELECT 1 FROM wishlist w WHERE w.filament_id=f.id)
			AND NOT EXISTS (SELECT 1 FROM print_items i WHERE i.filament_id=f.id)`); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE filaments f SET discontinued=true WHERE `+gone); err != nil {
			return err
		}
		if err := fillSpools(ctx, tx); err != nil {
			return err
		}
		if err := saveSetting(ctx, tx, "catalog_version", d.Version); err != nil {
			return err
		}
		return saveSetting(ctx, tx, "catalog_format", catalogFormat)
	})
}

// fillSpools settles the empty spool of every filament nobody edited here.
func fillSpools(ctx context.Context, tx pgx.Tx) error {
	rows, err := tx.Query(ctx, `SELECT id, brand, weight_g, spool_g FROM filaments WHERE NOT edited AND uid NOT LIKE 'custom:%'`)
	if err != nil {
		return err
	}
	var ids []int64
	var all []catalog.SpoolGuess
	var id int64
	var f catalog.SpoolGuess
	if _, err := pgx.ForEachRow(rows, []any{&id, &f.Brand, &f.WeightG, &f.SpoolG}, func() error {
		ids, all = append(ids, id), append(all, f)
		return nil
	}); err != nil {
		return err
	}
	catalog.FillSpools(all)
	weights := make([]int, len(all))
	for i := range all {
		weights[i] = all[i].SpoolG
	}
	_, err = tx.Exec(ctx, `UPDATE filaments f SET spool_g=n.g FROM unnest($1::bigint[], $2::int[]) n(id, g) WHERE f.id=n.id AND f.spool_g<>n.g`, ids, weights)
	return err
}

// catalogFormat changes when derived columns or generics change.
const catalogFormat = "2"

func (s *Server) seedCatalog(ctx context.Context) error {
	defer debug.FreeOSMemory()
	d, err := catalog.Embedded()
	if err != nil {
		return err
	}
	// Versions are RFC 3339 dates, so they compare as text.
	if s.setting(ctx, "catalog_version") >= d.Version && s.setting(ctx, "catalog_format") == catalogFormat {
		return nil
	}
	// Format 2 only changed the empty spools. Settling them in place keeps a
	// catalog that is newer than the one in this binary.
	if s.setting(ctx, "catalog_version") >= d.Version && s.setting(ctx, "catalog_format") == "1" {
		return s.tx(ctx, func(tx pgx.Tx) error {
			if err := fillSpools(ctx, tx); err != nil {
				return err
			}
			return saveSetting(ctx, tx, "catalog_format", catalogFormat)
		})
	}
	start := time.Now()
	if err := s.importCatalog(ctx, d); err != nil {
		return err
	}
	log.Printf("catalog loaded: %d filaments in %s", len(d.Filaments), time.Since(start).Round(time.Millisecond))
	return nil
}

// ---- reading ----

type CatalogPage struct {
	Items []*Filament `json:"items"`
	Total int         `json:"total"`
}

func likeEscape(s string) string {
	return "%" + strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s) + "%"
}

func (c *call) searchCatalog() (any, error) {
	q := c.r.URL.Query()
	where := []string{"NOT f.hidden"}
	args := []any{c.user.ID}
	arg := func(v any) string {
		args = append(args, v)
		return "$" + strconv.Itoa(len(args))
	}
	words := strings.Fields(fold(q.Get("q")))
	if len(words) > 10 {
		words = words[:10]
	}
	for _, w := range words {
		where = append(where, "f.search LIKE "+arg(likeEscape(w)))
	}
	list := func(name string) []string {
		out := []string{}
		for _, v := range strings.Split(q.Get(name), ",") {
			if v = strings.TrimSpace(v); v != "" && len(out) < 50 {
				out = append(out, v)
			}
		}
		return out
	}
	if v := list("material"); len(v) > 0 {
		where = append(where, "f.material = ANY("+arg(v)+")")
	}
	if v := list("brand"); len(v) > 0 {
		where = append(where, "f.brand = ANY("+arg(v)+")")
	}
	if v := list("finish"); len(v) > 0 {
		where = append(where, "f.finishes && "+arg(v)+"::text[]")
	}
	if v := list("family"); len(v) > 0 {
		where = append(where, "f.families && "+arg(v)+"::text[]")
	}
	if q.Get("discontinued") != "true" {
		where = append(where, "NOT f.discontinued")
	}
	order := "coalesce(mine.n,0) DESC, lower(f.brand), f.type, f.color_key, f.id"
	switch {
	case q.Get("near") != "":
		hex := catalog.NormalizeHex(q.Get("near"))
		if hex == "" {
			return nil, invalid("near must be a colour such as FF8800")
		}
		l, a, b := lab(catalog.ToLCH(hex))
		where = append(where, "f.brand <> 'Generic'")
		// Lightness counts less than hue when looking for a matching spool.
		order = fmt.Sprintf("0.5*power(f.lab_l-%s,2)+power(f.lab_a-%s,2)+power(f.lab_b-%s,2), f.id", arg(l), arg(a), arg(b))
	case q.Get("sort") == "color":
		order = "f.color_key, f.id"
	default:
		// Whole words first: R3D before CR3D.
		for _, w := range words {
			order = "(' '||f.search LIKE " + arg("% "+strings.TrimPrefix(likeEscape(w), "%")) + ") DESC, " + order
		}
	}
	limit, offset := 60, 0
	if v, err := strconv.Atoi(q.Get("limit")); err == nil {
		limit = min(max(v, 1), 200)
	}
	if v, err := strconv.Atoi(q.Get("offset")); err == nil {
		offset = min(max(v, 0), 1_000_000)
	}
	page := CatalogPage{}
	// Brands the user already owns come first: that is most likely what they are adding.
	rows, err := c.s.db.Query(c.ctx(), `WITH mine AS (SELECT o.brand, count(*) n FROM spools s JOIN filaments o ON o.id=s.filament_id WHERE s.user_id=$1 GROUP BY 1)
		SELECT `+filamentCols+`, count(*) OVER () FROM filaments f LEFT JOIN mine ON mine.brand=f.brand
		WHERE `+strings.Join(where, " AND ")+` ORDER BY `+order+` LIMIT `+arg(limit)+` OFFSET `+arg(offset), args...)
	page.Items, err = collect(rows, err, func(r pgx.Rows) (*Filament, error) { return scanFilament(r, &page.Total) })
	return page, err
}

func (c *call) getCatalogFilament() (any, error) {
	id, err := c.id()
	if err != nil {
		return nil, err
	}
	return getFilament(c.ctx(), c.s.db, id)
}

type Facets struct {
	Brands    []string `json:"brands"`
	Materials []string `json:"materials"`
	Finishes  []string `json:"finishes"`
	Families  []string `json:"families"`
	Version   string   `json:"version"`
	Total     int      `json:"total"`
}

func (c *call) facets() (any, error) {
	f := Facets{Finishes: catalog.Finishes(), Families: catalog.Families, Version: c.s.setting(c.ctx(), "catalog_version")}
	err := c.s.db.QueryRow(c.ctx(), `SELECT
		(SELECT coalesce(array_agg(brand ORDER BY lower(brand)),'{}') FROM (SELECT DISTINCT brand FROM filaments WHERE NOT hidden) b),
		(SELECT coalesce(array_agg(material ORDER BY n DESC),'{}') FROM (SELECT material, count(*) n FROM filaments WHERE NOT hidden GROUP BY 1) m),
		(SELECT count(*) FROM filaments WHERE NOT hidden)`).Scan(&f.Brands, &f.Materials, &f.Total)
	return f, err
}

// ---- admin edits ----

func (c *call) readFilament() (catalog.Filament, error) {
	var f catalog.Filament
	if err := c.read(&f); err != nil {
		return f, err
	}
	return cleanFilament(f)
}

func cleanFilament(f catalog.Filament) (catalog.Filament, error) {
	var err error
	for _, v := range []struct {
		name string
		p    *string
		max  int
	}{{"Brand", &f.Brand, 60}, {"Material", &f.Material, 20}, {"Type", &f.Type, 80}, {"Color name", &f.Name, 100}} {
		if *v.p, err = text(v.name, *v.p, 1, v.max); err != nil {
			return f, err
		}
	}
	f.Material = strings.ToUpper(f.Material)
	if len(f.Colors) == 0 || len(f.Colors) > 8 {
		return f, invalid("Give 1 to 8 colors")
	}
	for i, h := range f.Colors {
		if f.Colors[i] = catalog.NormalizeHex(h); f.Colors[i] == "" {
			return f, invalid("Colors must look like #1A2B3C")
		}
	}
	for _, x := range f.Finishes {
		if !slices.Contains(catalog.Finishes(), x) {
			return f, invalid("Unknown finish: " + x)
		}
	}
	for _, n := range []int{f.WeightG, f.SpoolG, f.NozzleMin, f.NozzleMax, f.BedMin, f.BedMax, f.ChamberMin, f.ChamberMax, f.DryTemp, f.DryHours, f.FanMin, f.FanMax, f.SpeedMax} {
		if n < 0 || n > 20000 {
			return f, invalid("Numbers must be between 0 and 20000")
		}
	}
	for _, n := range []float64{f.Density, f.Diameter, f.FlowMax, f.TD} {
		if n < 0 || n > 1000 {
			return f, invalid("Numbers must be between 0 and 1000")
		}
	}
	return f, nil
}

func (c *call) createFilament() (any, error) {
	f, err := c.readFilament()
	if err != nil {
		return nil, err
	}
	f.UID = "custom:" + randomToken(8)
	return addFilament(c.ctx(), c.s.db, f, true, false)
}

func addFilament(ctx context.Context, db querier, f catalog.Filament, edited, hidden bool) (*Filament, error) {
	marks := []string{}
	for i := range len(writeCols) + 2 {
		marks = append(marks, "$"+strconv.Itoa(i+1))
	}
	return scanFilament(db.QueryRow(ctx, `INSERT INTO filaments AS f (`+strings.Join(writeCols, ",")+`,edited,hidden) VALUES (`+strings.Join(marks, ",")+`) RETURNING `+filamentCols, append(writeRow(f), edited, hidden)...))
}

func (c *call) updateFilament() (any, error) {
	id, err := c.id()
	if err != nil {
		return nil, err
	}
	f, err := c.readFilament()
	if err != nil {
		return nil, err
	}
	return editFilament(c.ctx(), c.s.db, id, f, `AND NOT f.hidden`)
}

func editFilament(ctx context.Context, db querier, id int64, f catalog.Filament, only string) (*Filament, error) {
	set := []string{}
	for i, col := range writeCols[1:] {
		set = append(set, col+"=$"+strconv.Itoa(i+2))
	}
	args := writeRow(f)
	args[0] = id
	return scanFilament(db.QueryRow(ctx, `UPDATE filaments f SET `+strings.Join(set, ",")+`,edited=true,hidden=false WHERE f.id=$1 `+only+` RETURNING `+filamentCols, args...))
}

// deleteFilament hides the entry: spools that use it keep working and the next
// catalog update does not bring it back.
func (c *call) deleteFilament() (any, error) {
	id, err := c.id()
	if err != nil {
		return nil, err
	}
	return nil, mustAffect(c.s.db.Exec(c.ctx(), `UPDATE filaments SET hidden=true WHERE id=$1 AND NOT hidden`, id))
}

type SyncResult struct {
	Total   int    `json:"total"`
	Added   int    `json:"added"`
	Version string `json:"version"`
}

func (c *call) syncCatalog() (any, error) {
	if !c.s.syncMu.TryLock() {
		return nil, conflict("An update is already running")
	}
	defer c.s.syncMu.Unlock()
	defer debug.FreeOSMemory()
	d, err := catalog.Fetch(c.ctx())
	if err != nil {
		log.Printf("catalog update: %v", err)
		return nil, &apiError{http.StatusBadGateway, "The catalog sources could not be read. Try again later"}
	}
	count := func() (n int) {
		_ = c.s.db.QueryRow(c.ctx(), `SELECT count(*) FROM filaments WHERE NOT hidden`).Scan(&n)
		return
	}
	before := count()
	if err := c.s.importCatalog(c.ctx(), d); err != nil {
		return nil, err
	}
	after := count()
	return SyncResult{after, max(0, after-before), d.Version}, nil
}
