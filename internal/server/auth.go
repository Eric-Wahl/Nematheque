package server

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/argon2"
)

const (
	cookieName  = "nematheque_session"
	sessionLife = 90 * 24 * time.Hour
	tokenPrefix = "nmt_"
)

type User struct {
	ID           int64     `json:"id"`
	Username     string    `json:"username"`
	Role         string    `json:"role"`
	Disabled     bool      `json:"disabled"`
	CreatedAt    time.Time `json:"created_at"`
	TwoFactor    bool      `json:"two_factor"`
	ScanOpens    string    `json:"scan_opens"`    // print or weigh: what a scanned label opens first
	PrintHistory bool      `json:"print_history"` // keep each logged print
}

// ---- secrets ----

func randomBytes(n int) []byte {
	b := make([]byte, n)
	rand.Read(b) // never fails since Go 1.24
	return b
}

func randomToken(n int) string { return hex.EncodeToString(randomBytes(n)) }

func hashToken(t string) string {
	h := sha256.Sum256([]byte(t))
	return hex.EncodeToString(h[:])
}

// Argon2id with the OWASP baseline: 19 MiB, 2 passes.
func hashPassword(pw string) string {
	salt := randomBytes(16)
	key := argon2.IDKey([]byte(pw), salt, 2, 19*1024, 1, 32)
	return "argon2id$" + base64.RawStdEncoding.EncodeToString(salt) + "$" + base64.RawStdEncoding.EncodeToString(key)
}

func checkPassword(hash, pw string) bool {
	p := strings.Split(hash, "$")
	if len(p) != 3 {
		return false
	}
	salt, err1 := base64.RawStdEncoding.DecodeString(p[1])
	want, err2 := base64.RawStdEncoding.DecodeString(p[2])
	if err1 != nil || err2 != nil {
		return false
	}
	return subtle.ConstantTimeCompare(want, argon2.IDKey([]byte(pw), salt, 2, 19*1024, 1, 32)) == 1
}

// dummyHash keeps the answer time the same when the username does not exist.
var dummyHash = hashPassword("not a real password")

func (s *Server) hash(pw string) string {
	s.hashSlots <- struct{}{}
	defer func() { <-s.hashSlots }()
	return hashPassword(pw)
}

func (s *Server) check(hash, pw string) bool {
	s.hashSlots <- struct{}{}
	defer func() { <-s.hashSlots }()
	return checkPassword(hash, pw)
}

// ---- rate limiting ----

type limiter struct {
	mu   sync.Mutex
	hits map[string][]time.Time
}

func newLimiter() *limiter { return &limiter{hits: map[string][]time.Time{}} }

const limitWindow = 15 * time.Minute

func (l *limiter) recent(key string) []time.Time {
	cut := time.Now().Add(-limitWindow)
	h := l.hits[key]
	for len(h) > 0 && h[0].Before(cut) {
		h = h[1:]
	}
	if len(h) == 0 {
		delete(l.hits, key)
	} else {
		l.hits[key] = h
	}
	return h
}

// take records an attempt and reports whether it is still within the limit.
// Counting before the work is done means parallel guesses cannot slip through.
func (l *limiter) take(key string, max int) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.hits) > 10000 {
		for k := range l.hits {
			l.recent(k)
		}
	}
	h := l.recent(key)
	if len(h) >= max {
		return false
	}
	l.hits[key] = append(h, time.Now())
	return true
}

func (l *limiter) reset(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.hits, key)
}

var errTooMany = &apiError{http.StatusTooManyRequests, "Too many attempts. Try again in 15 minutes"}

// ---- authentication ----

const userCols = `u.id, u.username, u.role, u.disabled, u.created_at, u.totp_secret IS NOT NULL, u.scan_opens, u.print_history`

func scanUser(sc interface{ Scan(...any) error }, extra ...any) (*User, error) {
	var u User
	err := sc.Scan(append([]any{&u.ID, &u.Username, &u.Role, &u.Disabled, &u.CreatedAt, &u.TwoFactor, &u.ScanOpens, &u.PrintHistory}, extra...)...)
	return &u, err
}

var errSignIn = &apiError{http.StatusUnauthorized, "Sign in to continue"}

func (c *call) authenticate(need access) error {
	safe := c.r.Method == http.MethodGet || c.r.Method == http.MethodHead
	if h := c.r.Header.Get("Authorization"); h != "" {
		token, ok := strings.CutPrefix(h, "Bearer ")
		if !ok || !strings.HasPrefix(token, tokenPrefix) {
			return &apiError{http.StatusUnauthorized, "Use an API token: Authorization: Bearer " + tokenPrefix + "..."}
		}
		var id int64
		var canWrite bool
		var last *time.Time
		u, err := scanUser(c.s.db.QueryRow(c.ctx(), `SELECT `+userCols+`, t.id, t.can_write, t.last_used_at FROM api_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=$1 AND NOT u.disabled`, hashToken(token)), &id, &canWrite, &last)
		if errors.Is(err, pgx.ErrNoRows) {
			return &apiError{http.StatusUnauthorized, "Unknown or revoked API token"}
		} else if err != nil {
			return err
		}
		if need != account {
			return &apiError{http.StatusForbidden, "API tokens cannot use this endpoint"}
		}
		if !safe && !canWrite {
			return &apiError{http.StatusForbidden, "This API token is read only"}
		}
		// Minute precision is enough and keeps reads from writing every time.
		if last == nil || time.Since(*last) > time.Minute {
			c.s.db.Exec(c.ctx(), `UPDATE api_tokens SET last_used_at=now() WHERE id=$1`, id)
		}
		c.user = u
		return nil
	}

	ck, err := c.r.Cookie(cookieName)
	if err != nil {
		return errSignIn
	}
	var expires time.Time
	hash := hashToken(ck.Value)
	u, err := scanUser(c.s.db.QueryRow(c.ctx(), `SELECT `+userCols+`, s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now() AND NOT u.disabled`, hash), &expires)
	if errors.Is(err, pgx.ErrNoRows) {
		return errSignIn
	} else if err != nil {
		return err
	}
	if need == admin && u.Role != "admin" {
		return &apiError{http.StatusForbidden, "Only an admin can do this"}
	}
	// Slide the expiry about once a day.
	if left := time.Until(expires); left < sessionLife-24*time.Hour {
		if _, err := c.s.db.Exec(c.ctx(), `UPDATE sessions SET expires_at=$1 WHERE token_hash=$2`, time.Now().Add(sessionLife), hash); err == nil {
			c.setCookie(ck.Value, int(sessionLife.Seconds()))
		}
	}
	c.user = u
	return nil
}

func (c *call) setCookie(value string, maxAge int) {
	http.SetCookie(c.w, &http.Cookie{
		Name: cookieName, Value: value, Path: "/", MaxAge: maxAge, HttpOnly: true, SameSite: http.SameSiteLaxMode,
		Secure: c.r.TLS != nil || strings.EqualFold(c.r.Header.Get("X-Forwarded-Proto"), "https"),
	})
}

func (c *call) startSession(userID int64) error {
	token := randomToken(32)
	if _, err := c.s.db.Exec(c.ctx(), `DELETE FROM sessions WHERE expires_at<=now()`); err != nil {
		return err
	}
	if _, err := c.s.db.Exec(c.ctx(), `INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)`, hashToken(token), userID, time.Now().Add(sessionLife)); err != nil {
		return err
	}
	c.setCookie(token, int(sessionLife.Seconds()))
	return nil
}

// ---- credentials ----

type Credentials struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

var usernameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{1,31}$`)

func validPassword(pw string) error {
	if n := utf8.RuneCountInString(pw); n < 10 {
		return invalid("Use at least 10 characters for the password")
	} else if n > 200 {
		return invalid("Use at most 200 characters for the password")
	}
	return nil
}

func (in *Credentials) validate() error {
	in.Username = strings.TrimSpace(in.Username)
	if !usernameRe.MatchString(in.Username) {
		return invalid("Usernames are 2 to 32 letters, digits, dots, dashes or underscores")
	}
	return validPassword(in.Password)
}

func (s *Server) createUser(ctx context.Context, db querier, in Credentials, role string) (*User, error) {
	u, err := scanUser(db.QueryRow(ctx, `INSERT INTO users AS u (username,password_hash,role) VALUES($1,$2,$3) RETURNING `+userCols, in.Username, s.hash(in.Password), role))
	if isUnique(err) {
		return nil, conflict("This username is taken")
	}
	return u, err
}

type LoginInput struct {
	Username string `json:"username"`
	Password string `json:"password"`
	Code     string `json:"code"` // only with 2FA: from the app, or a recovery code
}

// errNeedCode tells the page to ask for the code. No session is opened: the
// password is sent again with it.
var errNeedCode = &apiError{http.StatusUnauthorized, "Enter the code from your authenticator app"}

func (c *call) login() (any, error) {
	var in LoginInput
	if err := c.read(&in); err != nil {
		return nil, err
	}
	in.Username = strings.TrimSpace(in.Username)
	if len(in.Username) > 64 || len(in.Password) > 1000 {
		return nil, invalid("Wrong username or password")
	}
	ip := c.s.clientIP(c.r)
	key := "login:" + ip + ":" + strings.ToLower(in.Username)
	if !c.s.limiter.take("login:"+ip, 60) || !c.s.limiter.take(key, 10) {
		return nil, errTooMany
	}
	var hash string
	u, err := scanUser(c.s.db.QueryRow(c.ctx(), `SELECT `+userCols+`, u.password_hash FROM users u WHERE lower(username)=lower($1)`, in.Username), &hash)
	if errors.Is(err, pgx.ErrNoRows) {
		hash = dummyHash
	} else if err != nil {
		return nil, err
	}
	if !c.s.check(hash, in.Password) || err != nil {
		return nil, &apiError{http.StatusUnauthorized, "Wrong username or password"}
	}
	if u.Disabled {
		return nil, &apiError{http.StatusForbidden, "This account is disabled"}
	}
	if u.TwoFactor {
		if strings.TrimSpace(in.Code) == "" {
			return nil, errNeedCode
		}
		if err := c.checkSecondFactor(u.ID, in.Code); err != nil {
			log.Printf("sign-in of %s from %s: right password, but the 2FA code was refused", u.Username, ip)
			return nil, err
		}
	}
	c.s.limiter.reset(key)
	return u, c.startSession(u.ID)
}

func (c *call) register() (any, error) {
	if need, err := c.s.setupRequired(c.ctx()); err != nil {
		return nil, err
	} else if need || c.s.setting(c.ctx(), "registration_open") != "1" {
		return nil, &apiError{http.StatusForbidden, "Registration is closed on this server"}
	}
	var in Credentials
	if err := c.read(&in); err != nil {
		return nil, err
	}
	if err := in.validate(); err != nil {
		return nil, err
	}
	if !c.s.limiter.take("register:"+c.s.clientIP(c.r), 10) {
		return nil, errTooMany
	}
	u, err := c.s.createUser(c.ctx(), c.s.db, in, "user")
	if err != nil {
		return nil, err
	}
	return u, c.startSession(u.ID)
}

func (c *call) logout() (any, error) {
	if ck, err := c.r.Cookie(cookieName); err == nil {
		if _, err := c.s.db.Exec(c.ctx(), `DELETE FROM sessions WHERE token_hash=$1`, hashToken(ck.Value)); err != nil {
			return nil, err
		}
	}
	c.setCookie("", -1)
	return nil, nil
}

type PasswordChange struct {
	Current string `json:"current"`
	New     string `json:"new"`
}

func (c *call) confirmPassword(pw string) error {
	if !c.s.limiter.take(fmt.Sprintf("password:%d", c.user.ID), 10) {
		return errTooMany
	}
	var hash string
	if err := c.s.db.QueryRow(c.ctx(), `SELECT password_hash FROM users WHERE id=$1`, c.user.ID).Scan(&hash); err != nil {
		return err
	}
	if len(pw) > 1000 || !c.s.check(hash, pw) {
		return invalid("The current password is wrong")
	}
	return nil
}

func (c *call) changePassword() (any, error) {
	var in PasswordChange
	if err := c.read(&in); err != nil {
		return nil, err
	}
	if err := validPassword(in.New); err != nil {
		return nil, err
	}
	if err := c.confirmPassword(in.Current); err != nil {
		return nil, err
	}
	if err := c.s.setPassword(c.ctx(), c.user.ID, in.New); err != nil {
		return nil, err
	}
	return nil, c.startSession(c.user.ID)
}

// setPassword also signs the user out everywhere.
func (s *Server) setPassword(ctx context.Context, id int64, pw string) error {
	hash := s.hash(pw)
	return s.tx(ctx, func(tx pgx.Tx) error {
		if err := mustAffect(tx.Exec(ctx, `UPDATE users SET password_hash=$1 WHERE id=$2`, hash, id)); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `DELETE FROM sessions WHERE user_id=$1`, id)
		return err
	})
}

type MePatch struct {
	ScanOpens    *string `json:"scan_opens"`    // print or weigh
	PrintHistory *bool   `json:"print_history"` // turning it off keeps the prints already there
}

func (c *call) updateMe() (any, error) {
	var in MePatch
	if err := c.read(&in); err != nil {
		return nil, err
	}
	if v := in.ScanOpens; v != nil {
		if *v != "print" && *v != "weigh" {
			return nil, invalid("A scan can open print or weigh")
		}
		if _, err := c.s.db.Exec(c.ctx(), `UPDATE users SET scan_opens=$1 WHERE id=$2`, *v, c.user.ID); err != nil {
			return nil, err
		}
		c.user.ScanOpens = *v
	}
	if v := in.PrintHistory; v != nil {
		if _, err := c.s.db.Exec(c.ctx(), `UPDATE users SET print_history=$1 WHERE id=$2`, *v, c.user.ID); err != nil {
			return nil, err
		}
		c.user.PrintHistory = *v
	}
	return c.user, nil
}

func (c *call) logoutEverywhere() (any, error) {
	if _, err := c.s.db.Exec(c.ctx(), `DELETE FROM sessions WHERE user_id=$1`, c.user.ID); err != nil {
		return nil, err
	}
	return nil, c.startSession(c.user.ID)
}

// ResetPassword is the way back in when the only admin is locked out.
func ResetPassword(ctx context.Context, db *pgxpool.Pool, username string) (string, error) {
	pw := base64.RawURLEncoding.EncodeToString(randomBytes(12))
	res, err := db.Exec(ctx, `UPDATE users SET password_hash=$1, disabled=false WHERE lower(username)=lower($2)`, hashPassword(pw), username)
	if err != nil {
		return "", err
	}
	if res.RowsAffected() == 0 {
		return "", fmt.Errorf("no user named %q", username)
	}
	_, err = db.Exec(ctx, `DELETE FROM sessions WHERE user_id=(SELECT id FROM users WHERE lower(username)=lower($1))`, username)
	return pw, err
}

// ---- first start ----

func (s *Server) setupRequired(ctx context.Context) (bool, error) {
	var n int
	err := s.db.QueryRow(ctx, `SELECT count(*) FROM users`).Scan(&n)
	return n == 0, err
}

type Instance struct {
	Version          string `json:"version"`
	SetupRequired    bool   `json:"setup_required"`
	RegistrationOpen bool   `json:"registration_open"`
}

func (c *call) instance() (any, error) {
	need, err := c.s.setupRequired(c.ctx())
	return Instance{c.s.cfg.Version, need, !need && c.s.setting(c.ctx(), "registration_open") == "1"}, err
}

type SetupInput struct {
	Code             string `json:"code"`
	Username         string `json:"username"`
	Password         string `json:"password"`
	BaseURL          string `json:"base_url"`
	RegistrationOpen bool   `json:"registration_open"`
}

type SetupCheck struct {
	Code string `json:"code"`
}

func (c *call) checkSetupCode(code string) error {
	if need, err := c.s.setupRequired(c.ctx()); err != nil {
		return err
	} else if !need {
		return conflict("This server is already set up")
	}
	if !c.s.limiter.take("setup:"+c.s.clientIP(c.r), 30) {
		return errTooMany
	}
	if subtle.ConstantTimeCompare([]byte(strings.ToUpper(strings.TrimSpace(code))), []byte(strings.ToUpper(c.s.setupCode))) != 1 {
		return invalid("Wrong setup code. It is printed in the server logs")
	}
	return nil
}

func (c *call) setupCheck() (any, error) {
	var in SetupCheck
	if err := c.read(&in); err != nil {
		return nil, err
	}
	return nil, c.checkSetupCode(in.Code)
}

func (c *call) setup() (any, error) {
	var in SetupInput
	if err := c.read(&in); err != nil {
		return nil, err
	}
	c.s.setupMu.Lock()
	defer c.s.setupMu.Unlock()
	if err := c.checkSetupCode(in.Code); err != nil {
		return nil, err
	}
	cred := Credentials{in.Username, in.Password}
	if err := cred.validate(); err != nil {
		return nil, err
	}
	base, err := cleanBaseURL(in.BaseURL)
	if err != nil {
		return nil, err
	}
	var u *User
	err = c.s.tx(c.ctx(), func(tx pgx.Tx) error {
		if u, err = c.s.createUser(c.ctx(), tx, cred, "admin"); err != nil {
			return err
		}
		if err := saveSetting(c.ctx(), tx, "base_url", base); err != nil {
			return err
		}
		return saveSetting(c.ctx(), tx, "registration_open", boolStr(in.RegistrationOpen))
	})
	if err != nil {
		return nil, err
	}
	return u, c.startSession(u.ID)
}

func boolStr(b bool) string {
	if b {
		return "1"
	}
	return "0"
}

func cleanBaseURL(s string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(s))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || len(s) > 300 {
		return "", invalid("The public URL must look like https://filament.example.com")
	}
	if strings.Trim(u.Path, "/") != "" || u.RawQuery != "" || u.Fragment != "" {
		return "", invalid("The public URL cannot contain a path: use a domain or subdomain")
	}
	return u.Scheme + "://" + u.Host, nil
}

func (s *Server) setting(ctx context.Context, key string) string {
	var v string
	_ = s.db.QueryRow(ctx, `SELECT value FROM settings WHERE key=$1`, key).Scan(&v)
	return v
}

func saveSetting(ctx context.Context, db querier, key, value string) error {
	_, err := db.Exec(ctx, `INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, key, value)
	return err
}

// ---- API tokens ----

type Token struct {
	ID         int64      `json:"id"`
	Name       string     `json:"name"`
	CanWrite   bool       `json:"can_write"`
	CreatedAt  time.Time  `json:"created_at"`
	LastUsedAt *time.Time `json:"last_used_at"`
	Secret     string     `json:"secret,omitempty"` // only when created
}

type TokenInput struct {
	Name     string `json:"name"`
	CanWrite bool   `json:"can_write"`
}

func (c *call) listTokens() (any, error) {
	rows, err := c.s.db.Query(c.ctx(), `SELECT id,name,can_write,created_at,last_used_at FROM api_tokens WHERE user_id=$1 ORDER BY id DESC`, c.user.ID)
	return collect(rows, err, func(r pgx.Rows) (t Token, err error) {
		err = r.Scan(&t.ID, &t.Name, &t.CanWrite, &t.CreatedAt, &t.LastUsedAt)
		return
	})
}

func (c *call) createToken() (any, error) {
	var in TokenInput
	if err := c.read(&in); err != nil {
		return nil, err
	}
	name, err := text("Name", in.Name, 1, 60)
	if err != nil {
		return nil, err
	}
	var n int
	if err := c.s.db.QueryRow(c.ctx(), `SELECT count(*) FROM api_tokens WHERE user_id=$1`, c.user.ID).Scan(&n); err != nil {
		return nil, err
	} else if n >= 50 {
		return nil, invalid("Revoke a token first: the limit is 50")
	}
	secret := tokenPrefix + randomToken(24)
	t := Token{Name: name, CanWrite: in.CanWrite, Secret: secret}
	err = c.s.db.QueryRow(c.ctx(), `INSERT INTO api_tokens(user_id,name,token_hash,can_write) VALUES($1,$2,$3,$4) RETURNING id, created_at`, c.user.ID, name, hashToken(secret), in.CanWrite).Scan(&t.ID, &t.CreatedAt)
	return t, err
}

func (c *call) deleteToken() (any, error) {
	id, err := c.id()
	if err != nil {
		return nil, err
	}
	return nil, mustAffect(c.s.db.Exec(c.ctx(), `DELETE FROM api_tokens WHERE id=$1 AND user_id=$2`, id, c.user.ID))
}

// ---- administration ----

type Settings struct {
	BaseURL          string `json:"base_url"`
	RegistrationOpen bool   `json:"registration_open"`
}

type SettingsInput struct {
	BaseURL          *string `json:"base_url"`
	RegistrationOpen *bool   `json:"registration_open"`
}

func (c *call) getSettings() (any, error) {
	return Settings{c.s.setting(c.ctx(), "base_url"), c.s.setting(c.ctx(), "registration_open") == "1"}, nil
}

func (c *call) updateSettings() (any, error) {
	var in SettingsInput
	if err := c.read(&in); err != nil {
		return nil, err
	}
	if in.BaseURL != nil {
		base, err := cleanBaseURL(*in.BaseURL)
		if err != nil {
			return nil, err
		}
		if err := saveSetting(c.ctx(), c.s.db, "base_url", base); err != nil {
			return nil, err
		}
	}
	if in.RegistrationOpen != nil {
		if err := saveSetting(c.ctx(), c.s.db, "registration_open", boolStr(*in.RegistrationOpen)); err != nil {
			return nil, err
		}
	}
	return c.getSettings()
}

func (c *call) listUsers() (any, error) {
	rows, err := c.s.db.Query(c.ctx(), `SELECT `+userCols+` FROM users u ORDER BY id`)
	return collect(rows, err, func(r pgx.Rows) (*User, error) { return scanUser(r) })
}

func (c *call) adminCreateUser() (any, error) {
	var in Credentials
	if err := c.read(&in); err != nil {
		return nil, err
	}
	if err := in.validate(); err != nil {
		return nil, err
	}
	return c.s.createUser(c.ctx(), c.s.db, in, "user")
}

type UserPatch struct {
	Role      *string `json:"role"`
	Disabled  *bool   `json:"disabled"`
	Password  *string `json:"password"`
	TwoFactor *bool   `json:"two_factor"` // only false: an admin can turn 2FA off, not on
}

func (c *call) updateUser() (any, error) {
	id, err := c.id()
	if err != nil {
		return nil, err
	}
	var in UserPatch
	if err := c.read(&in); err != nil {
		return nil, err
	}
	if id == c.user.ID {
		return nil, invalid("Use the account page for your own account")
	}
	if in.Role != nil && *in.Role != "admin" && *in.Role != "user" {
		return nil, invalid("Role must be admin or user")
	}
	if in.TwoFactor != nil && *in.TwoFactor {
		return nil, invalid("Only the user can turn 2FA on")
	}
	if in.Password != nil {
		if err := validPassword(*in.Password); err != nil {
			return nil, err
		}
		if err := c.s.setPassword(c.ctx(), id, *in.Password); err != nil {
			return nil, err
		}
	}
	if err := mustAffect(c.s.db.Exec(c.ctx(), `UPDATE users SET role=coalesce($1,role), disabled=coalesce($2,disabled) WHERE id=$3`, in.Role, in.Disabled, id)); err != nil {
		return nil, err
	}
	if in.TwoFactor != nil {
		if err := c.s.tx(c.ctx(), func(tx pgx.Tx) error { return removeTwoFactor(c.ctx(), tx, id) }); err != nil {
			return nil, err
		}
	}
	return scanUser(c.s.db.QueryRow(c.ctx(), `SELECT `+userCols+` FROM users u WHERE id=$1`, id))
}

func (c *call) deleteUser() (any, error) {
	id, err := c.id()
	if err != nil {
		return nil, err
	}
	// The acting admin cannot be removed, so there is always one left.
	if id == c.user.ID {
		return nil, invalid("You cannot delete your own account")
	}
	return nil, mustAffect(c.s.db.Exec(c.ctx(), `DELETE FROM users WHERE id=$1`, id))
}
