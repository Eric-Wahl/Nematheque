package server

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"html"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
)

type webFile struct {
	raw, gz   []byte
	typ, etag string
}

type webFiles struct{ files map[string]*webFile }

// loadWeb compresses the web app once, at startup.
func loadWeb(assets fs.FS) (*webFiles, error) {
	wf := &webFiles{map[string]*webFile{}}
	err := fs.WalkDir(assets, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		raw, err := fs.ReadFile(assets, p)
		if err != nil {
			return err
		}
		wf.files[p] = newWebFile(p, raw)
		return nil
	})
	if err == nil && wf.files["index.html"] == nil {
		err = errors.New("the web app is not built: run npm run build in web/")
	}
	return wf, err
}

var types = map[string]string{".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8",
	".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".png": "image/png", ".txt": "text/plain; charset=utf-8"}

func newWebFile(name string, raw []byte) *webFile {
	sum := sha256.Sum256(raw)
	f := &webFile{raw: raw, etag: `"` + hex.EncodeToString(sum[:8]) + `"`, typ: types[path.Ext(name)]}
	if f.typ == "" {
		f.typ = mime.TypeByExtension(path.Ext(name))
	}
	if ext := path.Ext(name); ext != ".woff2" && ext != ".png" {
		var b bytes.Buffer
		zw, _ := gzip.NewWriterLevel(&b, gzip.BestCompression)
		zw.Write(raw)
		zw.Close()
		f.gz = b.Bytes()
	}
	return f
}

func (s *Server) serveWeb(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	p := strings.Trim(path.Clean(r.URL.Path), "/")
	if p == "docs" {
		p = "docs/index.html"
	}
	f := s.web.files[p]
	h := w.Header()
	switch {
	case f != nil && strings.HasPrefix(p, "assets/"):
		h.Set("Cache-Control", "public, max-age=31536000, immutable") // hashed names
	case f != nil:
		h.Set("Cache-Control", "no-cache")
	case path.Ext(p) != "":
		http.NotFound(w, r)
		return
	default:
		// Client side route.
		f = s.web.files["index.html"]
		h.Set("Cache-Control", "no-cache")
		if token, ok := strings.CutPrefix(p, "s/"); ok {
			h.Set("X-Robots-Tag", "noindex, nofollow")
			h.Set("Referrer-Policy", "no-referrer")
			if title, desc := s.sharePreview(&call{s: s, r: r}, token); title != "" {
				t := html.EscapeString(title)
				page := bytes.Replace(f.raw, []byte("<title>Nêmathèque</title>"),
					[]byte("<title>"+t+`</title><meta property="og:title" content="`+t+`"><meta property="og:description" content="`+desc+`">`), 1)
				h.Set("Content-Type", f.typ)
				h.Set("Cache-Control", "no-store")
				w.Write(page)
				return
			}
		}
	}
	h.Set("Content-Type", f.typ)
	h.Set("ETag", f.etag)
	h.Set("Vary", "Accept-Encoding")
	if r.Header.Get("If-None-Match") == f.etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	if f.gz != nil && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		h.Set("Content-Encoding", "gzip")
		w.Write(f.gz)
		return
	}
	w.Write(f.raw)
}
