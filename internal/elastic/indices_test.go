package elastic

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"estui/internal/config"
	"estui/internal/logging"
)

func TestListIndicesSortingMetadata(t *testing.T) {
	client := mockClient(t, func(r *http.Request) (*http.Response, error) {
		if r.URL.Query().Get("bytes") != "b" || !strings.Contains(r.URL.Query().Get("h"), "creation.date") {
			t.Fatalf("missing exact size or creation date query: %s", r.URL)
		}
		return response(200, `[
			{"index":"large","store.size":"1099511627777","creation.date":"1700000000123"},
			{"index":"empty","store.size":"0","creation.date":"1700000000456"},
			{"index":"closed","status":"close","store.size":null,"creation.date":"1700000000000"},
			{"index":"missing"},
			{"index":"unknown","store.size":"-","creation.date":"-"},
			{"index":".hidden","store.size":"12","creation.date":"1700000000000"}
		]`), nil
	})
	indices, err := client.ListIndices(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(indices) != 5 {
		t.Fatalf("unexpected visible indices: %+v", indices)
	}
	if indices[0].SizeBytes == nil || *indices[0].SizeBytes != 1099511627777 || indices[0].CreatedAt == nil || *indices[0].CreatedAt != 1700000000123 {
		t.Fatalf("lost numeric metadata: %+v", indices[0])
	}
	if indices[1].SizeBytes == nil || *indices[1].SizeBytes != 0 || indices[1].SizeHuman != "0 B" {
		t.Fatalf("zero bytes treated as unknown: %+v", indices[1])
	}
	for _, index := range indices[2:] {
		if index.SizeBytes != nil || index.SizeHuman != "" {
			t.Fatalf("unknown size became zero: %+v", index)
		}
	}
	if indices[2].CreatedAt == nil || indices[3].CreatedAt != nil || indices[4].CreatedAt != nil {
		t.Fatal("missing creation dates not preserved")
	}
}

func TestIndexStatusReadsOneIndex(t *testing.T) {
	var paths []string
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Elastic-Product", "Elasticsearch")
		w.Header().Set("Content-Type", "application/json")
		paths = append(paths, r.URL.Path)
		switch r.URL.Path {
		case "/":
			_, _ = io.WriteString(w, `{"version":{"number":"8.17.0"}}`)
		case "/_cat/indices/logs":
			_, _ = io.WriteString(w, `[{"index":"logs","status":"close"}]`)
		default:
			w.WriteHeader(404)
			_, _ = io.WriteString(w, `{"error":{"type":"index_not_found_exception"},"status":404}`)
		}
	}))
	defer backend.Close()
	log := logging.New(filepath.Join(t.TempDir(), "test.log"), logging.ERROR)
	defer log.Close()
	client, err := NewClient(config.ESConnection{Hosts: []string{backend.URL}}, log)
	if err != nil {
		t.Fatal(err)
	}
	if status, err := client.IndexStatus(context.Background(), "logs"); err != nil || status != "close" {
		t.Fatalf("%q %v", status, err)
	}
	if _, err := client.IndexStatus(context.Background(), "missing"); err == nil || !strings.Contains(err.Error(), "index missing not found") {
		t.Fatalf("missing index: %v", err)
	}
	for _, p := range paths {
		if p == "/_cat/indices" {
			t.Fatal("listed every index to read one status")
		}
	}
}
