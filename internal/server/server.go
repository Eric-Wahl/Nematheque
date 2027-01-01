// Package server is the Nematheque HTTP API and web app host.
package server

import (
	"context"
	"crypto/cipher"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed schema.sql
var schema string

type Config struct {
	DatabaseURL string
	TrustProxy  bool   // read the client address from X-Forwarded-For
	SetupCode   string // empty: a random one is generated and logged
	SecretKey   string // encrypts 2FA secrets; empty: 2FA is not offered
	Version     string
}

type Server struct {
	db        *pgxpool.Pool
	cfg       Config
	web       *webFiles
	limiter   *limiter
	hashSlots chan struct{} // bounds memory used by concurrent password hashing
	setupMu   sync.Mutex
	setupCode string
	syncMu    sync.Mutex
	openapi   []byte
	vault     cipher.AEAD // nil without a secret key
}

// Open connects and applies the schema. It waits for a database that is still
// starting, which is common when both containers come up together.
func Open(ctx context.Context, url string) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, errors.New("DATABASE_URL is not valid") // the original error may contain the password
	}
	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, err
	}
	for try := 0; ; try++ {
		if err = db.Ping(ctx); err == nil {
			break
		}
		if try == 30 {
			db.Close()
			return nil, fmt.Errorf("cannot reach the database: %w", err)
		}
		if try == 0 {
			log.Print("waiting for the database")
		}
		time.Sleep(time.Second)
	}
	if _, err := db.Exec(ctx, schema); err != nil {
		db.Close()
		return nil, fmt.Errorf("schema: %w", err)
	}
	return db, nil
}

func New(ctx context.Context, cfg Config, assets fs.FS) (*Server, error) {
	vault, err := newVault(cfg.SecretKey)
	if err != nil {
		return nil, err
	}
	db, err := Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return nil, err
	}
	s := &Server{db: db, cfg: cfg, limiter: newLimiter(), hashSlots: make(chan struct{}, 2), vault: vault}
	if s.web, err = loadWeb(assets); err != nil {
		return nil, err
	}
	if err := s.seedCatalog(ctx); err != nil {
		return nil, fmt.Errorf("catalog: %w", err)
	}
	s.warnWithoutKey(ctx)
	if need, err := s.setupRequired(ctx); err != nil {
		return nil, err
	} else if need {
		s.setupCode = cfg.SetupCode
		if s.setupCode == "" {
			s.setupCode = strings.ToUpper(randomToken(5))
		}
		log.Printf("first start: open the app and enter this setup code: %s", s.setupCode)
	}
	return s, nil
}

func (s *Server) Close() { s.db.Close() }

// Handler wires the API, its documentation and the web app.
func (s *Server) Handler() http.Handler {
	api := http.NewServeMux()
	routes := s.routes()
	for _, rt := range routes {
		api.Handle(rt.Method+" /api/v1"+rt.Path, s.handle(rt))
	}
	s.openapi = buildOpenAPI(routes, s.cfg.Version)
	api.HandleFunc("GET /api/openapi.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write(s.openapi)
	})
	api.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeError(w, notFound("No such endpoint"))
	})

	root := http.NewServeMux()
	// Cookies are SameSite=Lax; this also rejects cross-origin writes outright.
	root.Handle("/api/", http.NewCrossOriginProtection().Handler(api))
	root.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		if err := s.db.Ping(r.Context()); err != nil {
			http.Error(w, "database unavailable", http.StatusServiceUnavailable)
			return
		}
		io.WriteString(w, "ok")
	})
	root.HandleFunc("/", s.serveWeb)
	return securityHeaders(root)
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "same-origin")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		next.ServeHTTP(w, r)
	})
}

// ---- routing ----

type access int

const (
	public  access = iota // no account needed
	account               // session, or API token (writes need a write token)
	session               // session only: tokens cannot manage the account
	admin                 // session of an admin
)

type route struct {
	Method, Path, Tag, Summary, Detail string
	Access                             access
	Query                              []param
	Body, Reply                        any // zero values, used to document the API
	Do                                 func(*call) (any, error)
}

type param struct{ Name, Type, Desc string }

// call is one API request.
type call struct {
	s    *Server
	w    http.ResponseWriter
	r    *http.Request
	user *User // nil on public routes
}

func (c *call) ctx() context.Context { return c.r.Context() }

func (c *call) id() (int64, error) {
	id, err := strconv.ParseInt(c.r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		return 0, notFound("Not found")
	}
	return id, nil
}

const maxBody = 256 << 10

func (c *call) read(v any) error { return c.readUpTo(v, maxBody) }

func (c *call) readUpTo(v any, limit int64) error {
	if ct := c.r.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		return &apiError{http.StatusUnsupportedMediaType, "Send JSON with Content-Type: application/json"}
	}
	d := json.NewDecoder(http.MaxBytesReader(c.w, c.r.Body, limit))
	d.DisallowUnknownFields()
	if err := d.Decode(v); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			return &apiError{http.StatusRequestEntityTooLarge, "Request is too large"}
		}
		return invalid("Invalid JSON: " + strings.TrimPrefix(err.Error(), "json: "))
	}
	if d.More() {
		return invalid("Invalid JSON: more than one value")
	}
	return nil
}

type apiError struct {
	Status  int
	Message string
}

func (e *apiError) Error() string { return e.Message }

func invalid(m string) error  { return &apiError{http.StatusUnprocessableEntity, m} }
func notFound(m string) error { return &apiError{http.StatusNotFound, m} }
func conflict(m string) error { return &apiError{http.StatusConflict, m} }

// ErrorBody is the shape of every error answer.
type ErrorBody struct {
	Error  string `json:"error"`
	Reason string `json:"reason,omitempty"` // two_factor_required when signing in needs a code
}

func writeError(w http.ResponseWriter, err error) {
	var e *apiError
	if !errors.As(err, &e) {
		log.Printf("error: %v", err)
		e = &apiError{http.StatusInternalServerError, "Something went wrong on the server"}
	}
	body := ErrorBody{Error: e.Message}
	if e == errNeedCode {
		body.Reason = "two_factor_required"
	}
	writeJSON(w, e.Status, body)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (s *Server) handle(rt route) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c := &call{s: s, w: w, r: r}
		if rt.Access != public {
			if err := c.authenticate(rt.Access); err != nil {
				writeError(w, err)
				return
			}
		}
		out, err := rt.Do(c)
		switch {
		case err != nil:
			if errors.Is(err, pgx.ErrNoRows) {
				err = notFound("Not found")
			}
			writeError(w, err)
		case out == nil:
			w.WriteHeader(http.StatusNoContent)
		default:
			writeJSON(w, http.StatusOK, out)
		}
	})
}

// clientIP is only used for rate limiting.
func (s *Server) clientIP(r *http.Request) string {
	if s.cfg.TrustProxy {
		// The last entry is the one added by our own proxy; earlier ones can be forged.
		parts := strings.Split(r.Header.Get("X-Forwarded-For"), ",")
		if ip := net.ParseIP(strings.TrimSpace(parts[len(parts)-1])); ip != nil {
			return ip.String()
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// ---- small helpers ----

// Opt tells a missing JSON field from an explicit null.
type Opt[T any] struct {
	Set, Null bool
	V         T
}

func (o *Opt[T]) UnmarshalJSON(b []byte) error {
	o.Set = true
	if string(b) == "null" {
		o.Null = true
		return nil
	}
	return json.Unmarshal(b, &o.V)
}

// text trims s and enforces a length limit in characters.
func text(field, s string, min, max int) (string, error) {
	s = strings.TrimSpace(s)
	if strings.ContainsRune(s, 0) { // PostgreSQL cannot store it
		return "", invalid(field + " contains an invalid character")
	}
	if n := utf8.RuneCountInString(s); n < min {
		return "", invalid(field + " is required")
	} else if n > max {
		return "", invalid(fmt.Sprintf("%s is limited to %d characters", field, max))
	}
	return s, nil
}

func (s *Server) tx(ctx context.Context, fn func(pgx.Tx) error) error {
	return pgx.BeginFunc(ctx, s.db, fn)
}

type querier interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}

func collect[T any](rows pgx.Rows, err error, scan func(pgx.Rows) (T, error)) ([]T, error) {
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []T{}
	for rows.Next() {
		v, err := scan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

func mustAffect(res pgconn.CommandTag, err error) error {
	if err == nil && res.RowsAffected() == 0 {
		return notFound("Not found")
	}
	return err
}

func isUnique(err error) bool {
	var e *pgconn.PgError
	return errors.As(err, &e) && e.Code == "23505"
}
