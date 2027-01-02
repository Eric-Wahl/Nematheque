package server

import (
	"context"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"nematheque/internal/catalog"
)

const maxGrams = 20000

type Spool struct {
	ID         int64       `json:"id"`
	Code       string      `json:"code"` // in the link of its label
	Filament   *Filament   `json:"filament"`
	Label      string      `json:"label"`      // replaces the type, for brands outside the catalog
	ColorName  string      `json:"color_name"` // effective name
	Colors     []string    `json:"colors"`     // effective colours
	Families   []string    `json:"families"`
	LCH        catalog.LCH `json:"lch"`
	InitialG   float64     `json:"initial_g"`
	RemainingG float64     `json:"remaining_g"`
	SpoolG     *int        `json:"spool_g"`      // weight of the empty spool, null when unknown
	SpoolGAuto bool        `json:"spool_g_auto"` // true when spool_g is the usual weight for the brand, not one set on this spool
	RackID     *int64      `json:"rack_id"`
	Slot       *int        `json:"slot"` // zero based, row by row from the top left
	Loaded     bool        `json:"loaded"`
	Notes      string      `json:"notes"`
	CreatedAt  time.Time   `json:"created_at"`
	UpdatedAt  time.Time   `json:"updated_at"`
	LastUsedAt *time.Time  `json:"last_used_at"`
	WeighedAt  *time.Time  `json:"weighed_at"` // last time the weight was set by hand, not by a print
}

const spoolSelect = `SELECT ` + filamentCols + `, s.id, s.label, s.color_name, s.color_hex, s.initial_g, s.remaining_g, s.spool_g,
	s.rack_id, s.slot, s.loaded, s.notes, s.created_at, s.updated_at, s.last_used_at, s.weighed_at, s.code, f.edited
	FROM spools s JOIN filaments f ON f.id=s.filament_id `

// applyColor resolves the colour chosen on a spool or wish over the catalog one.
func applyColor(f *Filament, name, hex string) (string, []string, []string, catalog.LCH) {
	if name == "" {
		name = f.Name
	}
	if hex == "" {
		return name, f.Colors, f.Families, f.LCH
	}
	colors := []string{hex}
	return name, colors, catalog.FamiliesOf(colors), catalog.ToLCH(hex)
}

func scanSpool(r pgx.Row) (*Spool, error) {
	var sp Spool
	var hex string
	var edited bool
	f, err := scanFilament(r, &sp.ID, &sp.Label, &sp.ColorName, &hex, &sp.InitialG, &sp.RemainingG, &sp.SpoolG,
		&sp.RackID, &sp.Slot, &sp.Loaded, &sp.Notes, &sp.CreatedAt, &sp.UpdatedAt, &sp.LastUsedAt, &sp.WeighedAt, &sp.Code, &edited)
	if err != nil {
		return nil, err
	}
	sp.Filament = f
	sp.ColorName, sp.Colors, sp.Families, sp.LCH = applyColor(f, sp.ColorName, hex)
	if sp.SpoolG == nil {
		// A catalog entry edited by an admin wins over the brand table, which wins over the imported data.
		tare := f.SpoolG
		if !edited && !catalog.SameSize(sp.InitialG, f.WeightG) {
			tare = 0 // a mini or bulk spool of the same filament weighs something else
		}
		if usual := catalog.EmptySpool(f.Brand, sp.Label, sp.InitialG); usual > 0 && !(edited && tare > 0) {
			tare = usual
		}
		if tare > 0 {
			sp.SpoolG, sp.SpoolGAuto = &tare, true
		}
	}
	return &sp, nil
}

func (c *call) spoolsByID(db querier, ids []int64) ([]*Spool, error) {
	rows, err := db.Query(c.ctx(), spoolSelect+`WHERE s.user_id=$1 AND s.id=ANY($2) ORDER BY array_position($2::bigint[], s.id)`, c.user.ID, ids)
	return collect(rows, err, func(r pgx.Rows) (*Spool, error) { return scanSpool(r) })
}

func (c *call) oneSpool(id int64) (*Spool, error) {
	return scanSpool(c.s.db.QueryRow(c.ctx(), spoolSelect+`WHERE s.user_id=$1 AND s.id=$2`, c.user.ID, id))
}

func (c *call) listSpools() (any, error) {
	rows, err := c.s.db.Query(c.ctx(), spoolSelect+`WHERE s.user_id=$1 ORDER BY s.id DESC`, c.user.ID)
	return collect(rows, err, func(r pgx.Rows) (*Spool, error) { return scanSpool(r) })
}

func (c *call) getSpool() (any, error) {
	id, err := c.id()
	if err != nil {
		return nil, err
	}
	return c.oneSpool(id)
}

func grams(field string, g float64) error {
	if math.IsNaN(g) || g < 0 || g > maxGrams {
		return invalid(fmt.Sprintf("%s must be between 0 and %d g", field, maxGrams))
	}
	return nil
}

// tenth avoids 0.30000000004 after a few prints.
func tenth(g float64) float64 { return math.Round(g*10) / 10 }

func customColor(name, hex string) (string, string, error) {
	name, err := text("Color name", name, 0, 60)
	if err != nil {
		return "", "", err
	}
	if hex != "" {
		if hex = catalog.NormalizeHex(hex); hex == "" {
			return "", "", invalid("The color must look like #1A2B3C")
		}
	}
	return name, hex, nil
}

type SpoolInput struct {
	FilamentID int64    `json:"filament_id"`
	Quantity   int      `json:"quantity"` // default 1
	Label      string   `json:"label"`
	ColorName  string   `json:"color_name"`
	ColorHex   string   `json:"color_hex"`
	InitialG   *float64 `json:"initial_g"`   // default: the catalog weight
	RemainingG *float64 `json:"remaining_g"` // default: initial_g
	SpoolG     *int     `json:"spool_g"`
	RackID     *int64   `json:"rack_id"`
	Loaded     bool     `json:"loaded"`
	Notes      string   `json:"notes"`
}

// validate cleans the fields and returns the full and remaining weights.
func (in *SpoolInput) validate(weight int) (initial, remaining float64, err error) {
	if in.Label, err = text("Name", in.Label, 0, 80); err != nil {
		return 0, 0, err
	}
	if in.Notes, err = text("Notes", in.Notes, 0, 2000); err != nil {
		return 0, 0, err
	}
	if in.ColorName, in.ColorHex, err = customColor(in.ColorName, in.ColorHex); err != nil {
		return 0, 0, err
	}
	initial = float64(weight)
	if in.InitialG != nil {
		initial = *in.InitialG
	}
	remaining = initial
	if in.RemainingG != nil {
		remaining = *in.RemainingG
	}
	if err := errors.Join(grams("Weight", initial), grams("Remaining weight", remaining)); err != nil {
		return 0, 0, invalid(err.Error())
	}
	if in.SpoolG != nil {
		if err := grams("Empty spool weight", float64(*in.SpoolG)); err != nil {
			return 0, 0, err
		}
	}
	initial = math.Max(initial, remaining)
	if initial == 0 {
		return 0, 0, invalid("Weight must be more than 0 g")
	}
	return tenth(initial), tenth(remaining), nil
}

func (c *call) createSpools() (any, error) {
	var in SpoolInput
	if err := c.read(&in); err != nil {
		return nil, err
	}
	var out []*Spool
	err := c.s.tx(c.ctx(), func(tx pgx.Tx) (err error) {
		out, err = c.insertSpools(tx, in)
		return err
	})
	return out, err
}

func (c *call) insertSpools(tx pgx.Tx, in SpoolInput) ([]*Spool, error) {
	if in.Quantity == 0 {
		in.Quantity = 1
	}
	if in.Quantity < 1 || in.Quantity > 50 {
		return nil, invalid("Quantity must be between 1 and 50")
	}
	f, err := getFilament(c.ctx(), tx, in.FilamentID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, invalid("This filament is not in the catalog")
	} else if err != nil {
		return nil, err
	}
	initial, remaining, err := in.validate(f.WeightG)
	if err != nil {
		return nil, err
	}
	var free []int
	if in.RackID != nil {
		if free, err = c.freeSlots(tx, *in.RackID); err != nil {
			return nil, err
		}
		if len(free) < in.Quantity {
			return nil, conflict(fmt.Sprintf("Not enough room in this rack: %d free", len(free)))
		}
	}
	ids := []int64{}
	for i := range in.Quantity {
		var slot *int
		if free != nil {
			slot = &free[i]
		}
		var id int64
		if err := tx.QueryRow(c.ctx(), `INSERT INTO spools(user_id,filament_id,label,color_name,color_hex,initial_g,remaining_g,spool_g,rack_id,slot,loaded,notes)
			VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
			c.user.ID, f.ID, in.Label, in.ColorName, in.ColorHex, initial, remaining, in.SpoolG, in.RackID, slot, in.Loaded, in.Notes).Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return c.spoolsByID(tx, ids)
}

type SpoolPatch struct {
	FilamentID *int64   `json:"filament_id"`
	Label      *string  `json:"label"`
	ColorName  *string  `json:"color_name"`
	ColorHex   *string  `json:"color_hex"`
	InitialG   *float64 `json:"initial_g"`
	RemainingG *float64 `json:"remaining_g"`
	SpoolG     Opt[int] `json:"spool_g"`
	Loaded     *bool    `json:"loaded"`
	Notes      *string  `json:"notes"`
	// Set on its own when remaining_g changes. Send the earlier value with the earlier weight to undo that.
	WeighedAt Opt[time.Time] `json:"weighed_at"`
}

func (c *call) updateSpool() (any, error) {
	id, err := c.id()
	if err != nil {
		return nil, err
	}
	var in SpoolPatch
	if err := c.read(&in); err != nil {
		return nil, err
	}
	var out *Spool
	err = c.s.tx(c.ctx(), func(tx pgx.Tx) error {
		var filament int64
		var label, name, hex, notes string
		var initial, remaining float64
		var spoolG *int
		var loaded bool
		var weighed *time.Time
		if err := tx.QueryRow(c.ctx(), `SELECT filament_id,label,color_name,color_hex,initial_g,remaining_g,spool_g,loaded,notes,weighed_at FROM spools WHERE id=$1 AND user_id=$2 FOR UPDATE`, id, c.user.ID).
			Scan(&filament, &label, &name, &hex, &initial, &remaining, &spoolG, &loaded, &notes, &weighed); err != nil {
			return err
		}
		if in.FilamentID != nil && *in.FilamentID != filament {
			if _, err := getFilament(c.ctx(), tx, *in.FilamentID); err != nil {
				return invalid("This filament is not in the catalog")
			}
			filament = *in.FilamentID
		}
		var err error
		if in.Label != nil {
			if label, err = text("Name", *in.Label, 0, 80); err != nil {
				return err
			}
		}
		if in.ColorName != nil {
			name = *in.ColorName
		}
		if in.ColorHex != nil {
			hex = *in.ColorHex
		}
		if name, hex, err = customColor(name, hex); err != nil {
			return err
		}
		if in.Notes != nil {
			if notes, err = text("Notes", *in.Notes, 0, 2000); err != nil {
				return err
			}
		}
		if in.InitialG != nil {
			if err := grams("Weight", *in.InitialG); err != nil {
				return err
			}
			initial = *in.InitialG
		}
		if in.RemainingG != nil {
			if err := grams("Remaining weight", *in.RemainingG); err != nil {
				return err
			}
			remaining = *in.RemainingG
			now := time.Now()
			weighed = &now
		}
		if in.WeighedAt.Set {
			weighed = nil
			if !in.WeighedAt.Null {
				if in.WeighedAt.V.After(time.Now().Add(time.Minute)) {
					return invalid("A spool cannot be weighed in the future")
				}
				weighed = &in.WeighedAt.V
			}
		}
		if in.SpoolG.Set {
			spoolG = nil
			if !in.SpoolG.Null {
				if err := grams("Empty spool weight", float64(in.SpoolG.V)); err != nil {
					return err
				}
				spoolG = &in.SpoolG.V
			}
		}
		if in.Loaded != nil {
			loaded = *in.Loaded
		}
		if initial = math.Max(initial, remaining); initial == 0 {
			return invalid("Weight must be more than 0 g")
		}
		if _, err := tx.Exec(c.ctx(), `UPDATE spools SET filament_id=$1,label=$2,color_name=$3,color_hex=$4,initial_g=$5,remaining_g=$6,spool_g=$7,loaded=$8,notes=$9,weighed_at=$10,updated_at=now() WHERE id=$11`,
			filament, label, name, hex, tenth(initial), tenth(remaining), spoolG, loaded, notes, weighed, id); err != nil {
			return err
		}
		// A corrected color or filament is corrected in the print history too.
		if _, err := tx.Exec(c.ctx(), `UPDATE print_items SET filament_id=$1,label=$2,color_name=$3,color_hex=$4 WHERE spool_id=$5 AND (filament_id,label,color_name,color_hex) IS DISTINCT FROM ($1,$2,$3,$4)`,
			filament, label, name, hex, id); err != nil {
			return err
		}
		out, err = scanSpool(tx.QueryRow(c.ctx(), spoolSelect+`WHERE s.id=$1`, id))
		return err
	})
	return out, err
}

func (c *call) deleteSpool() (any, error) {
	id, err := c.id()
	if err != nil {
		return nil, err
	}
	return nil, mustAffect(c.s.db.Exec(c.ctx(), `DELETE FROM spools WHERE id=$1 AND user_id=$2`, id, c.user.ID))
}

type Weighing struct {
	GrossG float64 `json:"gross_g"` // what the scale shows, spool included
	SpoolG *int    `json:"spool_g"` // needed once if the empty spool weight is unknown
}

// weighSpool is the endpoint a connected scale would use.
func (c *call) weighSpool() (any, error) {
	id, err := c.id()
	if err != nil {
		return nil, err
	}
	var in Weighing
	if err := c.read(&in); err != nil {
		return nil, err
	}
	if err := grams("Scale weight", in.GrossG); err != nil {
		return nil, err
	}
	if in.SpoolG != nil {
		if err := grams("Empty spool weight", float64(*in.SpoolG)); err != nil {
			return nil, err
		}
	}
	sp, err := c.oneSpool(id)
	if err != nil {
		return nil, err
	}
	tare := sp.SpoolG
	if in.SpoolG != nil {
		tare = in.SpoolG
	}
	if tare == nil {
		return nil, invalid("The empty spool weight is unknown: send spool_g once")
	}
	if in.GrossG < float64(*tare) {
		return nil, invalid(fmt.Sprintf("That is less than the empty spool (%d g)", *tare))
	}
	left := tenth(in.GrossG - float64(*tare))
	if err := mustAffect(c.s.db.Exec(c.ctx(), `UPDATE spools SET remaining_g=$1, initial_g=greatest(initial_g,$1), spool_g=coalesce($2,spool_g), weighed_at=now(), updated_at=now() WHERE id=$3 AND user_id=$4`, left, in.SpoolG, id, c.user.ID)); err != nil {
		return nil, err
	}
	return c.oneSpool(id)
}

type BulkInput struct {
	IDs    []int64 `json:"ids"`
	Action string  `json:"action"`  // delete, move, load or unload
	RackID *int64  `json:"rack_id"` // for move; null takes them out of their rack
}

func (c *call) bulkSpools() (any, error) {
	var in BulkInput
	if err := c.read(&in); err != nil {
		return nil, err
	}
	slices.Sort(in.IDs)
	in.IDs = slices.Compact(in.IDs)
	if len(in.IDs) == 0 || len(in.IDs) > 5000 {
		return nil, invalid("Select 1 to 5000 spools")
	}
	return nil, c.s.tx(c.ctx(), func(tx pgx.Tx) error {
		var n int
		if err := tx.QueryRow(c.ctx(), `SELECT count(*) FROM spools WHERE user_id=$1 AND id=ANY($2)`, c.user.ID, in.IDs).Scan(&n); err != nil {
			return err
		} else if n != len(in.IDs) {
			return notFound("Some of these spools no longer exist")
		}
		run := func(q string, args ...any) error {
			_, err := tx.Exec(c.ctx(), q, append([]any{c.user.ID, in.IDs}, args...)...)
			return err
		}
		switch in.Action {
		case "delete":
			return run(`DELETE FROM spools WHERE user_id=$1 AND id=ANY($2)`)
		case "load", "unload":
			return run(`UPDATE spools SET loaded=$3, updated_at=now() WHERE user_id=$1 AND id=ANY($2)`, in.Action == "load")
		case "move":
			if err := run(`UPDATE spools SET rack_id=NULL, slot=NULL, updated_at=now() WHERE user_id=$1 AND id=ANY($2)`); err != nil || in.RackID == nil {
				return err
			}
			free, err := c.freeSlots(tx, *in.RackID)
			if err != nil {
				return err
			}
			if len(free) < len(in.IDs) {
				return conflict(fmt.Sprintf("Not enough room in this rack: %d free", len(free)))
			}
			for i, id := range in.IDs {
				if _, err := tx.Exec(c.ctx(), `UPDATE spools SET rack_id=$1, slot=$2 WHERE id=$3`, *in.RackID, free[i], id); err != nil {
					return err
				}
			}
			return nil
		}
		return invalid("Action must be delete, move, load or unload")
	})
}

// ---- racks ----

type Rack struct {
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	Rows     int    `json:"rows"`
	Cols     int    `json:"cols"`
	Hidden   []int  `json:"hidden"` // slots the real rack does not have
	Position int    `json:"position"`
}

type RackInput struct {
	Name   string `json:"name"`
	Rows   int    `json:"rows"`
	Cols   int    `json:"cols"`
	Hidden []int  `json:"hidden,omitempty"` // slots the real rack does not have, zero based, row by row from the top left
}

func (in *RackInput) validate() (err error) {
	if in.Name, err = text("Name", in.Name, 1, 60); err != nil {
		return err
	}
	if in.Rows < 1 || in.Rows > 20 || in.Cols < 1 || in.Cols > 20 {
		return invalid("A rack has 1 to 20 rows and 1 to 20 columns")
	}
	hidden := append([]int{}, in.Hidden...)
	slices.Sort(hidden)
	in.Hidden = slices.Compact(hidden)
	n := len(in.Hidden)
	if n > 0 && (in.Hidden[0] < 0 || in.Hidden[n-1] >= in.Rows*in.Cols) {
		return invalid("A hidden slot is outside the rack")
	}
	if n == in.Rows*in.Cols {
		return invalid("A rack needs at least one slot")
	}
	return nil
}

func (c *call) listRacks() (any, error) {
	rows, err := c.s.db.Query(c.ctx(), `SELECT id,name,rows,cols,hidden,position FROM racks WHERE user_id=$1 ORDER BY position,id`, c.user.ID)
	return collect(rows, err, func(r pgx.Rows) (k Rack, err error) {
		err = r.Scan(&k.ID, &k.Name, &k.Rows, &k.Cols, &k.Hidden, &k.Position)
		return
	})
}

func (c *call) createRack() (any, error) {
	var in RackInput
	if err := c.read(&in); err != nil {
		return nil, err
	}
	if err := in.validate(); err != nil {
		return nil, err
	}
	k := Rack{Name: in.Name, Rows: in.Rows, Cols: in.Cols, Hidden: in.Hidden}
	err := c.s.db.QueryRow(c.ctx(), `INSERT INTO racks(user_id,name,rows,cols,hidden,position) SELECT $1,$2,$3,$4,$5,coalesce(max(position)+1,0) FROM racks WHERE user_id=$1 HAVING count(*)<200 RETURNING id,position`,
		c.user.ID, in.Name, in.Rows, in.Cols, in.Hidden).Scan(&k.ID, &k.Position)
	return k, err
}

// lockRack also proves the rack belongs to the caller.
func (c *call) lockRack(tx pgx.Tx, id int64) (k Rack, err error) {
	err = tx.QueryRow(c.ctx(), `SELECT id,name,rows,cols,hidden,position FROM racks WHERE id=$1 AND user_id=$2 FOR UPDATE`, id, c.user.ID).Scan(&k.ID, &k.Name, &k.Rows, &k.Cols, &k.Hidden, &k.Position)
	if errors.Is(err, pgx.ErrNoRows) {
		err = notFound("This rack does not exist")
	}
	return
}

func takenSlots(ctx context.Context, tx pgx.Tx, rack int64) (map[int]int64, error) {
	rows, err := tx.Query(ctx, `SELECT slot,id FROM spools WHERE rack_id=$1`, rack)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	taken := map[int]int64{}
	for rows.Next() {
		var slot int
		var id int64
		if err := rows.Scan(&slot, &id); err != nil {
			return nil, err
		}
		taken[slot] = id
	}
	return taken, rows.Err()
}

func (c *call) freeSlots(tx pgx.Tx, rack int64) ([]int, error) {
	k, err := c.lockRack(tx, rack)
	if err != nil {
		return nil, err
	}
	taken, err := takenSlots(c.ctx(), tx, rack)
	if err != nil {
		return nil, err
	}
	free := []int{}
	for i := range k.Rows * k.Cols {
		if _, ok := taken[i]; !ok && !slices.Contains(k.Hidden, i) {
			free = append(free, i)
		}
	}
	return free, nil
}

// updateRack keeps every spool at the same row and column when it still fits,
// and moves the others to the first free slots.
func (c *call) updateRack() (any, error) {
	id, err := c.id()
	if err != nil {
		return nil, err
	}
	var in RackInput
	if err := c.read(&in); err != nil {
		return nil, err
	}
	if err := in.validate(); err != nil {
		return nil, err
	}
	var k Rack
	err = c.s.tx(c.ctx(), func(tx pgx.Tx) (err error) {
		if k, err = c.lockRack(tx, id); err != nil {
			return err
		}
		if k.Rows != in.Rows || k.Cols != in.Cols || !slices.Equal(k.Hidden, in.Hidden) {
			taken, err := takenSlots(c.ctx(), tx, id)
			if err != nil {
				return err
			}
			if len(taken) > in.Rows*in.Cols-len(in.Hidden) {
				return conflict(fmt.Sprintf("This rack holds %d spools. Take some out before making it smaller", len(taken)))
			}
			placed, homeless := map[int]int64{}, []int64{}
			for old := range k.Rows * k.Cols {
				spool, ok := taken[old]
				if !ok {
					continue
				}
				if r, col := old/k.Cols, old%k.Cols; r < in.Rows && col < in.Cols && !slices.Contains(in.Hidden, r*in.Cols+col) {
					placed[r*in.Cols+col] = spool
				} else {
					homeless = append(homeless, spool)
				}
			}
			for i := 0; len(homeless) > 0; i++ {
				if _, ok := placed[i]; !ok && !slices.Contains(in.Hidden, i) {
					placed[i], homeless = homeless[0], homeless[1:]
				}
			}
			if _, err := tx.Exec(c.ctx(), `UPDATE spools SET slot=NULL WHERE rack_id=$1`, id); err != nil {
				return err
			}
			for slot, spool := range placed {
				if _, err := tx.Exec(c.ctx(), `UPDATE spools SET slot=$1 WHERE id=$2`, slot, spool); err != nil {
					return err
				}
			}
		}
		k.Name, k.Rows, k.Cols, k.Hidden = in.Name, in.Rows, in.Cols, in.Hidden
		_, err = tx.Exec(c.ctx(), `UPDATE racks SET name=$1, rows=$2, cols=$3, hidden=$4 WHERE id=$5`, k.Name, k.Rows, k.Cols, k.Hidden, id)
		return err
	})
	return k, err
}

func (c *call) deleteRack() (any, error) {
	id, err := c.id()
	if err != nil {
		return nil, err
	}
	return nil, c.s.tx(c.ctx(), func(tx pgx.Tx) error {
		if _, err := c.lockRack(tx, id); err != nil {
			return err
		}
		if _, err := tx.Exec(c.ctx(), `UPDATE spools SET rack_id=NULL, slot=NULL WHERE rack_id=$1`, id); err != nil {
			return err
		}
		_, err := tx.Exec(c.ctx(), `DELETE FROM racks WHERE id=$1`, id)
		return err
	})
}

type SlotInput struct {
	RackID *int64 `json:"rack_id"` // null takes the spool out of its rack
	Slot   *int   `json:"slot"`    // null picks the first free slot
}

// placeSpool puts a spool in a slot. If the slot is taken the two spools trade places.
func (c *call) placeSpool() (any, error) {
	id, err := c.id()
	if err != nil {
		return nil, err
	}
	var in SlotInput
	if err := c.read(&in); err != nil {
		return nil, err
	}
	changed := []int64{id}
	var out []*Spool
	err = c.s.tx(c.ctx(), func(tx pgx.Tx) error {
		var k Rack
		if in.RackID != nil {
			if k, err = c.lockRack(tx, *in.RackID); err != nil {
				return err
			}
		}
		var oldRack *int64
		var oldSlot *int
		if err := tx.QueryRow(c.ctx(), `SELECT rack_id,slot FROM spools WHERE id=$1 AND user_id=$2 FOR UPDATE`, id, c.user.ID).Scan(&oldRack, &oldSlot); err != nil {
			return err
		}
		if _, err := tx.Exec(c.ctx(), `UPDATE spools SET rack_id=NULL, slot=NULL, updated_at=now() WHERE id=$1`, id); err != nil {
			return err
		}
		if in.RackID != nil {
			slot := 0
			if in.Slot == nil {
				free, err := c.freeSlots(tx, k.ID)
				if err != nil {
					return err
				}
				if len(free) == 0 {
					return conflict("This rack is full")
				}
				slot = free[0]
			} else if slot = *in.Slot; slot < 0 || slot >= k.Rows*k.Cols || slices.Contains(k.Hidden, slot) {
				return invalid("This slot does not exist")
			}
			taken, err := takenSlots(c.ctx(), tx, k.ID)
			if err != nil {
				return err
			}
			if other, ok := taken[slot]; ok {
				if _, err := tx.Exec(c.ctx(), `UPDATE spools SET rack_id=$1, slot=$2, updated_at=now() WHERE id=$3`, oldRack, oldSlot, other); err != nil {
					return err
				}
				changed = append(changed, other)
			}
			if _, err := tx.Exec(c.ctx(), `UPDATE spools SET rack_id=$1, slot=$2 WHERE id=$3`, k.ID, slot, id); err != nil {
				return err
			}
		}
		out, err = c.spoolsByID(tx, changed)
		return err
	})
	if isUnique(err) {
		err = conflict("This slot was just taken. Try again")
	}
	return out, err
}

// ---- wishlist ----

type Wish struct {
	ID        int64       `json:"id"`
	Filament  *Filament   `json:"filament"`
	Label     string      `json:"label"`
	ColorName string      `json:"color_name"`
	Colors    []string    `json:"colors"`
	Families  []string    `json:"families"`
	LCH       catalog.LCH `json:"lch"`
	Quantity  int         `json:"quantity"`
	Priority  int         `json:"priority"` // 1 when it is wanted soon
	URL       string      `json:"url"`
	Notes     string      `json:"notes"`
	Price     *float64    `json:"price"` // for one spool, null when unknown
	CreatedAt time.Time   `json:"created_at"`
}

const wishSelect = `SELECT ` + filamentCols + `, w.id, w.label, w.color_name, w.color_hex, w.quantity, w.priority, w.url, w.notes, w.price, w.created_at
	FROM wishlist w JOIN filaments f ON f.id=w.filament_id `

func scanWish(r pgx.Row, hexOut *string) (*Wish, error) {
	var w Wish
	var hex string
	f, err := scanFilament(r, &w.ID, &w.Label, &w.ColorName, &hex, &w.Quantity, &w.Priority, &w.URL, &w.Notes, &w.Price, &w.CreatedAt)
	if err != nil {
		return nil, err
	}
	if hexOut != nil {
		*hexOut = hex
	}
	w.Filament = f
	w.ColorName, w.Colors, w.Families, w.LCH = applyColor(f, w.ColorName, hex)
	return &w, nil
}

func (c *call) listWishes() (any, error) {
	rows, err := c.s.db.Query(c.ctx(), wishSelect+`WHERE w.user_id=$1 ORDER BY w.priority DESC, w.id DESC`, c.user.ID)
	return collect(rows, err, func(r pgx.Rows) (*Wish, error) { return scanWish(r, nil) })
}

// link checks an optional web address.
func link(s string) (string, error) {
	s, err := text("Link", s, 0, 1000)
	// Anything else, such as javascript:, would run when clicked.
	if l := strings.ToLower(s); err == nil && l != "" && !strings.HasPrefix(l, "https://") && !strings.HasPrefix(l, "http://") {
		err = invalid("The link must start with https://")
	}
	return s, err
}

type WishInput struct {
	FilamentID int64    `json:"filament_id"`
	Label      string   `json:"label"`
	ColorName  string   `json:"color_name"`
	ColorHex   string   `json:"color_hex"`
	Quantity   int      `json:"quantity"` // default 1
	Priority   int      `json:"priority"`
	URL        string   `json:"url"`
	Notes      string   `json:"notes"`
	Price      *float64 `json:"price"` // for one spool
}

func (in *WishInput) validate() (err error) {
	if in.Quantity == 0 {
		in.Quantity = 1
	}
	if in.Quantity < 1 || in.Quantity > 50 {
		return invalid("Quantity must be between 1 and 50")
	}
	if in.Priority < 0 || in.Priority > 1 {
		return invalid("Priority must be 0 or 1")
	}
	if in.Price != nil {
		if *in.Price < 0 || *in.Price > 100_000 {
			return invalid("Price must be between 0 and 100000")
		}
		cents := math.Round(*in.Price*100) / 100
		in.Price = &cents
	}
	if in.Label, err = text("Name", in.Label, 0, 80); err != nil {
		return err
	}
	if in.Notes, err = text("Notes", in.Notes, 0, 2000); err != nil {
		return err
	}
	if in.URL, err = link(in.URL); err != nil {
		return err
	}
	in.ColorName, in.ColorHex, err = customColor(in.ColorName, in.ColorHex)
	return err
}

func (c *call) createWish() (any, error) {
	var in WishInput
	if err := c.read(&in); err != nil {
		return nil, err
	}
	if err := in.validate(); err != nil {
		return nil, err
	}
	if _, err := getFilament(c.ctx(), c.s.db, in.FilamentID); errors.Is(err, pgx.ErrNoRows) {
		return nil, invalid("This filament is not in the catalog")
	} else if err != nil {
		return nil, err
	}
	var id int64
	// Wishing for the same thing twice means wanting one more.
	err := c.s.db.QueryRow(c.ctx(), `UPDATE wishlist SET quantity=least(50,quantity+$1), price=coalesce($6,price) WHERE id=(SELECT id FROM wishlist WHERE user_id=$2 AND filament_id=$3 AND label=$4 AND color_hex=$5 LIMIT 1) RETURNING id`,
		in.Quantity, c.user.ID, in.FilamentID, in.Label, in.ColorHex, in.Price).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		err = c.s.db.QueryRow(c.ctx(), `INSERT INTO wishlist(user_id,filament_id,label,color_name,color_hex,quantity,priority,url,notes,price) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
			c.user.ID, in.FilamentID, in.Label, in.ColorName, in.ColorHex, in.Quantity, in.Priority, in.URL, in.Notes, in.Price).Scan(&id)
	}
	if err != nil {
		return nil, err
	}
	return scanWish(c.s.db.QueryRow(c.ctx(), wishSelect+`WHERE w.id=$1`, id), nil)
}

type WishPatch struct {
	Quantity *int         `json:"quantity"`
	Priority *int         `json:"priority"`
	URL      *string      `json:"url"`
	Notes    *string      `json:"notes"`
	Price    Opt[float64] `json:"price"` // null removes it
}

func (c *call) updateWish() (any, error) {
	id, err := c.id()
	if err != nil {
		return nil, err
	}
	var p WishPatch
	if err := c.read(&p); err != nil {
		return nil, err
	}
	w, err := scanWish(c.s.db.QueryRow(c.ctx(), wishSelect+`WHERE w.id=$1 AND w.user_id=$2`, id, c.user.ID), nil)
	if err != nil {
		return nil, err
	}
	in := WishInput{Quantity: w.Quantity, Priority: w.Priority, URL: w.URL, Notes: w.Notes, Price: w.Price}
	if p.Quantity != nil {
		if in.Quantity = *p.Quantity; in.Quantity == 0 {
			return nil, invalid("Quantity must be between 1 and 50")
		}
	}
	if p.Priority != nil {
		in.Priority = *p.Priority
	}
	if p.URL != nil {
		in.URL = *p.URL
	}
	if p.Notes != nil {
		in.Notes = *p.Notes
	}
	if p.Price.Set {
		in.Price = nil
		if !p.Price.Null {
			in.Price = &p.Price.V
		}
	}
	if err := in.validate(); err != nil {
		return nil, err
	}
	if err := mustAffect(c.s.db.Exec(c.ctx(), `UPDATE wishlist SET quantity=$1,priority=$2,url=$3,notes=$4,price=$5 WHERE id=$6 AND user_id=$7`, in.Quantity, in.Priority, in.URL, in.Notes, in.Price, id, c.user.ID)); err != nil {
		return nil, err
	}
	w.Quantity, w.Priority, w.URL, w.Notes, w.Price = in.Quantity, in.Priority, in.URL, in.Notes, in.Price
	return w, nil
}

func (c *call) deleteWish() (any, error) {
	id, err := c.id()
	if err != nil {
		return nil, err
	}
	return nil, mustAffect(c.s.db.Exec(c.ctx(), `DELETE FROM wishlist WHERE id=$1 AND user_id=$2`, id, c.user.ID))
}

type ReceiveInput struct {
	Quantity int    `json:"quantity"` // default: everything wanted
	RackID   *int64 `json:"rack_id"`
}

// receiveWish turns a wish into spools once it is bought.
func (c *call) receiveWish() (any, error) {
	id, err := c.id()
	if err != nil {
		return nil, err
	}
	var in ReceiveInput
	if err := c.read(&in); err != nil {
		return nil, err
	}
	var out []*Spool
	err = c.s.tx(c.ctx(), func(tx pgx.Tx) error {
		if _, err := tx.Exec(c.ctx(), `SELECT 1 FROM wishlist WHERE id=$1 FOR UPDATE`, id); err != nil {
			return err
		}
		var hex string
		w, err := scanWish(tx.QueryRow(c.ctx(), wishSelect+`WHERE w.id=$1 AND w.user_id=$2`, id, c.user.ID), &hex)
		if err != nil {
			return err
		}
		n := in.Quantity
		if n == 0 {
			n = w.Quantity
		}
		name := w.ColorName
		if hex == "" {
			name = ""
		}
		if out, err = c.insertSpools(tx, SpoolInput{FilamentID: w.Filament.ID, Quantity: n, Label: w.Label, ColorName: name, ColorHex: hex, RackID: in.RackID}); err != nil {
			return err
		}
		if n >= w.Quantity {
			_, err = tx.Exec(c.ctx(), `DELETE FROM wishlist WHERE id=$1`, id)
		} else {
			_, err = tx.Exec(c.ctx(), `UPDATE wishlist SET quantity=quantity-$1 WHERE id=$2`, n, id)
		}
		return err
	})
	return out, err
}
