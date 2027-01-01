package server

import (
	"encoding/base64"
	"fmt"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
	"rsc.io/qr"
)

// A spool has a code of its own for its printed label. Unlike its id, it is part
// of the export, so labels still work after an import. It is not a secret: a
// scan only opens the app, which shows the spool to its owner.
var spoolCodeRe = regexp.MustCompile(`^[0-9A-Za-z]{8}$`)

func newSpoolCode() string {
	return strings.NewReplacer("+", "x", "/", "y").Replace(base64.StdEncoding.EncodeToString(randomBytes(6)))
}

type LabelInput struct {
	IDs []int64 `json:"ids"`
}

type Label struct {
	SpoolID int64  `json:"spool_id"`
	URL     string `json:"url"`     // what the QR code contains
	QRSize  int    `json:"qr_size"` // modules on each side, without a margin
	QRPath  string `json:"qr_path"` // SVG path, one unit per module
}

// qrPath draws a QR code as one SVG path, a rectangle for each run of dark modules.
func qrPath(text string) (int, string, error) {
	code, err := qr.Encode(text, qr.M)
	if err != nil {
		return 0, "", err
	}
	var path strings.Builder
	for y := range code.Size {
		for x := 0; x < code.Size; x++ {
			from := x
			for x < code.Size && code.Black(x, y) {
				x++
			}
			if n := x - from; n > 0 {
				fmt.Fprintf(&path, "M%d %dh%dv1h-%dz", from, y, n, n)
			}
		}
	}
	return code.Size, path.String(), nil
}

func (c *call) spoolLabels() (any, error) {
	var in LabelInput
	if err := c.read(&in); err != nil {
		return nil, err
	}
	if len(in.IDs) == 0 || len(in.IDs) > 1000 {
		return nil, invalid("Select 1 to 1000 spools")
	}
	base := c.s.setting(c.ctx(), "base_url")
	rows, err := c.s.db.Query(c.ctx(), `SELECT id,code FROM spools WHERE user_id=$1 AND id=ANY($2) ORDER BY array_position($2::bigint[], id)`, c.user.ID, in.IDs)
	return collect(rows, err, func(r pgx.Rows) (l Label, err error) {
		var code string
		if err = r.Scan(&l.SpoolID, &code); err != nil {
			return
		}
		l.URL = base + "/q/" + code
		l.QRSize, l.QRPath, err = qrPath(l.URL)
		return
	})
}
