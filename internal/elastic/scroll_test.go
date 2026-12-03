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

// A connection failure while fetching a later page must end the scroll with
// an error. It must never reach the response parser with no response.
func TestScrollReportsTransportErrorOnLaterPage(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Elastic-Product", "Elasticsearch")
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/":
			_, _ = io.WriteString(w, `{"version":{"number":"8.17.0"}}`)
		case strings.HasSuffix(r.URL.Path, "/_search"):
			_, _ = io.WriteString(w, `{"_scroll_id":"c1","_shards":{"failed":0},"hits":{"hits":[{"_id":"1","_source":{"v":1}}]}}`)
		case r.URL.Path == "/_search/scroll" && r.Method == http.MethodPost:
			// Drop the connection without a response.
			conn, _, err := w.(http.Hijacker).Hijack()
			if err == nil {
				_ = conn.Close()
			}
		default:
			_, _ = io.WriteString(w, `{}`)
		}
	}))
	defer backend.Close()
	log := logging.New(filepath.Join(t.TempDir(), "test.log"), logging.ERROR)
	defer log.Close()
	client, err := NewClient(config.ESConnection{Hosts: []string{backend.URL}}, log)
	if err != nil {
		t.Fatal(err)
	}
	docs, errs := client.ScrollAll(context.Background(), "logs", 10, "")
	pages := 0
	for range docs {
		pages++
	}
	if err := <-errs; err == nil || !strings.Contains(err.Error(), "scroll request") {
		t.Fatalf("pages=%d err=%v", pages, err)
	}
	if pages != 1 {
		t.Fatalf("expected the first page before the failure, got %d", pages)
	}
}
