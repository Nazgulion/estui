package web

import (
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestLocalAccessBoundary(t *testing.T) {
	for _, tc := range []struct {
		name, host, origin, site, content string
		want                              int
	}{
		{"local browser", "localhost:8080", "http://localhost:8080", "same-origin", "application/json", 200},
		{"local CLI", "127.0.0.1:8080", "", "", "application/json", 200},
		{"foreign origin", "localhost:8080", "https://evil.example", "", "application/json", 403},
		{"null origin", "localhost:8080", "null", "", "application/json", 403},
		{"cross-site fetch", "localhost:8080", "", "cross-site", "application/json", 403},
		{"DNS rebinding", "evil.example:8080", "http://evil.example:8080", "same-origin", "application/json", 403},
		{"wrong port", "localhost:8081", "", "", "application/json", 403},
		{"form POST", "localhost:8080", "", "", "text/plain", 415},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reached := false
			h := knownHosts(8080, nil, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { reached = true; w.WriteHeader(200) }))
			r := httptest.NewRequest("POST", "http://"+tc.host+"/api/indices/delete", strings.NewReader(`{}`))
			r.Header.Set("Origin", tc.origin)
			r.Header.Set("Sec-Fetch-Site", tc.site)
			r.Header.Set("Content-Type", tc.content)
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			if w.Code != tc.want || reached != (tc.want == 200) {
				t.Fatalf("code=%d reached=%t", w.Code, reached)
			}
			if w.Header().Get("Access-Control-Allow-Origin") != "" {
				t.Fatal("CORS enabled")
			}
		})
	}
	if got := (&Server{Port: 8080}).listenAddress(); got != "127.0.0.1:8080" {
		t.Fatalf("unsafe listen address: %s", got)
	}
}

func TestAllowedHosts(t *testing.T) {
	for _, tc := range []struct {
		name, host, origin string
		want               int
	}{
		{"allowed name on the port", "migrate.example:8080", "http://migrate.example:8080", 200},
		{"allowed name behind a proxy", "migrate.example", "https://migrate.example", 200},
		{"allowed IP", "10.0.0.5:8080", "", 200},
		{"allowed name, any case", "Migrate.Example:8080", "", 200},
		{"localhost still works", "localhost:8080", "", 200},
		{"DNS rebinding", "evil.example:8080", "http://evil.example:8080", 403},
		{"foreign origin", "migrate.example:8080", "http://evil.example", 403},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := knownHosts(8080, []string{"migrate.example", "10.0.0.5"}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) }))
			r := httptest.NewRequest("POST", "http://"+tc.host+"/api/indices/delete", strings.NewReader(`{}`))
			r.Header.Set("Origin", tc.origin)
			r.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			if w.Code != tc.want {
				t.Fatalf("code=%d %s", w.Code, w.Body.String())
			}
		})
	}
}

func TestPasswordRequired(t *testing.T) {
	h := passwordRequired("correct-horse-battery", func(string, ...any) {}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) }))
	request := func(client, password string, withAuth bool, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "http://migrate.example/", nil)
		r.RemoteAddr = client + ":40000"
		if withAuth {
			r.SetBasicAuth("anyone", password)
		}
		for _, c := range cookies {
			r.AddCookie(c)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	if w := request("10.0.0.1", "", false); w.Code != 401 || !strings.HasPrefix(w.Header().Get("WWW-Authenticate"), "Basic ") {
		t.Fatalf("no password: %d %q", w.Code, w.Header().Get("WWW-Authenticate"))
	}
	if w := request("10.0.0.1", "correct-horse-battery", true); w.Code != 200 {
		t.Fatalf("right password: %d", w.Code)
	}
	for i := range maxAuthFailures {
		if w := request("10.0.0.2", fmt.Sprintf("guess-%d", i), true); w.Code != 401 {
			t.Fatalf("wrong password: %d", w.Code)
		}
	}
	// Locked out, even with the right password, for the rest of the window:
	// a locked-out address cannot tell a right guess from a wrong one.
	if w := request("10.0.0.2", "correct-horse-battery", true); w.Code != 429 || w.Header().Get("Retry-After") == "" {
		t.Fatalf("after %d failures: %d", maxAuthFailures, w.Code)
	}
	// Other clients are unaffected.
	if w := request("10.0.0.1", "correct-horse-battery", true); w.Code != 200 {
		t.Fatalf("other client: %d", w.Code)
	}
}

// Users behind one reverse proxy share its address. Neither a tab resending
// a stale password nor someone guessing may lock out those who already signed in.
func TestAuthLockoutSparesSignedInBrowsers(t *testing.T) {
	h := passwordRequired("correct-horse-battery", func(string, ...any) {}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) }))
	const proxy = "10.0.0.9"
	request := func(password string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "http://migrate.example/api/migrate/status", nil)
		r.RemoteAddr = proxy + ":40000"
		r.SetBasicAuth("anyone", password)
		for _, c := range cookies {
			r.AddCookie(c)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}

	signedIn := request("correct-horse-battery")
	cookies := signedIn.Result().Cookies()
	if signedIn.Code != 200 || len(cookies) != 1 || cookies[0].Name != sessionCookie || !cookies[0].HttpOnly || cookies[0].SameSite != http.SameSiteStrictMode {
		t.Fatalf("no session cookie after signing in: %d %+v", signedIn.Code, cookies)
	}
	if w := request("correct-horse-battery", cookies[0]); w.Code != 200 || len(w.Result().Cookies()) != 0 {
		t.Fatalf("signed-in request: %d, cookies reissued: %v", w.Code, w.Result().Cookies())
	}

	// A stale password resent many times is one wrong guess.
	for range 3 * maxAuthFailures {
		if w := request("old-password"); w.Code != 401 {
			t.Fatalf("stale password: %d", w.Code)
		}
	}
	if w := request("correct-horse-battery"); w.Code != 200 {
		t.Fatalf("locked out by a repeated stale password: %d", w.Code)
	}

	for i := range maxAuthFailures {
		request(fmt.Sprintf("guess-%d", i))
	}
	if w := request("correct-horse-battery"); w.Code != 429 {
		t.Fatalf("new browser not locked out after guessing: %d", w.Code)
	}
	// A browser that signed in carries on; a forged cookie does not help, and
	// the cookie never replaces the password.
	if w := request("correct-horse-battery", cookies[0]); w.Code != 200 {
		t.Fatalf("signed-in browser locked out: %d", w.Code)
	}
	if w := request("correct-horse-battery", &http.Cookie{Name: sessionCookie, Value: "forged"}); w.Code != 429 {
		t.Fatalf("forged session cookie accepted: %d", w.Code)
	}
	if w := request("guess-new", cookies[0]); w.Code != 401 {
		t.Fatalf("session cookie accepted without the password: %d", w.Code)
	}
}

func TestAuthLockoutExpires(t *testing.T) {
	l := &authLimiter{failures: map[string]*authFailures{}}
	start := time.Now()
	for i := range maxAuthFailures {
		l.failed("10.0.0.2", sha256.Sum256([]byte(fmt.Sprint(i))), start)
	}
	if _, locked := l.locked("10.0.0.2", start.Add(authWindow-time.Second)); !locked {
		t.Fatal("not locked out")
	}
	if _, locked := l.locked("10.0.0.2", start.Add(authWindow)); locked {
		t.Fatal("lockout did not expire")
	}
}

func TestNoPasswordByDefault(t *testing.T) {
	s, _, _ := testServer(t)
	if w := get(s, "/api/migrate/status"); w.Code != 200 {
		t.Fatalf("local dashboard asked for a password: %d", w.Code)
	}
	s.Password = "correct-horse-battery"
	if w := get(s, "/api/migrate/status"); w.Code != 401 {
		t.Fatalf("password not required: %d", w.Code)
	}
}
