package web

import (
	"fmt"
	"mime"
	"net"
	"net/http"
	"strings"
)

// The dashboard is a local administration tool. Host validation also prevents
// DNS rebinding; origin and content-type checks reject cross-site mutations.
func localRequests(port int, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host, requestPort, err := net.SplitHostPort(r.Host)
		if err != nil || requestPort != fmt.Sprint(port) || (host != "localhost" && host != "127.0.0.1" && host != "::1") {
			httpJSON(w, http.StatusForbidden, map[string]string{"error": "localhost access required"})
			return
		}
		origin := r.Header.Get("Origin")
		if (origin != "" && origin != "http://"+r.Host) || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
			httpJSON(w, http.StatusForbidden, map[string]string{"error": "same-origin access required"})
			return
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if r.Method == http.MethodPost {
			mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if err != nil || mediaType != "application/json" {
				httpJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "application/json required"})
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) connectionRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			s.operationMu.Lock()
			defer s.operationMu.Unlock()
			// Connecting changes nothing in Elasticsearch, and is how the cluster an
			// interrupted preview needs gets connected; testConnection then
			// restores it. Everything else waits for the restore.
			connecting := r.URL.Path == "/api/test-source" || r.URL.Path == "/api/test-dest"
			if err := s.recoverPreview(); err != nil && !connecting {
				httpJSON(w, 409, map[string]string{"error": err.Error()})
				return
			}
			if strings.HasPrefix(r.URL.Path, "/api/indices/") || r.URL.Path == "/api/preview-query" {
				if busy := s.migrationBusy(); busy.active || busy.saved {
					httpJSON(w, 409, map[string]string{"error": "index actions and previews are blocked until the migration is resolved"})
					return
				}
			}
		}
		// Handlers read connections through s.clients(), so they need no lock
		// here. A migration can only start from a POST, and operationMu is held,
		// so it cannot start between this check and the reconnect.
		if r.URL.Path == "/api/test-source" || r.URL.Path == "/api/test-dest" {
			if s.migrationBusy().active {
				httpJSON(w, http.StatusConflict, map[string]string{"error": "cannot change connections during migration"})
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func validateIndexNames(names []string) error {
	if len(names) == 0 {
		return fmt.Errorf("no indices provided")
	}
	for _, name := range names {
		if name == "" || name == "_all" || strings.ContainsAny(name, "*?,/\\<> ") {
			return fmt.Errorf("an exact index name is required: %q", name)
		}
	}
	return nil
}
