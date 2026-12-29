package server

import (
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type Share struct {
	ID         int64      `json:"id"`
	Title      string     `json:"title"`
	Note       string     `json:"note"`
	ShowWeight bool       `json:"show_weight"`
	URL        string     `json:"url"`
	Count      int        `json:"count"`
	ExpiresAt  *time.Time `json:"expires_at"`
	CreatedAt  time.Time  `json:"created_at"`
}

type ShareInput struct {
	Title      string  `json:"title"`
	Note       string  `json:"note"`
	SpoolIDs   []int64 `json:"spool_ids"` // their order gives the numbers shown to the reader
	ShowWeight bool    `json:"show_weight"`
	Days       int     `json:"days"` // 0 keeps the link until it is deleted
}

const shareSelect = `SELECT h.id, h.title, h.note, h.show_weight, h.token, h.expires_at, h.created_at,
	(SELECT count(*) FROM share_spools x WHERE x.share_id=h.id) FROM shares h `

func scanShare(r pgx.Row, base string) (sh Share, err error) {
	var token string
	err = r.Scan(&sh.ID, &sh.Title, &sh.Note, &sh.ShowWeight, &token, &sh.ExpiresAt, &sh.CreatedAt, &sh.Count)
	sh.URL = base + "/s/" + token
	return
}

func (c *call) listShares() (any, error) {
	base := c.s.setting(c.ctx(), "base_url")
	rows, err := c.s.db.Query(c.ctx(), shareSelect+`WHERE h.user_id=$1 AND (h.expires_at IS NULL OR h.expires_at>now()) ORDER BY h.id DESC`, c.user.ID)
	return collect(rows, err, func(r pgx.Rows) (Share, error) { return scanShare(r, base) })
}

func (c *call) createShare() (any, error) {
	var in ShareInput
	if err := c.read(&in); err != nil {
		return nil, err
	}
	var err error
	if in.Title, err = text("Title", in.Title, 1, 80); err != nil {
		return nil, err
	}
	if in.Note, err = text("Note", in.Note, 0, 500); err != nil {
		return nil, err
	}
	if in.Days < 0 || in.Days > 365 {
		return nil, invalid("A link can last up to 365 days")
	}
	if len(in.SpoolIDs) == 0 || len(in.SpoolIDs) > 5000 {
		return nil, invalid("Select 1 to 5000 spools")
	}
	var expires *time.Time
	if in.Days > 0 {
		t := time.Now().AddDate(0, 0, in.Days)
		expires = &t
	}
	var id int64
	err = c.s.tx(c.ctx(), func(tx pgx.Tx) error {
		if _, err := tx.Exec(c.ctx(), `DELETE FROM shares WHERE user_id=$1 AND expires_at<=now()`, c.user.ID); err != nil {
			return err
		}
		if err := tx.QueryRow(c.ctx(), `INSERT INTO shares(user_id,token,title,note,show_weight,expires_at) VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
			c.user.ID, randomToken(12), in.Title, in.Note, in.ShowWeight, expires).Scan(&id); err != nil {
			return err
		}
		// Joining on user_id is what keeps other people's spools out.
		res, err := tx.Exec(c.ctx(), `INSERT INTO share_spools(share_id,spool_id,number)
			SELECT $1, s.id, min(x.n) FROM unnest($2::bigint[]) WITH ORDINALITY x(id,n) JOIN spools s ON s.id=x.id AND s.user_id=$3 GROUP BY s.id`, id, in.SpoolIDs, c.user.ID)
		if err == nil && res.RowsAffected() != int64(len(in.SpoolIDs)) {
			err = notFound("Some of these spools no longer exist")
		}
		return err
	})
	if err != nil {
		return nil, err
	}
	return scanShare(c.s.db.QueryRow(c.ctx(), shareSelect+`WHERE h.id=$1`, id), c.s.setting(c.ctx(), "base_url"))
}

func (c *call) deleteShare() (any, error) {
	id, err := c.id()
	if err != nil {
		return nil, err
	}
	return nil, mustAffect(c.s.db.Exec(c.ctx(), `DELETE FROM shares WHERE id=$1 AND user_id=$2`, id, c.user.ID))
}

// PublicShare is all a visitor sees: no owner, no notes, no internal ids.
type PublicShare struct {
	Title string       `json:"title"`
	Note  string       `json:"note"`
	Items []PublicItem `json:"items"`
}

type PublicItem struct {
	Number     int      `json:"number"`
	Brand      string   `json:"brand"`
	Material   string   `json:"material"`
	Type       string   `json:"type"`
	ColorName  string   `json:"color_name"`
	Colors     []string `json:"colors"`
	Finishes   []string `json:"finishes"`
	Families   []string `json:"families"`
	RemainingG *float64 `json:"remaining_g,omitempty"`
	InitialG   *float64 `json:"initial_g,omitempty"`
}

var shareTokenRe = regexp.MustCompile(`^[0-9a-f]{24}$`)

const shareAlive = `h.token=$1 AND (h.expires_at IS NULL OR h.expires_at>now()) AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id=h.user_id AND u.disabled)`

func (c *call) viewShare() (any, error) {
	token := c.r.PathValue("token")
	gone := notFound("This link has expired or was removed")
	if !shareTokenRe.MatchString(token) {
		return nil, gone
	}
	var out PublicShare
	var id int64
	var weight bool
	if err := c.s.db.QueryRow(c.ctx(), `SELECT h.id,h.title,h.note,h.show_weight FROM shares h WHERE `+shareAlive, token).Scan(&id, &out.Title, &out.Note, &weight); err != nil {
		if err == pgx.ErrNoRows {
			return nil, gone
		}
		return nil, err
	}
	rows, err := c.s.db.Query(c.ctx(), strings.Replace(spoolSelect, "FROM spools s", ", x.number FROM share_spools x JOIN spools s ON s.id=x.spool_id", 1)+`WHERE x.share_id=$1 ORDER BY x.number`, id)
	out.Items, err = collect(rows, err, func(r pgx.Rows) (PublicItem, error) {
		var n int
		sp, err := scanSpool(rowWith{r, &n})
		if err != nil {
			return PublicItem{}, err
		}
		it := PublicItem{Number: n, Brand: sp.Filament.Brand, Material: sp.Filament.Material, Type: sp.Filament.Type, ColorName: sp.ColorName,
			Colors: sp.Colors, Finishes: sp.Filament.Finishes, Families: sp.Families}
		if sp.Label != "" {
			it.Type = sp.Label
		}
		if weight {
			it.RemainingG, it.InitialG = &sp.RemainingG, &sp.InitialG
		}
		return it, nil
	})
	return out, err
}

// rowWith scans one more trailing column than the wrapped scanner knows about.
type rowWith struct {
	pgx.Row
	extra any
}

func (r rowWith) Scan(dest ...any) error { return r.Row.Scan(append(dest, r.extra)...) }

// sharePreview gives chat apps a title and summary for a share link.
func (s *Server) sharePreview(c *call, token string) (title, desc string) {
	if !shareTokenRe.MatchString(token) {
		return "", ""
	}
	var n int
	if s.db.QueryRow(c.ctx(), `SELECT h.title,(SELECT count(*) FROM share_spools x WHERE x.share_id=h.id) FROM shares h WHERE `+shareAlive, token).Scan(&title, &n) != nil {
		return "", ""
	}
	return title, fmt.Sprintf("%d filament spools", n)
}
