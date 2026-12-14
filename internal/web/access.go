package web

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"mime"
	"net"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
)

// Different wrong passwords from one address lock it out for the rest of the
// window. Repeating the same wrong password, as a tab left open after the
// password changed does on every refresh, is not guessing and is counted once.
const (
	maxAuthFailures = 5
	authWindow      = time.Minute
	// sessionCookie marks a browser that gave the right password since estui
	// started. It lets that browser past a lockout caused by others behind the
	// same address, such as a reverse proxy; the password is still checked.
	sessionCookie = "estui_session"
)

// passwordRequired asks for the dashboard password (HTTP Basic; the user name
// is ignored) before serving anything. Browsers remember it for the session
// and send it with every request, the page's API calls included.
func passwordRequired(password string, log func(string, ...any), next http.Handler) http.Handler {
	if password == "" {
		return next
	}
	want := sha256.Sum256([]byte(password))
	limiter := &authLimiter{failures: map[string]*authFailures{}}
	var secret [32]byte
	if _, err := rand.Read(secret[:]); err != nil {
		panic(err) // crypto/rand does not fail on supported platforms
	}
	session := hex.EncodeToString(secret[:])
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		client, _, err := net.SplitHostPort(r.RemoteAddr)
		if err != nil {
			client = r.RemoteAddr
		}
		cookie, _ := r.Cookie(sessionCookie)
		known := cookie != nil && subtle.ConstantTimeCompare([]byte(cookie.Value), []byte(session)) == 1
		// A locked-out address learns nothing about its guesses, so the
		// lockout cannot be used to test passwords.
		if wait, locked := limiter.locked(client, time.Now()); locked && !known {
			w.Header().Set("Retry-After", fmt.Sprint(int(wait.Seconds())+1))
			httpJSON(w, http.StatusTooManyRequests, map[string]string{"error": "too many wrong passwords; try again in a minute"})
			return
		}
		_, given, ok := r.BasicAuth()
		got := sha256.Sum256([]byte(given))
		if ok && subtle.ConstantTimeCompare(got[:], want[:]) == 1 {
			// Success does not clear the address's wrong guesses: behind a
			// proxy, other users' requests would otherwise reset the count
			// for someone guessing from the same address.
			if !known {
				http.SetCookie(w, &http.Cookie{
					Name: sessionCookie, Value: session, Path: "/",
					HttpOnly: true, Secure: r.TLS != nil, SameSite: http.SameSiteStrictMode,
				})
			}
			next.ServeHTTP(w, r)
			return
		}
		if ok && limiter.failed(client, got, time.Now()) {
			log("wrong dashboard password from %s", client)
		}
		w.Header().Set("WWW-Authenticate", `Basic realm="estui", charset="UTF-8"`)
		httpJSON(w, http.StatusUnauthorized, map[string]string{"error": "password required"})
	})
}

type authFailures struct {
	tried map[[sha256.Size]byte]struct{}
	since time.Time
}

// authLimiter counts the different wrong passwords per client address.
type authLimiter struct {
	mu       sync.Mutex
	failures map[string]*authFailures
}

func (l *authLimiter) locked(client string, now time.Time) (time.Duration, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	f := l.failures[client]
	if f == nil || now.Sub(f.since) >= authWindow {
		return 0, false
	}
	return authWindow - now.Sub(f.since), len(f.tried) >= maxAuthFailures
}

// failed records a wrong password and reports whether it is a new guess.
func (l *authLimiter) failed(client string, password [sha256.Size]byte, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.failures) > 10000 {
		for key, f := range l.failures {
			if now.Sub(f.since) >= authWindow {
				delete(l.failures, key)
			}
		}
	}
	f := l.failures[client]
	if f == nil || now.Sub(f.since) >= authWindow {
		f = &authFailures{tried: map[[sha256.Size]byte]struct{}{}, since: now}
		l.failures[client] = f
	}
	if _, seen := f.tried[password]; seen {
		return false
	}
	f.tried[password] = struct{}{}
	return true
}

// knownHosts accepts only requests addressed to localhost on port, or to one
// of allowed (lowercase names or IPs, any port, as behind a proxy). This
// defeats DNS rebinding: a hostile page's requests name the hostile host.
// Origin and content-type checks reject cross-site mutations.
func knownHosts(port int, allowed []string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host, requestPort, err := net.SplitHostPort(r.Host)
		if err != nil {
			host, requestPort = r.Host, ""
		}
		host = strings.ToLower(strings.Trim(host, "[]"))
		local := requestPort == fmt.Sprint(port) && (host == "localhost" || host == "127.0.0.1" || host == "::1")
		if !local && !slices.Contains(allowed, host) {
			message := "localhost access required"
			if len(allowed) > 0 {
				message = "this address is not in allowed_hosts"
			}
			httpJSON(w, http.StatusForbidden, map[string]string{"error": message})
			return
		}
		origin := r.Header.Get("Origin")
		if (origin != "" && origin != "http://"+r.Host && origin != "https://"+r.Host) || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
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
