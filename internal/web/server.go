package web

import (
	"context"
	"crypto/tls"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"estui/internal/config"
	"estui/internal/elastic"
	"estui/internal/logging"
	"estui/internal/systemd"
)

//go:embed all:static
var staticFiles embed.FS

type indexJSON struct {
	Name      string `json:"name"`
	Health    string `json:"health"`
	Status    string `json:"status"`
	DocCount  int64  `json:"doc_count"`
	SizeHuman string `json:"size_human"`
	SizeBytes *int64 `json:"size_bytes"`
	CreatedAt *int64 `json:"created_at"`
	Primary   int    `json:"primary"`
	Replica   int    `json:"replica"`
	UUID      string `json:"uuid"`
}

type detailJSON struct {
	Settings map[string]any `json:"settings"`
	Mappings map[string]any `json:"mappings"`
	Aliases  map[string]any `json:"aliases"`
}

type clusterInfo struct {
	Name    string `json:"name"`
	Healthy bool   `json:"healthy"`
}

type migrateRequest struct {
	AllowLiveSource bool                    `json:"allow_live_source,omitempty"`
	Remaps          map[string]RemapOptions `json:"remaps,omitempty"`
	CollisionAction string                  `json:"collision_action,omitempty"`
	OverwriteUUIDs  map[string]string       `json:"overwrite_uuids,omitempty"`
	SourceUUID      string                  `json:"source_uuid"`
	TargetUUID      string                  `json:"target_uuid"`
	Indices         []string                `json:"indices"`
	Overwrite       *bool                   `json:"overwrite,omitempty"`
	Description     string                  `json:"description,omitempty"`
	Query           string                  `json:"query,omitempty"`
	Direction       string                  `json:"direction,omitempty"`
}

// migrateJob is a running copy of one index. Its IndexCheckpoint is persisted
// after every state transition; the remaining fields are runtime-only.
type migrateJob struct {
	IndexCheckpoint
	SourceIndex string `json:"source_index"`
	Progress    int64  `json:"progress"`
	Total       int64  `json:"total"`

	Resume bool `json:"-"` // continue from the checkpoint rather than start fresh
	// Overwrite permits allocating a separate copy when the destination name
	// is taken. It never authorizes replacing an index.
	Overwrite bool   `json:"-"`
	Query     string `json:"-"`
	Direction string `json:"-"`
	// clusters is the connection pair captured when the run started.
	clusters clusterPair
}

type bulkRequest struct {
	// Side is the cluster to act on: "source" (Node A, the default) or
	// "target" (Node B).
	Side string `json:"side"`
	// ClusterUUID is the cluster the operator was looking at. SourceUUID is
	// its older name, accepted for Node A only.
	ClusterUUID string   `json:"cluster_uuid"`
	SourceUUID  string   `json:"source_uuid"`
	Indices     []string `json:"indices"`
}

type actionResult struct {
	Index string `json:"index"`
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
}

// Lock order: operationMu, then migrateMu, then stateMu. connectionMu is only
// held briefly, inside clients and setConnection, never while taking another.
type Server struct {
	// operationMu serializes every state-changing (POST) request; see
	// connectionRequests. Planning, Continue and Abandon rely on it, rather
	// than on migrateMu, to keep a second migration from starting meanwhile.
	operationMu sync.Mutex

	// connectionMu guards conn.
	connectionMu sync.RWMutex
	conn         clusterPair

	// migrateMu guards the running jobs and every field of each *migrateJob.
	migrateMu     sync.Mutex
	migrateJobs   []migrateJob
	migrateActive bool
	migrateCancel context.CancelFunc
	// migrateDone is closed once the current run has checkpointed and ended.
	migrateDone <-chan struct{}
	// migratePreparing is set while a start or Continue is validating against
	// the clusters. That work runs without migrateMu, so status stays readable.
	migratePreparing bool

	// stateMu guards state, the in-memory copy of the checkpoint file.
	stateMu sync.Mutex
	state   MigrationState

	// known are all configured clusters (often none). Reconnecting to one of their hosts
	// reuses its credentials and TLS settings. Set before serving; read-only.
	known      []config.ESConnection
	ConfigPath string
	StatePath  string
	Log        *logging.Logger
	Port       int

	// Network access (see config.Config). The zero values serve plain HTTP on
	// 127.0.0.1 to localhost only, without a password.
	Listen       string
	AllowedHosts []string
	Password     string
	TLSCert      string
	TLSKey       string

	// shutdownGrace is how long requests may run on after a stop before their
	// contexts are cancelled; zero means 30s.
	shutdownGrace time.Duration
}

func New(source, target *elastic.Client, sourceCfg, targetCfg config.ESConnection, configPath string, log *logging.Logger, port int) *Server {
	configPath, _ = filepath.Abs(configPath)
	return &Server{
		conn:       clusterPair{source: source, target: target, sourceCfg: sourceCfg, targetCfg: targetCfg},
		known:      []config.ESConnection{sourceCfg, targetCfg},
		ConfigPath: configPath,
		StatePath:  filepath.Join(filepath.Dir(configPath), "migration_state.json"),
		Log:        log,
		Port:       port,
	}
}

// AddConnections registers further configured clusters whose credentials are
// reused when the UI reconnects to their host. Call it before Run.
func (s *Server) AddConnections(conns ...config.ESConnection) {
	s.known = append(s.known, conns...)
}

// connectionFor returns the configured connection for host, including its
// credentials, or an anonymous connection when the host is not configured.
func (s *Server) connectionFor(host string) config.ESConnection {
	want := normalizeHost(host)
	current := s.clients()
	for _, c := range append([]config.ESConnection{current.sourceCfg, current.targetCfg}, s.known...) {
		if len(c.Hosts) == 1 && normalizeHost(c.Hosts[0]) == want {
			return c
		}
	}
	return config.ESConnection{Name: strings.TrimSpace(host), Hosts: []string{strings.TrimSpace(host)}}
}

func normalizeHost(host string) string {
	return strings.TrimRight(strings.ToLower(strings.TrimSpace(host)), "/")
}

func (s *Server) handler() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("/api/indices/source", s.handleIndices("source"))
	mux.HandleFunc("/api/indices/target", s.handleIndices("target"))
	mux.HandleFunc("/api/indices/detail/source/", s.handleIndexDetail("source"))
	mux.HandleFunc("/api/indices/detail/target/", s.handleIndexDetail("target"))
	mux.HandleFunc("/api/indices/delete", s.indexAction("delete", (*elastic.Client).DeleteIndex))
	mux.HandleFunc("/api/indices/open", s.indexAction("open", (*elastic.Client).OpenIndex))
	mux.HandleFunc("/api/indices/close", s.indexAction("close", (*elastic.Client).CloseIndex))
	mux.HandleFunc("/api/clusters", s.handleClusters)
	mux.HandleFunc("/api/disk", s.handleDisk)
	mux.HandleFunc("/api/migrate", s.handleMigrate)
	mux.HandleFunc("/api/migrate/status", s.handleMigrateStatus)
	mux.HandleFunc("/api/migrate/continue", s.handleMigrateContinue)
	mux.HandleFunc("/api/migrate/stop", s.handleMigrateStop)
	mux.HandleFunc("/api/migrate/abandon", s.handleMigrateAbandon)
	mux.HandleFunc("/api/migrate/state", s.handleMigrateState)
	mux.HandleFunc("/api/preview-query", s.handlePreviewQuery)
	mux.HandleFunc("/api/test-source", s.handleTestSource)
	mux.HandleFunc("/api/test-dest", s.handleTestDest)
	mux.HandleFunc("/api/check-compat", s.handleCheckCompat)

	mux.Handle("/", staticHandler())

	warn := func(format string, args ...any) { s.Log.Warn("web", format, args...) }
	return knownHosts(s.Port, s.AllowedHosts, passwordRequired(s.Password, warn, s.connectionRequests(mux)))
}

// contentSecurityPolicy allows only this origin's scripts, styles and API. The
// UI build has no inline scripts or styles, so nothing else is needed.
const contentSecurityPolicy = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
	"connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

// staticHandler serves the embedded UI build (web/, built into static/).
// Hashed assets never change and are cached permanently; index.html is always
// revalidated so a new binary's UI loads immediately.
func staticHandler() http.Handler {
	staticFS, err := fs.Sub(staticFiles, "static")
	if err != nil {
		panic(err)
	}
	files := http.FileServer(http.FS(staticFS))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", contentSecurityPolicy)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		if strings.HasPrefix(r.URL.Path, "/assets/") {
			h.Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			h.Set("Cache-Control", "no-cache")
		}
		files.ServeHTTP(w, r)
	})
}

func (s *Server) listenAddress() string {
	host := s.Listen
	if host == "" {
		host = "127.0.0.1"
	}
	return net.JoinHostPort(host, fmt.Sprint(s.Port))
}

// Run serves the dashboard until ctx is cancelled, then shuts down cleanly
// (see shutdown). It returns an error only if serving could not start or
// failed.
func (s *Server) Run(ctx context.Context) error {
	release, err := acquireProcessLock(s.StatePath)
	if err != nil {
		return err
	}
	defer release()
	if err := s.LoadState(); err != nil {
		return fmt.Errorf("load migration state: %w", err)
	}
	// Clusters are usually connected later, from the UI. Until the preview's
	// cluster is, every change except connecting is refused (connectionRequests).
	if err := s.recoverPreview(); errors.Is(err, elastic.ErrNotConnected) {
		s.Log.Warn("preview", "%v", err)
	} else if err != nil {
		return fmt.Errorf("restore interrupted preview: %w", err)
	}
	// Every request's context derives from requests, which shutdown cancels,
	// so long work such as Continue's reverification stops on a service stop.
	requests, stopRequests := context.WithCancel(context.Background())
	defer stopRequests()
	server := &http.Server{
		Handler:           s.handler(),
		ReadHeaderTimeout: 10 * time.Second,
		BaseContext:       func(net.Listener) context.Context { return requests },
	}
	scheme := "http"
	if s.TLSCert != "" {
		cert, err := tls.LoadX509KeyPair(s.TLSCert, s.TLSKey)
		if err != nil {
			return fmt.Errorf("load tls_cert and tls_key: %w", err)
		}
		server.TLSConfig = &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12}
		scheme = "https"
	}
	listener, err := net.Listen("tcp", s.listenAddress())
	if err != nil {
		return err
	}
	address := scheme + "://" + listener.Addr().String()
	served := make(chan error, 1)
	go func() {
		if server.TLSConfig != nil {
			served <- server.ServeTLS(listener, "", "")
		} else {
			served <- server.Serve(listener)
		}
	}()
	s.Log.Info("web", "starting server on %s", address)
	if !config.IsLoopback(strings.Trim(s.Listen, "[]")) && s.Listen != "" {
		s.Log.Info("web", "reachable from the network as %s (password required)", strings.Join(s.AllowedHosts, ", "))
		if scheme == "http" {
			s.Log.Warn("web", "serving plain HTTP: the dashboard password and cluster data cross the network unencrypted; set tls_cert and tls_key, or put a TLS proxy in front")
		}
	}
	s.notify("READY=1\nSTATUS=Serving on " + address)

	select {
	case err := <-served:
		return err
	case <-ctx.Done():
	}
	s.shutdown(server, stopRequests)
	return nil
}

// shutdown stops taking requests and gives those in progress a grace period
// to finish. Then it cancels the ones still running, such as Continue's
// reverification, which restore any index they opened as they return. Last,
// it stops a running migration at a resumable checkpoint, as the Stop button
// does: a delete or clone underway completes first. The service manager's stop
// timeout is the backstop.
func (s *Server) shutdown(server *http.Server, stopRequests context.CancelFunc) {
	s.notify("STOPPING=1\nSTATUS=Shutting down")
	s.Log.Info("web", "shutting down")
	grace := s.shutdownGrace
	if grace == 0 {
		grace = 30 * time.Second
	}
	waiting, cancel := context.WithTimeout(context.Background(), grace)
	defer cancel()
	if err := server.Shutdown(waiting); err != nil {
		s.Log.Warn("web", "requests still running after %s; cancelling them", grace)
	}
	stopRequests()
	// State-changing requests hold operationMu throughout, so holding it
	// means none is running, and any migration they started is visible.
	s.operationMu.Lock()
	defer s.operationMu.Unlock()
	s.migrateMu.Lock()
	stop, done := s.migrateCancel, s.migrateDone
	s.migrateMu.Unlock()
	if stop != nil {
		s.notify("STATUS=Stopping the running migration at a resumable checkpoint")
		s.Log.Info("migration", "stopping for shutdown; use Continue after restarting")
		stop()
		<-done
	}
	_ = server.Close()
	s.Log.Info("web", "stopped")
}

func (s *Server) notify(state string) {
	if err := systemd.Notify(state); err != nil {
		s.Log.Warn("web", "notify service manager: %v", err)
	}
}

// handleIndices lists the indices of one side ("source" or "target").
func (s *Server) handleIndices(side string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		client, _ := s.clients().side(side)
		indices, err := client.ListIndices(ctx)
		if err != nil {
			httpJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		httpJSON(w, http.StatusOK, toIndexJSON(indices))
	}
}

// handleIndexDetail returns one index's settings, mappings and aliases from
// one side; the index name follows the route prefix.
func (s *Server) handleIndexDetail(side string) http.HandlerFunc {
	prefix := "/api/indices/detail/" + side + "/"
	return func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(r.URL.Path, prefix)
		if name == "" {
			httpJSON(w, http.StatusBadRequest, map[string]string{"error": "missing index name"})
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		client, _ := s.clients().side(side)
		detail, err := client.GetIndexDetail(ctx, name)
		if err != nil {
			httpJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		httpJSON(w, http.StatusOK, detailJSON{Settings: detail.Settings, Mappings: detail.Mappings, Aliases: detail.Aliases})
	}
}

func (s *Server) handleClusters(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	// Report each connection independently; an offline destination must not hide
	// a healthy source or prevent source-only index administration.
	conn := s.clients()
	var source, target *elastic.ClusterInfo
	var sourceErr, targetErr error
	var wg sync.WaitGroup
	wg.Add(2)
	go func() { defer wg.Done(); source, sourceErr = conn.source.GetClusterInfo(ctx) }()
	go func() { defer wg.Done(); target, targetErr = conn.target.GetClusterInfo(ctx) }()
	wg.Wait()
	errs := map[string]string{}
	if sourceErr != nil {
		errs["source"] = sourceErr.Error()
	}
	if targetErr != nil {
		errs["target"] = targetErr.Error()
	}
	// Configured addresses are reported even when a cluster is unreachable, so
	// the UI can offer them for reconnecting.
	hosts := map[string]string{}
	if len(conn.sourceCfg.Hosts) > 0 {
		hosts["source"] = conn.sourceCfg.Hosts[0]
	}
	if len(conn.targetCfg.Hosts) > 0 {
		hosts["target"] = conn.targetCfg.Hosts[0]
	}
	httpJSON(w, 200, map[string]any{"source": source, "target": target, "errors": errs, "hosts": hosts})
}

func (s *Server) handleDisk(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	// Like handleClusters, each side is reported on its own: working on one
	// cluster needs no second one.
	conn := s.clients()
	var source, target *elastic.DiskStats
	var sourceErr, targetErr error
	var wg sync.WaitGroup
	wg.Add(2)
	go func() { defer wg.Done(); source, sourceErr = conn.source.GetDiskStats(ctx) }()
	go func() { defer wg.Done(); target, targetErr = conn.target.GetDiskStats(ctx) }()
	wg.Wait()
	errs := map[string]string{}
	if sourceErr != nil {
		errs["source"] = sourceErr.Error()
	}
	if targetErr != nil {
		errs["target"] = targetErr.Error()
	}
	httpJSON(w, 200, map[string]any{"source": source, "target": target, "errors": errs})
}

// indexAction applies one operation to each named index on one side. The
// caller must name the cluster it displayed, so a reconnect between viewing and
// confirming never sends the action to another cluster.
func (s *Server) indexAction(name string, op func(*elastic.Client, context.Context, string) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			httpJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
			return
		}
		var req bulkRequest
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
			httpJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON"})
			return
		}
		if err := validateIndexNames(req.Indices); err != nil {
			httpJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		side := req.Side
		if side == "" {
			side = "source"
		}
		if side != "source" && side != "target" {
			httpJSON(w, http.StatusBadRequest, map[string]string{"error": `side must be "source" or "target"`})
			return
		}
		node := map[string]string{"source": "Node A", "target": "Node B"}[side]
		expected := req.ClusterUUID
		if expected == "" && side == "source" {
			expected = req.SourceUUID
		}
		if expected == "" {
			httpJSON(w, http.StatusBadRequest, map[string]string{"error": "cluster_uuid is required; reload before applying this action"})
			return
		}
		client, _ := s.clients().side(side)
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		info, err := client.ClusterIdentity(ctx)
		cancel()
		if err != nil || info.ClusterUUID != expected {
			httpJSON(w, http.StatusConflict, map[string]string{"error": node + " connection changed; reload before applying this action"})
			return
		}
		results := make([]actionResult, len(req.Indices))
		for i, index := range req.Indices {
			ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
			err := op(client, ctx, index)
			cancel()
			results[i] = actionResult{Index: index, OK: err == nil}
			if err != nil {
				results[i].Error = err.Error()
				s.Log.Warn("web", "%s %s on %s failed: %v", name, index, node, err)
			}
		}
		httpJSON(w, http.StatusOK, map[string]any{"results": results})
	}
}

func toIndexJSON(indices []elastic.IndexInfo) []indexJSON {
	result := make([]indexJSON, len(indices))
	for i, idx := range indices {
		result[i] = indexJSON{
			Name:      idx.Name,
			Health:    idx.Health,
			Status:    idx.Status,
			DocCount:  idx.DocCount,
			SizeHuman: idx.SizeHuman,
			SizeBytes: idx.SizeBytes,
			CreatedAt: idx.CreatedAt,
			Primary:   idx.Primary,
			Replica:   idx.Replica,
			UUID:      idx.UUID,
		}
	}
	return result
}

func httpJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(data)
}
