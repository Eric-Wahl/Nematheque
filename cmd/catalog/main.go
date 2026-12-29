// Command catalog refreshes the snapshot embedded in the server binary.
//
//	go run ./cmd/catalog
package main

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"log"
	"os"

	"nematheque/internal/catalog"
)

func main() {
	d, err := catalog.Fetch(context.Background())
	if err != nil {
		log.Fatal(err)
	}
	f, err := os.Create("internal/catalog/catalog.json.gz")
	if err != nil {
		log.Fatal(err)
	}
	zw, _ := gzip.NewWriterLevel(f, gzip.BestCompression)
	if err := json.NewEncoder(zw).Encode(d); err != nil {
		log.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		log.Fatal(err)
	}
	if err := f.Close(); err != nil {
		log.Fatal(err)
	}
	brands := map[string]int{}
	for _, x := range d.Filaments {
		brands[x.Brand]++
	}
	log.Printf("%d filaments from %d brands, version %s", len(d.Filaments), len(brands), d.Version)
}
