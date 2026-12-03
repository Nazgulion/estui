package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"estui/internal/config"
	"estui/internal/elastic"
)

// apiError is a request failure with the HTTP status and JSON body to return.
type apiError struct {
	status int
	body   map[string]any
}

func (e *apiError) Error() string { return fmt.Sprint(e.body["error"]) }

func failf(status int, format string, args ...any) *apiError {
	return &apiError{status: status, body: map[string]any{"error": fmt.Sprintf(format, args...)}}
}

// writeError writes an apiError as-is and any other error as a 500.
func writeError(w http.ResponseWriter, err error) {
	var api *apiError
	if errors.As(err, &api) {
		httpJSON(w, api.status, api.body)
		return
	}
	httpJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
}

const (
	directionForward = "source->target"
	directionReverse = "target->source"
)

// clusterPair is a snapshot of the two active connections. Every request and
// every migration works on one snapshot, so a reconnect can never switch the
// cluster underneath an operation that has already started.
type clusterPair struct {
	source, target       *elastic.Client
	sourceCfg, targetCfg config.ESConnection
}

// clients returns the current connections. It is the only way to read them
// outside connectionMu; setConnection is the only way to change them.
func (s *Server) clients() clusterPair {
	s.connectionMu.RLock()
	defer s.connectionMu.RUnlock()
	return s.conn
}

// setConnection makes client the active connection for side.
func (s *Server) setConnection(side string, client *elastic.Client, cfg config.ESConnection) {
	s.connectionMu.Lock()
	defer s.connectionMu.Unlock()
	if side == "target" {
		s.conn.target, s.conn.targetCfg = client, cfg
	} else {
		s.conn.source, s.conn.sourceCfg = client, cfg
	}
}

// side returns the client and configuration shown as "source" or "target".
func (p clusterPair) side(name string) (*elastic.Client, config.ESConnection) {
	if name == "target" {
		return p.target, p.targetCfg
	}
	return p.source, p.sourceCfg
}

func (p clusterPair) sourceHost() string { return singleHost(p.sourceCfg) }
func (p clusterPair) targetHost() string { return singleHost(p.targetCfg) }

// singleHost returns the connection's host, or "" unless it has exactly one:
// recorded identities and credential reuse require an unambiguous endpoint.
func singleHost(c config.ESConnection) string {
	if len(c.Hosts) != 1 {
		return ""
	}
	return c.Hosts[0]
}

// ordered returns the clients in copy order for a migration direction.
func (p clusterPair) ordered(direction string) (src, dst *elastic.Client) {
	if direction == directionReverse {
		return p.target, p.source
	}
	return p.source, p.target
}

// handleMigrate validates a migration request, records the plan as the active
// checkpoint, and starts copying in the background.
func (s *Server) handleMigrate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
		return
	}
	if !s.serialized(w) {
		return
	}
	req, err := decodeMigrateRequest(w, r)
	if err != nil {
		writeError(w, err)
		return
	}

	if busy := s.migrationBusy(); busy.active || busy.saved {
		writeError(w, failf(http.StatusConflict, "continue or abandon the existing migration first"))
		return
	}
	done := s.beginPreparing()
	defer done()
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	plan, err := s.planMigration(ctx, req)
	if err != nil {
		writeError(w, err)
		return
	}
	s.migrateMu.Lock()
	defer s.migrateMu.Unlock()
	s.SetActiveMigration(plan.activeMigration())
	if err := s.SaveState(); err != nil {
		s.SetActiveMigration(nil)
		writeError(w, fmt.Errorf("save migration: %w", err))
		return
	}
	s.startMigration(plan.clusters, plan.jobs)
	httpJSON(w, http.StatusOK, map[string]string{"status": "started", "count": fmt.Sprint(len(plan.jobs))})
}

// decodeMigrateRequest checks everything that does not need a cluster.
func decodeMigrateRequest(w http.ResponseWriter, r *http.Request) (migrateRequest, error) {
	var req migrateRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<20)).Decode(&req); err != nil {
		return req, failf(http.StatusBadRequest, "invalid JSON")
	}
	if len(req.Indices) == 0 {
		return req, failf(http.StatusBadRequest, "no indices provided")
	}
	if req.AllowLiveSource {
		if req.CollisionAction == "overwrite" {
			return req, failf(http.StatusBadRequest, "live copy cannot overwrite existing destinations; choose a separate copy")
		}
		for _, plan := range req.Remaps {
			if plan.OriginalAction != "" && plan.OriginalAction != "keep" {
				return req, failf(http.StatusBadRequest, "live copy requires keeping the original; source backup/removal is not permitted")
			}
		}
	}
	if req.Direction != "" && req.Direction != directionForward && req.Direction != directionReverse {
		return req, failf(http.StatusBadRequest, "invalid migration direction")
	}
	return req, nil
}

// migrationPlan is a validated request resolved against the live clusters.
type migrationPlan struct {
	req              migrateRequest
	clusters         clusterPair
	srcInfo, tgtInfo *elastic.ClusterInfo
	local            bool
	action           string            // collision action: "", rename, overwrite or skip
	selected         map[string]bool   // requested source indices
	sourceUUIDs      map[string]string // indices on the copy source, by name
	destUUIDs        map[string]string // indices on the copy destination, by name
	jobs             []migrateJob
}

func (s *Server) planMigration(ctx context.Context, req migrateRequest) (*migrationPlan, error) {
	p := &migrationPlan{req: req, clusters: s.clients()}
	var err error
	p.srcInfo, p.tgtInfo, err = s.validateClusters(ctx, p.clusters, nil)
	if err != nil {
		return nil, failf(http.StatusBadRequest, "%s", err)
	}
	if (req.SourceUUID != "" && req.SourceUUID != p.srcInfo.ClusterUUID) || (req.TargetUUID != "" && req.TargetUUID != p.tgtInfo.ClusterUUID) {
		return nil, failf(http.StatusConflict, "cluster connection changed since confirmation; reload before migrating")
	}
	if err := validateIndexNames(req.Indices); err != nil {
		return nil, failf(http.StatusBadRequest, "%s", err)
	}
	p.local = p.srcInfo.ClusterUUID == p.tgtInfo.ClusterUUID
	src, dst := p.clusters.ordered(req.Direction)
	for _, step := range []func() error{
		func() error { return p.loadSourceIndices(ctx, src) },
		p.validateRemaps,
		p.resolveCollisionAction,
		func() error { return p.loadDestinationIndices(ctx, dst) },
		p.reserveRemapNames,
		func() error { return p.buildJobs(ctx, dst) },
	} {
		if err := step(); err != nil {
			return nil, err
		}
	}
	return p, nil
}

// loadSourceIndices requires every selected index to exist, once, with a UUID.
func (p *migrationPlan) loadSourceIndices(ctx context.Context, src *elastic.Client) error {
	indices, err := src.ListIndices(ctx)
	if err != nil {
		return failf(http.StatusInternalServerError, "failed to list source indices: %s", err)
	}
	p.sourceUUIDs = make(map[string]string, len(indices))
	for _, idx := range indices {
		p.sourceUUIDs[idx.Name] = idx.UUID
	}
	p.selected = make(map[string]bool, len(p.req.Indices))
	var missing []string
	for _, name := range p.req.Indices {
		if p.selected[name] {
			return failf(http.StatusBadRequest, "duplicate index: %s", name)
		}
		p.selected[name] = true
		uuid, exists := p.sourceUUIDs[name]
		if !exists {
			missing = append(missing, name)
		} else if uuid == "" {
			return failf(http.StatusBadRequest, "source index UUID is unavailable: %s", name)
		}
	}
	if len(missing) > 0 {
		return &apiError{status: http.StatusBadRequest, body: map[string]any{
			"error":   "some indices do not exist on source cluster",
			"missing": missing,
			"hint":    "These indices may be on the destination cluster. Flip direction or select different indices.",
		}}
	}
	return nil
}

// validateRemaps requires a complete, confirmed plan for mapping reindexes.
func (p *migrationPlan) validateRemaps() error {
	req := p.req
	if len(req.Remaps) == 0 {
		return nil
	}
	if len(req.Remaps) != len(req.Indices) || req.SourceUUID != p.srcInfo.ClusterUUID || req.TargetUUID != p.tgtInfo.ClusterUUID || req.CollisionAction == "overwrite" {
		return failf(http.StatusBadRequest, "mapping plans require every selected index, confirmed cluster identities, and new destination names")
	}
	for name, options := range req.Remaps {
		if !p.selected[name] {
			return failf(http.StatusBadRequest, "mapping plan contains an unselected index")
		}
		validated, err := validateRemapOptions(name, options, req, p.sourceUUIDs[name])
		if err != nil {
			return failf(http.StatusBadRequest, "%s: %s", name, err)
		}
		req.Remaps[name] = validated
	}
	return nil
}

func (p *migrationPlan) resolveCollisionAction() error {
	p.action = p.req.CollisionAction
	// Legacy true only authorized a separate copy, never destructive replacement.
	if p.action == "" && p.req.Overwrite != nil && *p.req.Overwrite {
		p.action = "rename"
	}
	switch p.action {
	case "", "rename", "overwrite", "skip":
	default:
		return failf(http.StatusBadRequest, "invalid collision action")
	}
	if p.local && p.action == "overwrite" {
		return failf(http.StatusBadRequest, "same-cluster migration always uses a new prefixed index; overwrite is not allowed")
	}
	return nil
}

// loadDestinationIndices requires an explicit choice when names already exist.
func (p *migrationPlan) loadDestinationIndices(ctx context.Context, dst *elastic.Client) error {
	destinations, err := dst.ListIndices(ctx)
	if err != nil {
		return failf(http.StatusBadGateway, "%s", err)
	}
	p.destUUIDs = make(map[string]string, len(destinations))
	for _, idx := range destinations {
		p.destUUIDs[idx.Name] = idx.UUID
	}
	collisions := []string{}
	for _, name := range p.req.Indices {
		if _, ok := p.destUUIDs[name]; ok {
			collisions = append(collisions, name)
		}
	}
	if len(p.req.Remaps) == 0 && !p.local && len(collisions) > 0 && p.action == "" && p.req.Overwrite == nil {
		return &apiError{status: http.StatusConflict, body: map[string]any{"error": "destination indices already exist; choose overwrite or rename", "collisions": collisions}}
	}
	return nil
}

// reserveRemapNames requires every remap destination and backup to be new and distinct.
func (p *migrationPlan) reserveRemapNames() error {
	reservedDest, reservedBackup := map[string]bool{}, map[string]bool{}
	for _, o := range p.req.Remaps {
		_, exists := p.destUUIDs[o.Destination]
		if exists || reservedDest[o.Destination] || (p.local && p.selected[o.Destination]) {
			return failf(http.StatusConflict, "destination must be a new, distinct index: %s", o.Destination)
		}
		reservedDest[o.Destination] = true
		if strings.HasPrefix(o.OriginalAction, "backup") {
			_, exists := p.sourceUUIDs[o.BackupIndex]
			if exists || reservedBackup[o.BackupIndex] {
				return failf(http.StatusConflict, "backup must be a new, distinct index: %s", o.BackupIndex)
			}
			reservedBackup[o.BackupIndex] = true
		}
	}
	if p.local {
		for name := range reservedBackup {
			if reservedDest[name] {
				return failf(http.StatusConflict, "backup and destination names must differ")
			}
		}
	}
	return nil
}

// allowNewName is the internal permission to allocate a separate copy when a
// destination name is taken.
func (p *migrationPlan) allowNewName() bool { return p.action == "rename" }

func (p *migrationPlan) buildJobs(ctx context.Context, dst *elastic.Client) error {
	p.jobs = make([]migrateJob, len(p.req.Indices))
	for i, name := range p.req.Indices {
		job := migrateJob{
			IndexCheckpoint: IndexCheckpoint{AllowLiveSource: p.req.AllowLiveSource, SourceUUID: p.sourceUUIDs[name], TargetIndex: name, Status: StatusQueued, Local: p.local},
			SourceIndex:     name, Query: p.req.Query, Direction: p.req.Direction,
		}
		if options, ok := p.req.Remaps[name]; ok {
			job.TargetIndex = options.Destination
			job.Remap = RemapState{Options: options, Phase: RemapCopying}
			p.jobs[i] = job
			continue
		}
		job.Overwrite = p.allowNewName()
		_, exists := p.destUUIDs[name]
		if p.local || (exists && (p.action == "rename" || p.action == "overwrite")) {
			target, err := newCopyName(name, p.local)
			if err != nil {
				return err
			}
			job.TargetIndex = target
		}
		if !p.local && exists && p.action == "overwrite" {
			if err := p.authorizeOverwrite(ctx, dst, &job); err != nil {
				return err
			}
		}
		p.jobs[i] = job
	}
	return nil
}

// authorizeOverwrite stages a replacement only for the exact destination the
// operator confirmed, and only once its writers are stopped.
func (p *migrationPlan) authorizeOverwrite(ctx context.Context, dst *elastic.Client, job *migrateJob) error {
	name := job.SourceIndex
	expected := p.req.OverwriteUUIDs[name]
	if expected == "" || expected != p.destUUIDs[name] || p.req.SourceUUID != p.srcInfo.ClusterUUID || p.req.TargetUUID != p.tgtInfo.ClusterUUID {
		return failf(http.StatusConflict, "overwrite requires confirmation of the current clusters and destination index UUIDs; reload the dialog")
	}
	original, err := dst.GetIndexDetail(ctx, name)
	if err != nil || !elastic.WriteBlocked(original) {
		return failf(http.StatusConflict, "stop destination writers and write-block %s before confirming overwrite", name)
	}
	job.FinalIndex = name
	job.ReplaceUUID = expected
	job.ReplacePhase = ReplaceStaging
	return nil
}

func (p *migrationPlan) activeMigration() *ActiveMigration {
	allowNewName := p.allowNewName()
	active := &ActiveMigration{
		AllowLiveSource: p.req.AllowLiveSource,
		Description:     p.req.Description,
		Query:           p.req.Query,
		Direction:       p.req.Direction,
		Overwrite:       &allowNewName,
		Source:          ConnectionState{Host: p.clusters.sourceHost(), ClusterName: p.srcInfo.ClusterName, ClusterUUID: p.srcInfo.ClusterUUID},
		Dest:            ConnectionState{Host: p.clusters.targetHost(), ClusterName: p.tgtInfo.ClusterName, ClusterUUID: p.tgtInfo.ClusterUUID},
		Indices:         make([]IndexState, len(p.jobs)),
		StartedAt:       time.Now().Format(time.RFC3339),
	}
	// Document totals are counted by the migration goroutine, so planning does
	// not hold migrateMu across one request per selected index.
	for i, job := range p.jobs {
		active.Indices[i] = IndexState{IndexCheckpoint: job.IndexCheckpoint.clone(), Name: job.SourceIndex}
	}
	return active
}

// validateClusters checks both connections' identities and versions and, for
// a saved migration, that they are still the clusters it started with.
// Comparing UUIDs catches aliases and different nodes of the same cluster.
func (s *Server) validateClusters(ctx context.Context, pair clusterPair, saved *ActiveMigration) (*elastic.ClusterInfo, *elastic.ClusterInfo, error) {
	if pair.source == nil || pair.target == nil || pair.sourceHost() == "" || pair.targetHost() == "" {
		return nil, nil, fmt.Errorf("both cluster connections must be configured")
	}
	src, err := pair.source.ClusterIdentity(ctx)
	if err != nil {
		return nil, nil, fmt.Errorf("verify source cluster: %w", err)
	}
	dst, err := pair.target.ClusterIdentity(ctx)
	if err != nil {
		return nil, nil, fmt.Errorf("verify destination cluster: %w", err)
	}
	if src.ClusterUUID == "" || dst.ClusterUUID == "" || src.ClusterUUID == "_na_" || dst.ClusterUUID == "_na_" {
		return nil, nil, fmt.Errorf("both cluster UUIDs must be known before migrating")
	}
	if err := elastic.ValidateMigrationVersions(src.Version, dst.Version); err != nil {
		return nil, nil, err
	}
	if saved != nil && (src.ClusterUUID != saved.Source.ClusterUUID || dst.ClusterUUID != saved.Dest.ClusterUUID) {
		return nil, nil, fmt.Errorf("connected clusters do not match the saved migration; reconnect the original source and destination")
	}
	return src, dst, nil
}
