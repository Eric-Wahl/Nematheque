package main

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"nematheque/internal/server"
	"nematheque/web"
)

var version = "dev"

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func main() {
	log.SetFlags(log.LstdFlags | log.LUTC)
	addr := env("NEMATHEQUE_ADDR", ":8080")
	cmd := ""
	if len(os.Args) > 1 {
		cmd = os.Args[1]
	}
	switch cmd {
	case "":
		if err := serve(addr); err != nil {
			log.Fatal(err)
		}
	case "healthcheck":
		// The image has no shell or curl, so the binary checks itself.
		res, err := (&http.Client{Timeout: 3 * time.Second}).Get("http://127.0.0.1" + addr[lastColon(addr):] + "/healthz")
		if err != nil || res.StatusCode != http.StatusOK {
			os.Exit(1)
		}
	case "reset-password":
		if len(os.Args) != 3 {
			log.Fatal("usage: nematheque reset-password <username>")
		}
		db, err := server.Open(context.Background(), databaseURL())
		if err != nil {
			log.Fatal(err)
		}
		defer db.Close()
		pw, err := server.ResetPassword(context.Background(), db, os.Args[2])
		if err != nil {
			log.Fatal(err)
		}
		fmt.Printf("New password for %s: %s\n", os.Args[2], pw)
	case "disable-2fa":
		if len(os.Args) != 3 {
			log.Fatal("usage: nematheque disable-2fa <username>")
		}
		db, err := server.Open(context.Background(), databaseURL())
		if err != nil {
			log.Fatal(err)
		}
		defer db.Close()
		if err := server.DisableTwoFactor(context.Background(), db, os.Args[2]); err != nil {
			log.Fatal(err)
		}
		fmt.Printf("2FA is off for %s\n", os.Args[2])
	default:
		log.Fatalf("unknown command %q (commands: healthcheck, reset-password, disable-2fa)", cmd)
	}
}

func lastColon(s string) int {
	for i := len(s) - 1; i >= 0; i-- {
		if s[i] == ':' {
			return i
		}
	}
	return len(s)
}

func databaseURL() string {
	v := os.Getenv("DATABASE_URL")
	if v == "" {
		log.Fatal("DATABASE_URL is required, for example postgres://user:password@db:5432/nematheque")
	}
	return v
}

func serve(addr string) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	dist, err := fs.Sub(web.Dist, "dist")
	if err != nil {
		return err
	}
	s, err := server.New(ctx, server.Config{
		DatabaseURL: databaseURL(),
		TrustProxy:  env("NEMATHEQUE_TRUST_PROXY", "false") == "true",
		SetupCode:   os.Getenv("NEMATHEQUE_SETUP_CODE"),
		SecretKey:   os.Getenv("NEMATHEQUE_SECRET_KEY"),
		Version:     version,
	}, dist)
	if err != nil {
		return err
	}
	defer s.Close()
	h := &http.Server{
		Addr: addr, Handler: s.Handler(),
		ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second,
		WriteTimeout: 5 * time.Minute, // a catalog update answers when it is done
		IdleTimeout:  2 * time.Minute, MaxHeaderBytes: 32 << 10,
	}
	failed := make(chan error, 1)
	go func() { failed <- h.ListenAndServe() }()
	log.Printf("nematheque %s listening on %s", version, addr)
	select {
	case err := <-failed:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	case <-ctx.Done():
	}
	bye, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return h.Shutdown(bye)
}
