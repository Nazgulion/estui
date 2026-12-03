package web

import (
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
)

// The UI is built from web/ into static/ and committed, so `go build` needs no
// Node. This checks that the committed build is complete and served safely; the
// UI's own behaviour is tested with Vitest in web/ (npm test).
func TestEmbeddedUIIsServed(t *testing.T) {
	s, _, _ := testServer(t)
	get := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		s.handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "http://localhost:8080"+path, nil))
		return w
	}

	page := get("/")
	if page.Code != http.StatusOK || !strings.Contains(page.Body.String(), `<div id="root">`) {
		t.Fatalf("index.html missing or not the UI build (run `npm run build` in web/): %d %s", page.Code, page.Body.String())
	}
	if csp := page.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "script-src 'self'") || !strings.Contains(csp, "frame-ancestors 'none'") {
		t.Fatalf("content security policy: %q", csp)
	}
	if got := page.Header().Get("Cache-Control"); got != "no-cache" {
		t.Fatalf("index.html must be revalidated: %q", got)
	}
	if regexp.MustCompile(`<script(?:\s[^>]*)?>[^<\s]`).MatchString(page.Body.String()) {
		t.Fatal("index.html has an inline script, which the content security policy blocks")
	}

	assets := regexp.MustCompile(`(?:src|href)="(/assets/[^"]+\.(?:js|css))"`).FindAllStringSubmatch(page.Body.String(), -1)
	if len(assets) < 2 {
		t.Fatalf("expected the script and stylesheet, found %v", assets)
	}
	for _, match := range assets {
		w := get(match[1])
		if w.Code != http.StatusOK || w.Body.Len() == 0 {
			t.Fatalf("%s: %d", match[1], w.Code)
		}
		if !strings.Contains(w.Header().Get("Cache-Control"), "immutable") || w.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Fatalf("%s headers: %v", match[1], w.Header())
		}
	}
}
