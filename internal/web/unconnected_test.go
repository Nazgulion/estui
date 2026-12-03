package web

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	"estui/internal/config"
)

func get(s *Server, path string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	s.handler().ServeHTTP(w, httptest.NewRequest("GET", "http://localhost:8080"+path, nil))
	return w
}

// unconnected returns a server with no cluster on either side, as estui starts
// without a config, sharing state with s.
func unconnected(s *Server) *Server {
	empty := New(nil, nil, config.ESConnection{}, config.ESConnection{}, "", s.Log, 8080)
	empty.StatePath = s.StatePath
	return empty
}

func TestServerStartsWithoutClusters(t *testing.T) {
	s, _, _ := testServer(t)
	nodeA := s.clients().sourceCfg.Hosts[0]
	empty := unconnected(s)

	for _, path := range []string{"/api/clusters", "/api/disk"} {
		w := get(empty, path)
		if w.Code != 200 || !strings.Contains(w.Body.String(), "not connected") {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body.String())
		}
	}
	for _, path := range []string{"/api/indices/source", "/api/indices/target", "/api/indices/detail/source/test", "/api/migrate/status", "/api/migrate/state"} {
		get(empty, path) // must not panic
	}
	for _, req := range []struct{ path, body string }{
		{"/api/indices/delete", `{"indices":["test"],"source_uuid":"source"}`},
		{"/api/indices/close", `{"indices":["test"],"source_uuid":"source"}`},
		{"/api/preview-query", `{"host":"source","index":"test"}`},
		{"/api/migrate", `{"indices":["test"],"source_uuid":"source","target_uuid":"dest"}`},
		{"/api/migrate/continue", `{}`},
	} {
		if w := call(empty, req.path, req.body); w.Code == 200 {
			t.Fatalf("%s succeeded without clusters: %s", req.path, w.Body.String())
		}
	}

	// Working on one cluster needs only that one.
	if w := call(empty, "/api/test-source", `{"host":"`+nodeA+`"}`); !strings.Contains(w.Body.String(), `"ok":true`) {
		t.Fatalf("connect Node A: %s", w.Body.String())
	}
	if w := get(empty, "/api/indices/source"); w.Code != 200 || !strings.Contains(w.Body.String(), `"test"`) {
		t.Fatalf("Node A indices: %d %s", w.Code, w.Body.String())
	}
	if w := get(empty, "/api/disk"); w.Code != 200 || !strings.Contains(w.Body.String(), `"target":"not connected`) {
		t.Fatalf("disk with only Node A: %s", w.Body.String())
	}
}

// A preview interrupted by a restart left a closed index open. estui still
// starts without its cluster, refuses every change but connecting, and closes
// the index again as soon as the cluster is connected.
func TestInterruptedPreviewWaitsForItsCluster(t *testing.T) {
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	s, a, _ := testServer(t)
	nodeA := s.clients().sourceCfg.Hosts[0]
	a.indices["test"] = false
	if _, err := s.acquirePreview("source", "test"); err != nil {
		t.Fatal(err)
	}
	a.indices["test"] = true // opened, then estui stopped before closing it

	empty := unconnected(s)
	empty.Port = 0
	messages := notifications(t)
	ctx, cancel := context.WithCancel(context.Background())
	result := make(chan error, 1)
	go func() { result <- empty.Run(ctx) }()
	receive(t, messages, "READY=1")
	cancel()
	if err := <-result; err != nil {
		t.Fatal(err)
	}
	empty.Port = 8080

	w := call(empty, "/api/indices/delete", `{"indices":["other"],"source_uuid":"source"}`)
	if w.Code != 409 || !strings.Contains(w.Body.String(), "connect that cluster") {
		t.Fatalf("change allowed before the preview was restored: %d %s", w.Code, w.Body.String())
	}
	if w := call(empty, "/api/test-source", `{"host":"`+nodeA+`"}`); !strings.Contains(w.Body.String(), `"ok":true`) {
		t.Fatalf("connect Node A: %s", w.Body.String())
	}
	if a.indices["test"] || empty.GetState().Preview != nil {
		t.Fatal("connecting the cluster did not close the previewed index again")
	}
	if w := call(empty, "/api/indices/delete", `{"indices":["other"],"source_uuid":"source"}`); strings.Contains(w.Body.String(), "preview") {
		t.Fatalf("still blocked after the restore: %s", w.Body.String())
	}
}
