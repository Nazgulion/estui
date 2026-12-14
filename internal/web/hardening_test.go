package web

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"estui/internal/config"
	"estui/internal/logging"
)

func TestStopCancelsRunningMigrationAndContinueResumes(t *testing.T) {
	s, _, b := testServer(t)
	b.mu.Lock()
	b.blockBulkIndex = "test"
	b.bulkBlocked = make(chan struct{}, 1)
	b.mu.Unlock()

	if w := call(s, "/api/migrate/stop", `{}`); w.Code != http.StatusConflict {
		t.Fatalf("stop without a migration: %d %s", w.Code, w.Body.String())
	}
	if w := call(s, "/api/migrate", `{"indices":["test"]}`); w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	select {
	case <-b.bulkBlocked:
	case <-time.After(3 * time.Second):
		t.Fatal("copy never reached the bulk request")
	}
	if w := call(s, "/api/migrate/stop", `{}`); w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	stopped := waitMigration(t, s)
	if stopped.Active == nil {
		t.Fatal("stopped migration must remain resumable")
	}
	idx := stopped.Active.Indices[0]
	if idx.Status != "failed" || !strings.Contains(idx.Error, "stopped by operator") {
		t.Fatalf("stopped index: %s %q", idx.Status, idx.Error)
	}

	b.mu.Lock()
	b.blockBulkIndex = ""
	b.mu.Unlock()
	if w := call(s, "/api/migrate/continue", `{}`); w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	done := waitMigration(t, s)
	if done.Active != nil || len(done.History) != 1 || done.History[0].Indices[0].Status != "completed" {
		t.Fatalf("resume after stop did not complete: %+v", done)
	}
	// The interrupted partial copy is preserved, never reused or deleted.
	if got := done.History[0].Indices[0].RetainedTargets; len(got) != 1 || got[0] != "test" {
		t.Fatalf("partial copy not retained: %v", got)
	}
}

func TestJobLogsAreBounded(t *testing.T) {
	var logs []string
	for i := 0; i < maxJobLogs*3; i++ {
		logs = appendLog(logs, fmt.Sprint(i))
	}
	if len(logs) != maxJobLogs || logs[len(logs)-1] != fmt.Sprint(maxJobLogs*3-1) {
		t.Fatalf("len=%d last=%s", len(logs), logs[len(logs)-1])
	}

	// Checkpoints written by older versions are trimmed when loaded.
	long := make([]string, maxJobLogs*5)
	for i := range long {
		long[i] = fmt.Sprint(i)
	}
	idx := IndexState{IndexCheckpoint: IndexCheckpoint{Status: "failed", Logs: long}, Name: "test"}
	raw, _ := json.Marshal(MigrationState{Active: &ActiveMigration{Indices: []IndexState{idx}}, History: []HistoryEntry{{Indices: []IndexState{idx}}}})
	s := &Server{StatePath: filepath.Join(t.TempDir(), "state.json")}
	if err := os.WriteFile(s.StatePath, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := s.LoadState(); err != nil {
		t.Fatal(err)
	}
	st := s.GetState()
	for _, got := range [][]string{st.Active.Indices[0].Logs, st.History[0].Indices[0].Logs} {
		if len(got) != maxJobLogs || got[len(got)-1] != long[len(long)-1] {
			t.Fatalf("logs not trimmed to the most recent entries: len=%d", len(got))
		}
	}
}

func TestProgressIsNotLoggedPerBatch(t *testing.T) {
	s, a, _ := testServer(t)
	a.indexDocs = map[string]map[string]string{"test": {}}
	for i := 0; i < 50; i++ {
		a.indexDocs["test"][fmt.Sprintf("r/%d", i)] = `{"v":1}`
	}
	if w := call(s, "/api/migrate", `{"indices":["test"]}`); w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	st := waitMigration(t, s)
	for _, line := range st.History[0].Indices[0].Logs {
		if strings.Contains(line, "transferred") {
			t.Fatalf("a fast copy logged per-batch progress: %v", st.History[0].Indices[0].Logs)
		}
	}
}

// A secured cluster must keep its credentials when it is reconnected or when
// source and destination roles are swapped in the UI.
func TestReconnectReusesConfiguredCredentials(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Elastic-Product", "Elasticsearch")
		w.Header().Set("Content-Type", "application/json")
		if user, pass, ok := r.BasicAuth(); !ok || user != "elastic" || pass != "secret" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = io.WriteString(w, `{"error":"missing authentication"}`)
			return
		}
		if r.URL.Path == "/" {
			_, _ = io.WriteString(w, `{"cluster_name":"secure","cluster_uuid":"secure","version":{"number":"8.19.7"}}`)
			return
		}
		_, _ = io.WriteString(w, `{}`)
	}))
	defer backend.Close()
	log := logging.New(filepath.Join(t.TempDir(), "test.log"), logging.ERROR)
	defer log.Close()

	secured := config.ESConnection{Name: "secured", Hosts: []string{backend.URL}, Username: "elastic", Password: "secret"}
	s := New(nil, nil, config.ESConnection{Hosts: []string{"http://source.invalid:9200"}}, secured, "", log, 8080)

	// The destination's host is tested as the source, as "Swap & Continue" does.
	w := call(s, "/api/test-source", `{"host":"`+backend.URL+`/"}`)
	var resp struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil || !resp.OK {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if s.conn.sourceCfg.Username != "elastic" || s.conn.sourceCfg.Name != "secured" {
		t.Fatalf("credentials not reused: %+v", s.conn.sourceCfg)
	}

	// Hosts that are not configured get no credentials.
	if got := s.connectionFor("http://other.invalid:9200"); got.Username != "" || got.APIKey != "" {
		t.Fatalf("credentials leaked to an unconfigured host: %+v", got)
	}
}

func TestIndexActionsRequireDisplayedSourceCluster(t *testing.T) {
	for _, action := range []string{"delete", "open", "close"} {
		t.Run(action, func(t *testing.T) {
			s, a, _ := testServer(t)
			w := call(s, "/api/indices/"+action, `{"indices":["test"]}`)
			if w.Code != http.StatusBadRequest {
				t.Fatalf("missing source_uuid accepted: %d %s", w.Code, w.Body.String())
			}
			w = call(s, "/api/indices/"+action, `{"indices":["test"],"source_uuid":"another-cluster"}`)
			if w.Code != http.StatusConflict {
				t.Fatalf("wrong source_uuid accepted: %d %s", w.Code, w.Body.String())
			}
			for _, r := range a.requests {
				if strings.HasPrefix(r, "DELETE /test") || strings.HasSuffix(r, "/test/_open") || strings.HasSuffix(r, "/test/_close") {
					t.Fatalf("index changed without a matching cluster: %v", a.requests)
				}
			}
			w = call(s, "/api/indices/"+action, `{"indices":["test"],"source_uuid":"source"}`)
			if w.Code != 200 || !strings.Contains(w.Body.String(), `"ok":true`) {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
		})
	}
}

func TestIndexActionsOnNodeB(t *testing.T) {
	changed := func(f *fakeCluster) bool {
		for _, r := range f.requests {
			if strings.HasPrefix(r, "DELETE /test") || strings.HasSuffix(r, "/test/_open") || strings.HasSuffix(r, "/test/_close") {
				return true
			}
		}
		return false
	}
	for _, action := range []string{"delete", "open", "close"} {
		t.Run(action, func(t *testing.T) {
			s, a, b := testServer(t)
			b.indices["test"] = true
			for _, tc := range []struct {
				body string
				code int
			}{
				{`{"indices":["test"],"side":"elsewhere","cluster_uuid":"dest"}`, http.StatusBadRequest},
				// Node A's identity, or its older field name, never authorizes Node B.
				{`{"indices":["test"],"side":"target","source_uuid":"dest"}`, http.StatusBadRequest},
				{`{"indices":["test"],"side":"target","cluster_uuid":"source"}`, http.StatusConflict},
			} {
				if w := call(s, "/api/indices/"+action, tc.body); w.Code != tc.code {
					t.Fatalf("%s: got %d %s, want %d", tc.body, w.Code, w.Body.String(), tc.code)
				}
			}
			if changed(a) || changed(b) {
				t.Fatalf("index changed without a matching cluster: A %v, B %v", a.requests, b.requests)
			}
			w := call(s, "/api/indices/"+action, `{"indices":["test"],"side":"target","cluster_uuid":"dest"}`)
			if w.Code != 200 || !strings.Contains(w.Body.String(), `"ok":true`) {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
			if !changed(b) || changed(a) {
				t.Fatalf("action went to the wrong cluster: A %v, B %v", a.requests, b.requests)
			}
		})
	}
}

func TestLifecycleTransitionTables(t *testing.T) {
	for _, tc := range []struct {
		from, to JobStatus
		ok       bool
	}{
		{StatusQueued, StatusRunning, true},
		{StatusRunning, StatusCompleted, true},
		{StatusVerified, StatusCompleted, true},
		{StatusFailed, StatusQueued, true},
		{StatusCompleted, StatusFailed, true}, // restoring a closed index can fail afterwards
		{StatusCompleted, StatusRunning, false},
		{StatusQueued, StatusCompleted, false},
		{StatusSkipped, StatusCompleted, false},
		{StatusAbandoned, StatusQueued, false},
	} {
		if got := tc.from.CanBecome(tc.to); got != tc.ok {
			t.Errorf("status %s → %s: got %t", tc.from, tc.to, got)
		}
	}
	for _, tc := range []struct {
		from, to ReplacementPhase
		ok       bool
	}{
		{ReplaceStaging, ReplaceVerified, true},
		{ReplaceVerified, ReplaceDeletePending, true},
		{ReplaceStaging, ReplaceDeletePending, false}, // never delete before verification
		{ReplaceVerified, ReplaceDeleted, false},      // the uncertain step cannot be skipped
		{ReplaceDeleted, ReplaceFinalizing, false},
	} {
		if got := tc.from.CanBecome(tc.to); got != tc.ok {
			t.Errorf("replacement %q → %q: got %t", tc.from, tc.to, got)
		}
	}
	for _, tc := range []struct {
		from, to RemapPhase
		ok       bool
	}{
		{RemapCopying, RemapCopied, true},
		{RemapCopied, RemapBackupCopying, true},
		{RemapBackupVerified, RemapDeletePending, true},
		{RemapCopying, RemapDeletePending, false}, // never remove an unverified original
		{RemapBackupCopying, RemapDeletePending, false},
		{RemapDeletePending, RemapComplete, false},
	} {
		if got := tc.from.CanBecome(tc.to); got != tc.ok {
			t.Errorf("remap %q → %q: got %t", tc.from, tc.to, got)
		}
	}

	s := &Server{}
	j := &migrateJob{IndexCheckpoint: IndexCheckpoint{Status: StatusCompleted}, SourceIndex: "test"}
	if err := s.setStatus(j, StatusRunning); err == nil || j.Status != StatusCompleted {
		t.Fatalf("invalid transition applied: %v %s", err, j.Status)
	}
}

// A running migration uses the clients captured when it started, so a later
// change to the server's connections cannot redirect it mid-copy.
func TestRunningMigrationKeepsItsClusters(t *testing.T) {
	s, _, b := testServer(t)
	b.mu.Lock()
	b.blockBulkIndex = "test"
	b.bulkBlocked = make(chan struct{}, 1)
	b.mu.Unlock()
	if w := call(s, "/api/migrate", `{"indices":["test"]}`); w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	select {
	case <-b.bulkBlocked:
	case <-time.After(3 * time.Second):
		t.Fatal("copy never reached the bulk request")
	}
	s.connectionMu.Lock()
	s.conn.source, s.conn.target = nil, nil
	s.connectionMu.Unlock()
	if w := call(s, "/api/migrate/stop", `{}`); w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	st := waitMigration(t, s)
	if idx := st.Active.Indices[0]; idx.Status != StatusFailed || !strings.Contains(idx.Error, "stopped by operator") {
		t.Fatalf("run did not finish on its own clients: %s %q", idx.Status, idx.Error)
	}
}

// Continue reverifies completed indices by reading them in full. That must not
// hold the lock the status endpoint needs, or the UI freezes until it ends.
func TestStatusStaysReadableWhileContinueVerifies(t *testing.T) {
	s, a, b := testServer(t)
	a.indices["second"] = true
	b.mu.Lock()
	b.blockBulkIndex = "second"
	b.bulkBlocked = make(chan struct{}, 1)
	b.mu.Unlock()
	if w := call(s, "/api/migrate", `{"indices":["test","second"]}`); w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	select {
	case <-b.bulkBlocked:
	case <-time.After(3 * time.Second):
		t.Fatal("second index never reached the bulk request")
	}
	if w := call(s, "/api/migrate/stop", `{}`); w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if st := waitMigration(t, s); st.Active == nil || st.Active.Indices[0].Status != StatusCompleted {
		t.Fatalf("expected a completed first index to reverify: %+v", st.Active)
	}
	b.mu.Lock()
	b.blockBulkIndex = ""
	b.mu.Unlock()

	// Hold the reverification of "test" inside its first source search.
	verifying, release := make(chan struct{}), make(chan struct{})
	a.mu.Lock()
	a.afterSearch = func() { close(verifying); <-release }
	a.mu.Unlock()
	continued := make(chan *httptest.ResponseRecorder, 1)
	go func() { continued <- call(s, "/api/migrate/continue", `{}`) }()
	select {
	case <-verifying:
	case <-time.After(3 * time.Second):
		t.Fatal("Continue never started reverifying")
	}

	status := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		w := httptest.NewRecorder()
		s.handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "http://localhost:8080/api/migrate/status", nil))
		status <- w
	}()
	select {
	case w := <-status:
		if !strings.Contains(w.Body.String(), `"preparing":true`) {
			t.Errorf("status does not report the reverification: %s", w.Body.String())
		}
	case <-time.After(time.Second):
		close(release)
		t.Fatal("status blocked while Continue was reverifying")
	}
	// No second migration may start meanwhile.
	if busy := s.migrationBusy(); !busy.preparing || !busy.saved {
		t.Errorf("busy state during Continue: %+v", busy)
	}

	close(release)
	if w := <-continued; w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if done := waitMigration(t, s); done.Active != nil || len(done.History) != 1 {
		t.Fatalf("resume did not complete: %+v", done)
	}
	if s.migrationBusy().preparing {
		t.Fatal("preparing flag left set")
	}
}

func TestCheckCompatReportsMatchSwapAndOutage(t *testing.T) {
	source := ConnectionState{Host: "a", ClusterUUID: "source", ClusterName: "source"}
	dest := ConnectionState{Host: "b", ClusterUUID: "dest", ClusterName: "dest"}
	for _, tc := range []struct {
		name                         string
		saved                        ActiveMigration
		destDown                     bool
		compatible, swapped, current bool
	}{
		{"match", ActiveMigration{Source: source, Dest: dest}, false, true, false, true},
		{"swapped", ActiveMigration{Source: dest, Dest: source}, false, false, true, true},
		{"destination down", ActiveMigration{Source: source, Dest: dest}, true, false, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, _, b := testServer(t)
			b.failInfo = tc.destDown
			s.SetActiveMigration(&tc.saved)
			w := httptest.NewRecorder()
			s.handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "http://localhost:8080/api/check-compat", nil))
			var resp struct {
				Compatible bool              `json:"compatible"`
				Swapped    bool              `json:"swapped"`
				Dest       clusterComparison `json:"dest"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil || w.Code != 200 {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
			if resp.Compatible != tc.compatible || resp.Swapped != tc.swapped || (resp.Dest.Current != nil) != tc.current {
				t.Fatalf("unexpected comparison: %s", w.Body.String())
			}
			if resp.Dest.Saved.UUID != tc.saved.Dest.ClusterUUID || resp.Dest.Role != "destination" {
				t.Fatalf("saved identity not reported: %s", w.Body.String())
			}
		})
	}
}

// Handlers that rely on operationMu refuse to run without it, so a route
// registered outside connectionRequests fails loudly instead of racing.
func TestStateChangingHandlersRequireSerialization(t *testing.T) {
	s, _, _ := testServer(t)
	for name, handle := range map[string]http.HandlerFunc{
		"migrate":     s.handleMigrate,
		"continue":    s.handleMigrateContinue,
		"abandon":     s.handleMigrateAbandon,
		"test-source": s.handleTestSource,
	} {
		w := httptest.NewRecorder()
		handle(w, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"indices":["test"],"host":"http://x"}`)))
		if w.Code != http.StatusInternalServerError || !strings.Contains(w.Body.String(), "not serialized") {
			t.Errorf("%s ran without operationMu: %d %s", name, w.Code, w.Body.String())
		}
	}
	if s.GetState().Active != nil {
		t.Fatal("an unserialized request changed the migration state")
	}
}

func TestIndexListAndDetailServeTheRequestedSide(t *testing.T) {
	s, _, b := testServer(t)
	b.indices["only-on-target"] = true
	get := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		s.handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "http://localhost:8080"+path, nil))
		return w
	}
	if w := get("/api/indices/target"); w.Code != 200 || !strings.Contains(w.Body.String(), `"only-on-target"`) {
		t.Fatalf("target list: %d %s", w.Code, w.Body.String())
	}
	if w := get("/api/indices/source"); w.Code != 200 || strings.Contains(w.Body.String(), "only-on-target") || !strings.Contains(w.Body.String(), `"test"`) {
		t.Fatalf("source list: %d %s", w.Code, w.Body.String())
	}
	if w := get("/api/indices/detail/source/test"); w.Code != 200 || !strings.Contains(w.Body.String(), `"settings"`) {
		t.Fatalf("detail: %d %s", w.Code, w.Body.String())
	}
	if w := get("/api/indices/detail/target/"); w.Code != http.StatusBadRequest {
		t.Fatalf("missing name accepted: %d", w.Code)
	}
}
