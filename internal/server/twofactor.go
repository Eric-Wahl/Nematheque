package server

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"rsc.io/qr"
)

// Two-factor sign-in with any authenticator app: TOTP, RFC 6238, with the
// settings every app supports (SHA-1, 6 digits, 30 seconds).

const (
	totpPeriod    = 30
	recoveryCount = 10
	recoveryChars = 16 // 80 bits, so a plain hash is enough to store them
)

var base32Plain = base32.StdEncoding.WithPadding(base32.NoPadding)

func totpCode(secret []byte, step int64) string {
	mac := hmac.New(sha1.New, secret)
	binary.Write(mac, binary.BigEndian, step)
	h := mac.Sum(nil)
	at := h[len(h)-1] & 15
	return fmt.Sprintf("%06d", (binary.BigEndian.Uint32(h[at:])&0x7fffffff)%1_000_000)
}

// totpStep returns the time step a code belongs to, or 0. One step on each side
// is accepted for clocks that are a little off.
func totpStep(secret []byte, code string, now time.Time) int64 {
	found := int64(0)
	for d := int64(-1); d <= 1; d++ {
		step := now.Unix()/totpPeriod + d
		if subtle.ConstantTimeCompare([]byte(totpCode(secret, step)), []byte(code)) == 1 {
			found = step
		}
	}
	return found
}

// ---- storage ----

// newVault prepares the encryption of the secrets. Without a key, 2FA is not offered.
func newVault(key string) (cipher.AEAD, error) {
	if key == "" {
		return nil, nil
	}
	if len(key) < 32 {
		return nil, errors.New("NEMATHEQUE_SECRET_KEY is too short: use openssl rand -hex 32")
	}
	k := sha256.Sum256([]byte("nematheque 2fa " + key))
	block, err := aes.NewCipher(k[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// A secret is tied to its user: copied to another row, it no longer opens.
func owner(id int64) []byte { return fmt.Appendf(nil, "user %d", id) }

func (s *Server) seal(id int64, secret []byte) []byte {
	nonce := randomBytes(s.vault.NonceSize())
	return s.vault.Seal(nonce, nonce, secret, owner(id))
}

var errVault = &apiError{http.StatusServiceUnavailable, "The server can no longer read your 2FA secret. Use a recovery code, or ask an admin to turn 2FA off"}

func (s *Server) unseal(id int64, box []byte) ([]byte, error) {
	if s.vault == nil || len(box) < s.vault.NonceSize() {
		return nil, errVault
	}
	n := s.vault.NonceSize()
	secret, err := s.vault.Open(nil, box[:n], box[n:], owner(id))
	if err != nil {
		return nil, errVault
	}
	return secret, nil
}

func cleanCode(code string) string {
	return strings.Map(func(r rune) rune {
		if r >= '0' && r <= '9' || r >= 'a' && r <= 'z' {
			return r
		}
		return -1
	}, strings.ToLower(code))
}

var errWrongCode = invalid("Wrong code. Codes work once, so wait for the next one if you just used it")

// checkSecondFactor accepts a code of the app or a recovery code, and uses it up.
func (c *call) checkSecondFactor(id int64, code string) error {
	if len(code) > 100 {
		return errWrongCode
	}
	// Per account: changing address does not give more guesses.
	if !c.s.limiter.take(fmt.Sprintf("2fa:%d", id), 5) {
		return errTooMany
	}
	if code = cleanCode(code); len(code) == recoveryChars {
		res, err := c.s.db.Exec(c.ctx(), `DELETE FROM recovery_codes WHERE user_id=$1 AND code_hash=$2`, id, hashToken(code))
		if err != nil {
			return err
		}
		if res.RowsAffected() == 1 {
			return nil
		}
		return errWrongCode
	}
	var box []byte
	if err := c.s.db.QueryRow(c.ctx(), `SELECT totp_secret FROM users WHERE id=$1 AND totp_secret IS NOT NULL`, id).Scan(&box); err != nil {
		return err
	}
	secret, err := c.s.unseal(id, box)
	if err != nil {
		return err
	}
	step := totpStep(secret, code, time.Now())
	if step == 0 {
		return errWrongCode
	}
	// The condition makes two requests with the same code race for a single use.
	res, err := c.s.db.Exec(c.ctx(), `UPDATE users SET totp_step=$1 WHERE id=$2 AND totp_secret=$3 AND totp_step<$1`, step, id, box)
	if err != nil {
		return err
	}
	if res.RowsAffected() == 0 {
		return errWrongCode
	}
	return nil
}

func newRecoveryCodes(ctx context.Context, tx pgx.Tx, id int64) ([]string, error) {
	if _, err := tx.Exec(ctx, `DELETE FROM recovery_codes WHERE user_id=$1`, id); err != nil {
		return nil, err
	}
	out := []string{}
	for range recoveryCount {
		code := strings.ToLower(base32Plain.EncodeToString(randomBytes(recoveryChars * 5 / 8)))
		if _, err := tx.Exec(ctx, `INSERT INTO recovery_codes(user_id,code_hash) VALUES($1,$2)`, id, hashToken(code)); err != nil {
			return nil, err
		}
		out = append(out, code[:4]+"-"+code[4:8]+"-"+code[8:12]+"-"+code[12:])
	}
	return out, nil
}

func removeTwoFactor(ctx context.Context, tx pgx.Tx, id int64) error {
	if _, err := tx.Exec(ctx, `UPDATE users SET totp_secret=NULL, totp_pending=NULL, totp_step=0 WHERE id=$1`, id); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `DELETE FROM recovery_codes WHERE user_id=$1`, id)
	return err
}

// DisableTwoFactor is the way back in for an admin without phone and recovery codes.
func DisableTwoFactor(ctx context.Context, db *pgxpool.Pool, username string) error {
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		var id int64
		err := tx.QueryRow(ctx, `SELECT id FROM users WHERE lower(username)=lower($1)`, username).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("no user named %q", username)
		} else if err != nil {
			return err
		}
		return removeTwoFactor(ctx, tx, id)
	})
}

func (s *Server) warnWithoutKey(ctx context.Context) {
	var n int
	if s.vault == nil && s.db.QueryRow(ctx, `SELECT count(*) FROM users WHERE totp_secret IS NOT NULL`).Scan(&n) == nil && n > 0 {
		log.Printf("warning: %d users have 2FA on but NEMATHEQUE_SECRET_KEY is not set, so only their recovery codes work", n)
	}
}

// ---- endpoints ----

type TwoFactor struct {
	Available     bool `json:"available"` // false when the server has no NEMATHEQUE_SECRET_KEY
	Enabled       bool `json:"enabled"`
	RecoveryCodes int  `json:"recovery_codes"` // how many are left
}

type PasswordInput struct {
	Password string `json:"password"`
}

type CodeInput struct {
	Code string `json:"code"`
}

type SecondFactorInput struct {
	Password string `json:"password"`
	Code     string `json:"code"` // from the app, or a recovery code
}

type TwoFactorSetup struct {
	Secret string `json:"secret"` // to type by hand
	URI    string `json:"uri"`    // opens an authenticator app on a phone
	QRSize int    `json:"qr_size"`
	QRPath string `json:"qr_path"` // SVG path of the dark squares, in a qr_size square
}

type RecoveryCodes struct {
	Codes []string `json:"codes"` // only returned once
}

func (c *call) twoFactor() (any, error) {
	out := TwoFactor{Available: c.s.vault != nil, Enabled: c.user.TwoFactor}
	err := c.s.db.QueryRow(c.ctx(), `SELECT count(*) FROM recovery_codes WHERE user_id=$1`, c.user.ID).Scan(&out.RecoveryCodes)
	return out, err
}

func (c *call) setupTwoFactor() (any, error) {
	var in PasswordInput
	if err := c.read(&in); err != nil {
		return nil, err
	}
	if c.s.vault == nil {
		return nil, conflict("2FA is not available: this server has no NEMATHEQUE_SECRET_KEY")
	}
	if err := c.confirmPassword(in.Password); err != nil {
		return nil, err
	}
	secret := randomBytes(20)
	res, err := c.s.db.Exec(c.ctx(), `UPDATE users SET totp_pending=$1 WHERE id=$2 AND totp_secret IS NULL`, c.s.seal(c.user.ID, secret), c.user.ID)
	if err != nil {
		return nil, err
	}
	if res.RowsAffected() == 0 {
		return nil, conflict("2FA is already on")
	}
	key := base32Plain.EncodeToString(secret)
	uri := "otpauth://totp/Nematheque:" + url.PathEscape(c.user.Username) + "?secret=" + key + "&issuer=Nematheque"
	code, err := qr.Encode(uri, qr.M)
	if err != nil {
		return nil, err
	}
	var path strings.Builder
	for y := range code.Size {
		for x := range code.Size {
			if code.Black(x, y) {
				fmt.Fprintf(&path, "M%d %dh1v1h-1z", x, y)
			}
		}
	}
	return TwoFactorSetup{key, uri, code.Size, path.String()}, nil
}

// enableTwoFactor only turns it on once a code proves that the app works.
func (c *call) enableTwoFactor() (any, error) {
	var in CodeInput
	if err := c.read(&in); err != nil {
		return nil, err
	}
	if !c.s.limiter.take(fmt.Sprintf("2fa setup:%d", c.user.ID), 20) {
		return nil, errTooMany
	}
	var box []byte
	if err := c.s.db.QueryRow(c.ctx(), `SELECT totp_pending FROM users WHERE id=$1`, c.user.ID).Scan(&box); err != nil {
		return nil, err
	}
	if box == nil {
		return nil, conflict("Start the 2FA setup again")
	}
	secret, err := c.s.unseal(c.user.ID, box)
	if err != nil {
		return nil, conflict("Start the 2FA setup again")
	}
	step := totpStep(secret, cleanCode(in.Code), time.Now())
	if step == 0 {
		return nil, invalid("Wrong code. Check that the clock of your phone is set automatically")
	}
	var out RecoveryCodes
	err = c.s.tx(c.ctx(), func(tx pgx.Tx) error {
		res, err := tx.Exec(c.ctx(), `UPDATE users SET totp_secret=totp_pending, totp_pending=NULL, totp_step=$1 WHERE id=$2 AND totp_pending=$3 AND totp_secret IS NULL`, step, c.user.ID, box)
		if err != nil {
			return err
		}
		if res.RowsAffected() == 0 {
			return conflict("Start the 2FA setup again")
		}
		if out.Codes, err = newRecoveryCodes(c.ctx(), tx, c.user.ID); err != nil {
			return err
		}
		// Devices that signed in with the password alone have to sign in again.
		_, err = tx.Exec(c.ctx(), `DELETE FROM sessions WHERE user_id=$1`, c.user.ID)
		return err
	})
	if err != nil {
		return nil, err
	}
	return out, c.startSession(c.user.ID)
}

func (c *call) confirmBoth() error {
	var in SecondFactorInput
	if err := c.read(&in); err != nil {
		return err
	}
	if !c.user.TwoFactor {
		return conflict("2FA is off")
	}
	if err := c.confirmPassword(in.Password); err != nil {
		return err
	}
	return c.checkSecondFactor(c.user.ID, in.Code)
}

func (c *call) disableTwoFactor() (any, error) {
	if err := c.confirmBoth(); err != nil {
		return nil, err
	}
	return nil, c.s.tx(c.ctx(), func(tx pgx.Tx) error { return removeTwoFactor(c.ctx(), tx, c.user.ID) })
}

func (c *call) renewRecoveryCodes() (any, error) {
	if err := c.confirmBoth(); err != nil {
		return nil, err
	}
	var out RecoveryCodes
	err := c.s.tx(c.ctx(), func(tx pgx.Tx) (err error) {
		out.Codes, err = newRecoveryCodes(c.ctx(), tx, c.user.ID)
		return err
	})
	return out, err
}
