package server

import (
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"nematheque/internal/catalog"
)

// An export holds what one user owns. Filaments are named by their uid and racks by
// their position in the file, so it can be read by another server.

const (
	exportApp    = "nematheque"
	exportFormat = 1
	maxImport    = 48 << 20
)

type Export struct {
	App        string          `json:"app"`    // always nematheque
	Format     int             `json:"format"` // 1
	ExportedAt time.Time       `json:"exported_at"`
	Catalog    []ExportedEntry `json:"catalog"`
	Racks      []RackInput     `json:"racks"`
	Spools     []ExportedSpool `json:"spools"`
	Wishlist   []ExportedWish  `json:"wishlist"`
	Prints     []ExportedPrint `json:"prints,omitempty"`
}

type ExportedEntry struct {
	catalog.Filament
	Edited bool `json:"edited,omitempty"` // added or changed by an admin
	Hidden bool `json:"hidden,omitempty"` // removed from the catalog, but still used
}

type ExportedSpool struct {
	Code       string     `json:"code,omitempty"` // in the link of its label
	Filament   string     `json:"filament"`       // uid in catalog
	Label      string     `json:"label,omitempty"`
	ColorName  string     `json:"color_name,omitempty"`
	ColorHex   string     `json:"color_hex,omitempty"`
	InitialG   float64    `json:"initial_g"`
	RemainingG float64    `json:"remaining_g"`
	SpoolG     *int       `json:"spool_g,omitempty"` // only when set on this spool
	Rack       *int       `json:"rack,omitempty"`    // position in racks, from 0
	Slot       *int       `json:"slot,omitempty"`
	Loaded     bool       `json:"loaded,omitempty"`
	Notes      string     `json:"notes,omitempty"`
	CreatedAt  time.Time  `json:"created_at"`
	UpdatedAt  time.Time  `json:"updated_at"`
	LastUsedAt *time.Time `json:"last_used_at,omitempty"`
	WeighedAt  *time.Time `json:"weighed_at,omitempty"`
}

type ExportedWish struct {
	Filament  string    `json:"filament"`
	Label     string    `json:"label,omitempty"`
	ColorName string    `json:"color_name,omitempty"`
	ColorHex  string    `json:"color_hex,omitempty"`
	Quantity  int       `json:"quantity"`
	Priority  int       `json:"priority,omitempty"`
	URL       string    `json:"url,omitempty"`
	Notes     string    `json:"notes,omitempty"`
	Price     *float64  `json:"price,omitempty"`
	CreatedAt time.Time `json:"created_at"`
}

type ExportedPrint struct {
	Title       string             `json:"title,omitempty"`
	Description string             `json:"description,omitempty"`
	URL         string             `json:"url,omitempty"`
	Failed      bool               `json:"failed,omitempty"`
	PrintedAt   time.Time          `json:"printed_at"`
	CreatedAt   time.Time          `json:"created_at"`
	Spools      []ExportedPrintUse `json:"spools"`
}

type ExportedPrintUse struct {
	Spool     *int    `json:"spool,omitempty"` // position in spools, from 0. Missing once the spool is deleted
	Filament  string  `json:"filament"`
	Label     string  `json:"label,omitempty"`
	ColorName string  `json:"color_name,omitempty"`
	ColorHex  string  `json:"color_hex,omitempty"`
	Grams     float64 `json:"grams"`
	TakenG    float64 `json:"taken_g"`
}

func (c *call) exportData() (any, error) {
	out := Export{App: exportApp, Format: exportFormat, ExportedAt: time.Now().UTC().Truncate(time.Second)}
	// One snapshot, so that a change made meanwhile cannot split the file.
	err := pgx.BeginTxFunc(c.ctx(), c.s.db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		at, spoolAt := map[int64]int{}, map[int64]int{}
		rows, err := tx.Query(c.ctx(), `SELECT id,name,rows,cols,hidden FROM racks WHERE user_id=$1 ORDER BY position,id`, c.user.ID)
		if out.Racks, err = collect(rows, err, func(r pgx.Rows) (k RackInput, err error) {
			var id int64
			err = r.Scan(&id, &k.Name, &k.Rows, &k.Cols, &k.Hidden)
			at[id] = len(at)
			return
		}); err != nil {
			return err
		}
		rows, err = tx.Query(c.ctx(), `SELECT s.code,f.uid,s.label,s.color_name,s.color_hex,s.initial_g,s.remaining_g,s.spool_g,s.rack_id,s.slot,s.loaded,s.notes,s.created_at,s.updated_at,s.last_used_at,s.weighed_at,s.id
			FROM spools s JOIN filaments f ON f.id=s.filament_id WHERE s.user_id=$1 ORDER BY s.id`, c.user.ID)
		if out.Spools, err = collect(rows, err, func(r pgx.Rows) (s ExportedSpool, err error) {
			var rack *int64
			var id int64
			err = r.Scan(&s.Code, &s.Filament, &s.Label, &s.ColorName, &s.ColorHex, &s.InitialG, &s.RemainingG, &s.SpoolG, &rack, &s.Slot, &s.Loaded, &s.Notes, &s.CreatedAt, &s.UpdatedAt, &s.LastUsedAt, &s.WeighedAt, &id)
			spoolAt[id] = len(spoolAt)
			if rack != nil {
				i := at[*rack]
				s.Rack = &i
			}
			return
		}); err != nil {
			return err
		}
		rows, err = tx.Query(c.ctx(), `SELECT f.uid,w.label,w.color_name,w.color_hex,w.quantity,w.priority,w.url,w.notes,w.price,w.created_at
			FROM wishlist w JOIN filaments f ON f.id=w.filament_id WHERE w.user_id=$1 ORDER BY w.id`, c.user.ID)
		if out.Wishlist, err = collect(rows, err, func(r pgx.Rows) (w ExportedWish, err error) {
			err = r.Scan(&w.Filament, &w.Label, &w.ColorName, &w.ColorHex, &w.Quantity, &w.Priority, &w.URL, &w.Notes, &w.Price, &w.CreatedAt)
			return
		}); err != nil {
			return err
		}
		printAt := map[int64]int{}
		rows, err = tx.Query(c.ctx(), `SELECT id,title,description,url,failed,printed_at,created_at FROM prints WHERE user_id=$1 ORDER BY id`, c.user.ID)
		if out.Prints, err = collect(rows, err, func(r pgx.Rows) (p ExportedPrint, err error) {
			var id int64
			p.Spools = []ExportedPrintUse{}
			err = r.Scan(&id, &p.Title, &p.Description, &p.URL, &p.Failed, &p.PrintedAt, &p.CreatedAt)
			printAt[id] = len(printAt)
			return
		}); err != nil {
			return err
		}
		rows, err = tx.Query(c.ctx(), `SELECT i.print_id,i.spool_id,f.uid,i.label,i.color_name,i.color_hex,i.grams,i.taken_g
			FROM print_items i JOIN prints p ON p.id=i.print_id JOIN filaments f ON f.id=i.filament_id WHERE p.user_id=$1 ORDER BY i.id`, c.user.ID)
		if _, err = collect(rows, err, func(r pgx.Rows) (u ExportedPrintUse, err error) {
			var print int64
			var spool *int64
			if err = r.Scan(&print, &spool, &u.Filament, &u.Label, &u.ColorName, &u.ColorHex, &u.Grams, &u.TakenG); err != nil {
				return
			}
			if spool != nil {
				i := spoolAt[*spool]
				u.Spool = &i
			}
			p := &out.Prints[printAt[print]]
			p.Spools = append(p.Spools, u)
			return
		}); err != nil {
			return err
		}
		rows, err = tx.Query(c.ctx(), `SELECT `+filamentCols+`, f.edited, f.hidden FROM filaments f
			WHERE ($2 AND f.edited AND NOT f.hidden) OR f.id IN (SELECT filament_id FROM spools WHERE user_id=$1 UNION SELECT filament_id FROM wishlist WHERE user_id=$1
				UNION SELECT i.filament_id FROM print_items i JOIN prints p ON p.id=i.print_id WHERE p.user_id=$1)
			ORDER BY f.id`, c.user.ID, c.user.Role == "admin")
		out.Catalog, err = collect(rows, err, func(r pgx.Rows) (e ExportedEntry, err error) {
			f, err := scanFilament(r, &e.Edited, &e.Hidden)
			if err == nil {
				e.Filament = f.Filament
			}
			return
		})
		return err
	})
	return out, err
}

type ImportResult struct {
	Spools  int `json:"spools"`
	Racks   int `json:"racks"`
	Wishes  int `json:"wishes"`
	Prints  int `json:"prints"`
	Catalog int `json:"catalog"` // entries added or restored
	Generic int `json:"generic"` // spools and wishes whose filament is not in this catalog
}

// target is what a uid of the file becomes here.
type target struct {
	id int64
	// Set when a generic filament stands in for one that is missing.
	label, name, hex string
}

func (t target) apply(label, name, hex *string) {
	if t.label == "" {
		return
	}
	if *label == "" {
		*label = t.label
	}
	if *name == "" {
		*name = t.name
	}
	if *hex == "" {
		*hex = t.hex
	}
}

func (c *call) importData() (any, error) {
	mode := c.r.URL.Query().Get("mode")
	if mode != "" && mode != "add" && mode != "replace" {
		return nil, invalid("mode must be add or replace")
	}
	var in Export
	if err := c.readUpTo(&in, maxImport); err != nil {
		return nil, err
	}
	if in.App != exportApp {
		return nil, invalid("This is not a Nêmathèque export")
	}
	if in.Format != exportFormat {
		return nil, invalid("This export was made by another version of Nêmathèque. Update this server first")
	}
	if len(in.Spools) > 20000 || len(in.Wishlist) > 20000 || len(in.Catalog) > 20000 || len(in.Prints) > 100000 {
		return nil, invalid("This export is too large")
	}
	out := ImportResult{Spools: len(in.Spools), Racks: len(in.Racks), Wishes: len(in.Wishlist), Prints: len(in.Prints)}
	err := c.s.tx(c.ctx(), func(tx pgx.Tx) error {
		if mode == "replace" {
			for _, table := range []string{"prints", "spools", "racks", "wishlist"} {
				if _, err := tx.Exec(c.ctx(), `DELETE FROM `+table+` WHERE user_id=$1`, c.user.ID); err != nil {
					return err
				}
			}
		}
		filaments, err := c.importEntries(tx, &in, &out)
		if err != nil {
			return err
		}
		racks, err := c.importRacks(tx, in.Racks)
		if err != nil {
			return err
		}
		if err := c.importSpools(tx, in, filaments, racks, &out); err != nil {
			return err
		}
		if err := c.importPrints(tx, in, filaments); err != nil {
			return err
		}
		return c.importWishes(tx, in.Wishlist, filaments, &out)
	})
	return out, err
}

// importEntries finds every filament of the file in this catalog. Only an admin
// changes the catalog, and entries already edited here are left as they are.
func (c *call) importEntries(tx pgx.Tx, in *Export, out *ImportResult) (map[string]target, error) {
	used := map[string]bool{}
	for _, s := range in.Spools {
		used[s.Filament] = true
	}
	for _, w := range in.Wishlist {
		used[w.Filament] = true
	}
	for _, p := range in.Prints {
		for _, u := range p.Spools {
			used[u.Filament] = true
		}
	}
	uids := []string{}
	for uid := range used {
		uids = append(uids, uid)
	}
	for _, e := range in.Catalog {
		uids = append(uids, e.UID)
	}
	for _, uid := range uids {
		if _, err := text("Filament uid", uid, 1, 120); err != nil {
			return nil, err
		}
	}
	type known struct {
		id             int64
		edited, hidden bool
	}
	here := map[string]known{}
	rows, err := tx.Query(c.ctx(), `SELECT uid,id,edited,hidden FROM filaments WHERE uid=ANY($1)`, uids)
	if _, err := collect(rows, err, func(r pgx.Rows) (k known, err error) {
		var uid string
		err = r.Scan(&uid, &k.id, &k.edited, &k.hidden)
		here[uid] = k
		return
	}); err != nil {
		return nil, err
	}

	admin := c.user.Role == "admin"
	found := map[string]target{}
	for uid, k := range here {
		found[uid] = target{id: k.id}
	}
	var generics map[string]int64
	for _, e := range in.Catalog {
		k, exists := here[e.UID]
		restore := admin && e.Edited && !e.Hidden && (!exists || !k.edited || k.hidden)
		_, done := found[e.UID]
		if !restore && (done || !used[e.UID]) {
			continue
		}
		f, err := cleanFilament(e.Filament)
		if err != nil {
			return nil, invalid(fmt.Sprintf("Filament %s %s: %s", e.Brand, e.Name, err))
		}
		switch {
		case admin && !exists:
			added, err := addFilament(c.ctx(), tx, f, e.Edited, e.Hidden)
			if err != nil {
				return nil, err
			}
			here[e.UID] = known{added.ID, e.Edited, e.Hidden}
			found[e.UID] = target{id: added.ID}
			out.Catalog++
		case restore:
			if _, err := editFilament(c.ctx(), tx, k.id, f, ""); err != nil {
				return nil, err
			}
			here[e.UID] = known{k.id, true, false}
			out.Catalog++
		default:
			if generics == nil {
				if generics, err = c.genericIDs(tx); err != nil {
					return nil, err
				}
			}
			label := f.Type
			if f.Brand != "Generic" {
				label = f.Brand + " " + f.Type
			}
			found[e.UID] = target{generics[closestGeneric(f)], cut(label, 80), cut(f.Name, 60), f.Colors[0]}
		}
	}
	for uid := range used {
		if _, ok := found[uid]; !ok {
			return nil, invalid("The export is incomplete: it does not describe the filament " + uid)
		}
	}
	return found, nil
}

func (c *call) genericIDs(tx pgx.Tx) (map[string]int64, error) {
	ids := map[string]int64{}
	rows, err := tx.Query(c.ctx(), `SELECT uid,id FROM filaments WHERE uid LIKE 'generic:%'`)
	_, err = collect(rows, err, func(r pgx.Rows) (id int64, err error) {
		var uid string
		err = r.Scan(&uid, &id)
		ids[uid] = id
		return
	})
	return ids, err
}

// closestGeneric keeps the material, then the finish. The label says the rest.
func closestGeneric(f catalog.Filament) string {
	best, top := "", -1
	for _, g := range catalog.Generics() {
		score := 0
		if g.Material == f.Material {
			score += 100
		}
		if g.Type == f.Type {
			score += 50
		}
		for _, x := range g.Finishes {
			if slices.Contains(f.Finishes, x) {
				score += 10
			} else {
				score -= 10
			}
		}
		if score > top {
			best, top = g.UID, score
		}
	}
	return best
}

func cut(s string, max int) string {
	if r := []rune(s); len(r) > max {
		return strings.TrimSpace(string(r[:max]))
	}
	return s
}

func (c *call) importRacks(tx pgx.Tx, racks []RackInput) ([]int64, error) {
	var have, next int
	if err := tx.QueryRow(c.ctx(), `SELECT count(*), coalesce(max(position)+1,0) FROM racks WHERE user_id=$1`, c.user.ID).Scan(&have, &next); err != nil {
		return nil, err
	}
	if have+len(racks) > 200 {
		return nil, invalid("You can have up to 200 racks")
	}
	ids := make([]int64, len(racks))
	for i := range racks {
		k := &racks[i]
		if err := k.validate(); err != nil {
			return nil, invalid(fmt.Sprintf("Rack %d: %s", i+1, err))
		}
		if err := tx.QueryRow(c.ctx(), `INSERT INTO racks(user_id,name,rows,cols,hidden,position) VALUES($1,$2,$3,$4,$5,$6) RETURNING id`, c.user.ID, k.Name, k.Rows, k.Cols, k.Hidden, next+i).Scan(&ids[i]); err != nil {
			return nil, err
		}
	}
	return ids, nil
}

func orNow(t time.Time) time.Time {
	if t.IsZero() {
		return time.Now()
	}
	return t
}

func (c *call) importSpools(tx pgx.Tx, in Export, filaments map[string]target, racks []int64, out *ImportResult) error {
	taken := map[string]bool{}
	// A label leads to one spool: one that is already here keeps its code.
	have, err := tx.Query(c.ctx(), `SELECT code FROM spools WHERE user_id=$1`, c.user.ID)
	list, err := collect(have, err, func(r pgx.Rows) (code string, err error) {
		err = r.Scan(&code)
		return
	})
	if err != nil {
		return err
	}
	codes := map[string]bool{}
	for _, code := range list {
		codes[code] = true
	}
	rows := [][]any{}
	for i, s := range in.Spools {
		refuse := func(why string) error { return invalid(fmt.Sprintf("Spool %d: %s", i+1, why)) }
		t := filaments[s.Filament]
		t.apply(&s.Label, &s.ColorName, &s.ColorHex)
		if t.label != "" {
			out.Generic++
		}
		v := SpoolInput{Label: s.Label, ColorName: s.ColorName, ColorHex: s.ColorHex, InitialG: &s.InitialG, RemainingG: &s.RemainingG, SpoolG: s.SpoolG, Notes: s.Notes}
		initial, remaining, err := v.validate(0)
		if err != nil {
			return refuse(err.Error())
		}
		var rack *int64
		var slot *int
		if s.Rack != nil && s.Slot != nil {
			if *s.Rack < 0 || *s.Rack >= len(racks) {
				return refuse("its rack is not in the file")
			}
			k := in.Racks[*s.Rack]
			if *s.Slot < 0 || *s.Slot >= k.Rows*k.Cols || slices.Contains(k.Hidden, *s.Slot) {
				return refuse("its place does not exist in " + k.Name)
			}
			place := strconv.Itoa(*s.Rack) + ":" + strconv.Itoa(*s.Slot)
			if taken[place] {
				return refuse("its place in " + k.Name + " is already taken")
			}
			taken[place] = true
			rack, slot = &racks[*s.Rack], s.Slot
		}
		if codes[s.Code] || !spoolCodeRe.MatchString(s.Code) {
			s.Code = newSpoolCode()
		}
		in.Spools[i].Code = s.Code // importPrints finds the new spool with it
		codes[s.Code] = true
		rows = append(rows, []any{c.user.ID, s.Code, t.id, v.Label, v.ColorName, v.ColorHex, initial, remaining, v.SpoolG, rack, slot, s.Loaded, v.Notes, orNow(s.CreatedAt), orNow(s.UpdatedAt), s.LastUsedAt, s.WeighedAt})
	}
	_, err = tx.CopyFrom(c.ctx(), pgx.Identifier{"spools"}, []string{"user_id", "code", "filament_id", "label", "color_name", "color_hex", "initial_g", "remaining_g", "spool_g", "rack_id", "slot", "loaded", "notes", "created_at", "updated_at", "last_used_at", "weighed_at"}, pgx.CopyFromRows(rows))
	return err
}

func (c *call) importPrints(tx pgx.Tx, in Export, filaments map[string]target) error {
	if len(in.Prints) == 0 {
		return nil
	}
	spoolID := map[string]int64{}
	rows, err := tx.Query(c.ctx(), `SELECT code,id FROM spools WHERE user_id=$1`, c.user.ID)
	if _, err := collect(rows, err, func(r pgx.Rows) (id int64, err error) {
		var code string
		err = r.Scan(&code, &id)
		spoolID[code] = id
		return
	}); err != nil {
		return err
	}
	rows, err = tx.Query(c.ctx(), `SELECT nextval(pg_get_serial_sequence('prints','id')) FROM generate_series(1,$1)`, len(in.Prints))
	ids, err := collect(rows, err, func(r pgx.Rows) (id int64, err error) {
		err = r.Scan(&id)
		return
	})
	if err != nil {
		return err
	}
	prints, items := [][]any{}, [][]any{}
	for i, p := range in.Prints {
		refuse := func(err error) error { return invalid(fmt.Sprintf("Print %d: %s", i+1, err)) }
		var v Print
		printed := orNow(p.PrintedAt)
		if err := (&PrintDetails{&p.Title, &p.Description, &p.URL, &p.Failed, &printed}).apply(&v); err != nil {
			return refuse(err)
		}
		if len(p.Spools) > 32 {
			return refuse(invalid("it has more than 32 spools"))
		}
		prints = append(prints, []any{ids[i], c.user.ID, v.Title, v.Description, v.URL, v.Failed, v.PrintedAt, orNow(p.CreatedAt)})
		for _, u := range p.Spools {
			t := filaments[u.Filament]
			t.apply(&u.Label, &u.ColorName, &u.ColorHex)
			if u.Label, err = text("Name", u.Label, 0, 80); err != nil {
				return refuse(err)
			}
			if u.ColorName, u.ColorHex, err = customColor(u.ColorName, u.ColorHex); err != nil {
				return refuse(err)
			}
			g, err := printGrams(u.Grams)
			if err != nil {
				return refuse(err)
			}
			if err := grams("Weight taken", u.TakenG); err != nil {
				return refuse(err)
			}
			var spool *int64
			if u.Spool != nil {
				if *u.Spool < 0 || *u.Spool >= len(in.Spools) {
					return refuse(invalid("its spool is not in the file"))
				}
				id := spoolID[in.Spools[*u.Spool].Code]
				spool = &id
			}
			items = append(items, []any{ids[i], spool, t.id, u.Label, u.ColorName, u.ColorHex, g, tenth(u.TakenG)})
		}
	}
	if _, err := tx.CopyFrom(c.ctx(), pgx.Identifier{"prints"}, []string{"id", "user_id", "title", "description", "url", "failed", "printed_at", "created_at"}, pgx.CopyFromRows(prints)); err != nil {
		return err
	}
	_, err = tx.CopyFrom(c.ctx(), pgx.Identifier{"print_items"}, []string{"print_id", "spool_id", "filament_id", "label", "color_name", "color_hex", "grams", "taken_g"}, pgx.CopyFromRows(items))
	return err
}

func (c *call) importWishes(tx pgx.Tx, wishes []ExportedWish, filaments map[string]target, out *ImportResult) error {
	rows := [][]any{}
	for i, w := range wishes {
		t := filaments[w.Filament]
		t.apply(&w.Label, &w.ColorName, &w.ColorHex)
		if t.label != "" {
			out.Generic++
		}
		v := WishInput{Label: w.Label, ColorName: w.ColorName, ColorHex: w.ColorHex, Quantity: w.Quantity, Priority: w.Priority, URL: w.URL, Notes: w.Notes, Price: w.Price}
		if err := v.validate(); err != nil {
			return invalid(fmt.Sprintf("Wish %d: %s", i+1, err))
		}
		rows = append(rows, []any{c.user.ID, t.id, v.Label, v.ColorName, v.ColorHex, v.Quantity, v.Priority, v.URL, v.Notes, v.Price, orNow(w.CreatedAt)})
	}
	_, err := tx.CopyFrom(c.ctx(), pgx.Identifier{"wishlist"}, []string{"user_id", "filament_id", "label", "color_name", "color_hex", "quantity", "priority", "url", "notes", "price", "created_at"}, pgx.CopyFromRows(rows))
	return err
}
