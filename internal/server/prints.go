package server

import (
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Print is one entry of the print history, kept only for users who turned it on.
type Print struct {
	ID          int64         `json:"id"`
	Title       string        `json:"title"`
	Description string        `json:"description"`
	URL         string        `json:"url"` // page of the model
	Failed      bool          `json:"failed"`
	PrintedAt   time.Time     `json:"printed_at"`
	CreatedAt   time.Time     `json:"created_at"` // when it was logged, and taken from the spools
	Spools      []PrintedFrom `json:"spools"`
}

// PrintedFrom keeps its own copy of the filament, so that a deleted spool stays in the history.
type PrintedFrom struct {
	ID        int64    `json:"id"`
	SpoolID   *int64   `json:"spool_id"` // null once the spool is deleted
	Name      string   `json:"name"`
	Brand     string   `json:"brand"`
	ColorName string   `json:"color_name"`
	Colors    []string `json:"colors"`
	Finishes  []string `json:"finishes"`
	Grams     float64  `json:"grams"`
	TakenG    float64  `json:"taken_g"` // what the spool lost: less than grams when it ran out
}

// PrintDetails is everything about a print except its weight. All of it is optional.
type PrintDetails struct {
	Title       *string    `json:"title"`
	Description *string    `json:"description"`
	URL         *string    `json:"url"` // page of the model
	Failed      *bool      `json:"failed"`
	PrintedAt   *time.Time `json:"printed_at"` // default: now
}

// apply checks the fields that were sent and copies them to p.
func (in *PrintDetails) apply(p *Print) (err error) {
	if in.Title != nil {
		if p.Title, err = text("Title", *in.Title, 0, 120); err != nil {
			return err
		}
	}
	if in.Description != nil {
		if p.Description, err = text("Description", *in.Description, 0, 4000); err != nil {
			return err
		}
	}
	if in.URL != nil {
		if p.URL, err = link(*in.URL); err != nil {
			return err
		}
	}
	if in.Failed != nil {
		p.Failed = *in.Failed
	}
	if in.PrintedAt != nil {
		p.PrintedAt = *in.PrintedAt
		// One day of margin for time zones.
		if p.PrintedAt.Year() < 2000 || p.PrintedAt.After(time.Now().Add(24*time.Hour)) {
			return invalid("The date of a print cannot be in the future, or before 2000")
		}
	}
	return nil
}

// printGrams checks the weight of a print on one spool.
func printGrams(g float64) (float64, error) {
	if err := grams("Print weight", g); err != nil {
		return 0, err
	}
	if g = tenth(g); g == 0 {
		return 0, invalid("Print weight must be more than 0 g")
	}
	return g, nil
}

// take replaces what a print took from a spool, had, with want. It returns what really
// left the spool: estimates drift, so going past the end empties it.
func (c *call) take(tx pgx.Tx, spool int64, had, want float64) (float64, error) {
	var remaining float64
	if err := tx.QueryRow(c.ctx(), `SELECT remaining_g FROM spools WHERE id=$1 AND user_id=$2 FOR UPDATE`, spool, c.user.ID).Scan(&remaining); err != nil {
		return 0, err
	}
	taken := math.Min(tenth(remaining+had), want)
	left := tenth(remaining + had - taken)
	_, err := tx.Exec(c.ctx(), `UPDATE spools SET remaining_g=$1, initial_g=greatest(initial_g,$1), updated_at=now() WHERE id=$2`, left, spool)
	return taken, err
}

type PrintItem struct {
	SpoolID int64   `json:"spool_id"`
	Grams   float64 `json:"grams"`
}

type PrintInput struct {
	Items []PrintItem `json:"items"` // one entry per spool used by the print
	PrintDetails
}

// logPrint deducts a finished print, and keeps it for users with a print history.
func (c *call) logPrint() (any, error) {
	var in PrintInput
	if err := c.read(&in); err != nil {
		return nil, err
	}
	if len(in.Items) == 0 || len(in.Items) > 32 {
		return nil, invalid("Give 1 to 32 spools")
	}
	p := Print{PrintedAt: time.Now()}
	if err := in.apply(&p); err != nil {
		return nil, err
	}
	// A fixed order keeps two prints logged at once from blocking each other.
	slices.SortFunc(in.Items, func(a, b PrintItem) int { return int(a.SpoolID - b.SpoolID) })
	var out []*Spool
	err := c.s.tx(c.ctx(), func(tx pgx.Tx) (err error) {
		if c.user.PrintHistory {
			if err := tx.QueryRow(c.ctx(), `INSERT INTO prints(user_id,title,description,url,failed,printed_at) VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
				c.user.ID, p.Title, p.Description, p.URL, p.Failed, p.PrintedAt).Scan(&p.ID); err != nil {
				return err
			}
		}
		ids := []int64{}
		for _, it := range in.Items {
			g, err := printGrams(it.Grams)
			if err != nil {
				return err
			}
			taken, err := c.take(tx, it.SpoolID, 0, g)
			if err != nil {
				return err
			}
			if _, err := tx.Exec(c.ctx(), `UPDATE spools SET last_used_at=now() WHERE id=$1`, it.SpoolID); err != nil {
				return err
			}
			if p.ID != 0 {
				if _, err := tx.Exec(c.ctx(), `INSERT INTO print_items(print_id,spool_id,filament_id,label,color_name,color_hex,grams,taken_g)
					SELECT $1,id,filament_id,label,color_name,color_hex,$3,$4 FROM spools WHERE id=$2`, p.ID, it.SpoolID, g, taken); err != nil {
					return err
				}
			}
			ids = append(ids, it.SpoolID)
		}
		out, err = c.spoolsByID(tx, ids)
		return err
	})
	if err == nil && p.ID != 0 {
		c.w.Header().Set("Location", "/api/v1/prints/"+strconv.FormatInt(p.ID, 10))
	}
	return out, err
}

// printsWhere reads prints, newest first. id 0 means all of them.
func (c *call) printsWhere(db querier, id int64) ([]*Print, error) {
	rows, err := db.Query(c.ctx(), `SELECT id,title,description,url,failed,printed_at,created_at FROM prints
		WHERE user_id=$1 AND ($2=0 OR id=$2) ORDER BY printed_at DESC, id DESC`, c.user.ID, id)
	byID := map[int64]*Print{}
	list, err := collect(rows, err, func(r pgx.Rows) (*Print, error) {
		p := &Print{Spools: []PrintedFrom{}}
		err := r.Scan(&p.ID, &p.Title, &p.Description, &p.URL, &p.Failed, &p.PrintedAt, &p.CreatedAt)
		byID[p.ID] = p
		return p, err
	})
	if err != nil {
		return nil, err
	}
	rows, err = db.Query(c.ctx(), `SELECT i.print_id,i.id,i.spool_id,i.label,i.color_name,i.color_hex,i.grams,i.taken_g,f.brand,f.type,f.name,f.colors,f.finishes
		FROM print_items i JOIN prints p ON p.id=i.print_id JOIN filaments f ON f.id=i.filament_id
		WHERE p.user_id=$1 AND ($2=0 OR p.id=$2) ORDER BY i.id`, c.user.ID, id)
	_, err = collect(rows, err, func(r pgx.Rows) (x struct{}, err error) {
		var print int64
		var it PrintedFrom
		var hex, typ, name string
		if err = r.Scan(&print, &it.ID, &it.SpoolID, &it.Name, &it.ColorName, &hex, &it.Grams, &it.TakenG, &it.Brand, &typ, &name, &it.Colors, &it.Finishes); err != nil {
			return
		}
		if it.Name == "" {
			it.Name = typ
		}
		if it.ColorName == "" {
			it.ColorName = name
		}
		if hex != "" {
			it.Colors = []string{hex}
		}
		if it.Finishes == nil {
			it.Finishes = []string{}
		}
		if p := byID[print]; p != nil {
			p.Spools = append(p.Spools, it)
		}
		return
	})
	return list, err
}

func (c *call) onePrint(db querier, id int64) (*Print, error) {
	list, err := c.printsWhere(db, id)
	if err != nil {
		return nil, err
	}
	if len(list) == 0 {
		return nil, pgx.ErrNoRows
	}
	return list[0], nil
}

func (c *call) listPrints() (any, error) { return c.printsWhere(c.s.db, 0) }

func (c *call) getPrint() (any, error) {
	id, err := c.id()
	if err != nil {
		return nil, err
	}
	return c.onePrint(c.s.db, id)
}

type PrintItemPatch struct {
	ID          int64   `json:"id"` // of the entry in spools, not of the spool
	Grams       float64 `json:"grams"`
	UpdateSpool bool    `json:"update_spool"` // also correct what is left on the spool, by the difference
}

type PrintPatch struct {
	PrintDetails
	Items []PrintItemPatch `json:"items"` // only the weights that change
}

type PrintChange struct {
	Print  *Print   `json:"print"`
	Spools []*Spool `json:"spools"` // the spools that were corrected
}

// lockPrint holds a print of this user until the end of the transaction.
func (c *call) lockPrint(tx pgx.Tx, id int64) (*Print, error) {
	if err := tx.QueryRow(c.ctx(), `SELECT id FROM prints WHERE id=$1 AND user_id=$2 FOR UPDATE`, id, c.user.ID).Scan(&id); err != nil {
		return nil, err
	}
	p, err := c.onePrint(tx, id)
	if err == nil {
		// Spools are always locked in the same order.
		of := func(s PrintedFrom) int64 {
			if s.SpoolID == nil {
				return 0
			}
			return *s.SpoolID
		}
		slices.SortStableFunc(p.Spools, func(a, b PrintedFrom) int { return int(of(a) - of(b)) })
	}
	return p, err
}

func (c *call) updatePrint() (any, error) {
	id, err := c.id()
	if err != nil {
		return nil, err
	}
	var in PrintPatch
	if err := c.read(&in); err != nil {
		return nil, err
	}
	var out PrintChange
	err = c.s.tx(c.ctx(), func(tx pgx.Tx) error {
		p, err := c.lockPrint(tx, id)
		if err != nil {
			return err
		}
		if err := in.apply(p); err != nil {
			return err
		}
		if _, err := tx.Exec(c.ctx(), `UPDATE prints SET title=$1,description=$2,url=$3,failed=$4,printed_at=$5 WHERE id=$6`, p.Title, p.Description, p.URL, p.Failed, p.PrintedAt, id); err != nil {
			return err
		}
		change := map[int64]PrintItemPatch{}
		for _, it := range in.Items {
			if !slices.ContainsFunc(p.Spools, func(s PrintedFrom) bool { return s.ID == it.ID }) {
				return invalid("This print has no such spool")
			}
			change[it.ID] = it
		}
		spools := []int64{}
		for _, s := range p.Spools {
			it, ok := change[s.ID]
			if !ok {
				continue
			}
			g, err := printGrams(it.Grams)
			if err != nil {
				return err
			}
			taken := s.TakenG
			if it.UpdateSpool && s.SpoolID != nil {
				if taken, err = c.take(tx, *s.SpoolID, taken, g); err != nil {
					return err
				}
				spools = append(spools, *s.SpoolID)
			}
			if _, err := tx.Exec(c.ctx(), `UPDATE print_items SET grams=$1, taken_g=$2 WHERE id=$3`, g, taken, s.ID); err != nil {
				return err
			}
		}
		if out.Print, err = c.onePrint(tx, id); err != nil {
			return err
		}
		out.Spools, err = c.spoolsByID(tx, spools)
		return err
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// deletePrint can give the filament back, for a print logged by mistake.
func (c *call) deletePrint() (any, error) {
	id, err := c.id()
	if err != nil {
		return nil, err
	}
	back := c.r.URL.Query().Get("give_back")
	wanted := map[string]bool{}
	for _, s := range strings.Split(back, ",") {
		if s != "" && s != "all" {
			if _, err := strconv.ParseInt(s, 10, 64); err != nil {
				return nil, invalid("give_back must be all, or ids separated by commas")
			}
			wanted[s] = true
		}
	}
	var out []*Spool
	err = c.s.tx(c.ctx(), func(tx pgx.Tx) error {
		p, err := c.lockPrint(tx, id)
		if err != nil {
			return err
		}
		spools := []int64{}
		for _, s := range p.Spools {
			if s.SpoolID == nil || (back != "all" && !wanted[strconv.FormatInt(s.ID, 10)]) {
				continue
			}
			if _, err := c.take(tx, *s.SpoolID, s.TakenG, 0); err != nil {
				return err
			}
			spools = append(spools, *s.SpoolID)
		}
		if _, err := tx.Exec(c.ctx(), `DELETE FROM prints WHERE id=$1`, id); err != nil {
			return err
		}
		out, err = c.spoolsByID(tx, spools)
		return err
	})
	return out, err
}
