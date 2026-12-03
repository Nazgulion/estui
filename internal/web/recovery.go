package web

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"
)

// handleMigrateContinue revalidates a saved migration and resumes its
// unfinished indices. Finished indices are reverified against their saved
// fingerprints first; any checkpoint that needs manual reconciliation stops it.
func (s *Server) handleMigrateContinue(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
		return
	}
	if !s.serialized(w) {
		return
	}
	var req struct {
		AllowLiveSource bool `json:"allow_live_source"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&req); err != nil && err != io.EOF {
		writeError(w, failf(http.StatusBadRequest, "invalid Continue request"))
		return
	}
	if s.migrationBusy().active {
		writeError(w, failf(http.StatusConflict, "migration in progress"))
		return
	}
	st := s.GetState()
	if st.Active == nil {
		writeError(w, failf(http.StatusNotFound, "no active migration"))
		return
	}
	done := s.beginPreparing()
	defer done()
	clusters := s.clients()
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	if _, _, err := s.validateClusters(ctx, clusters, st.Active); err != nil {
		writeError(w, failf(http.StatusConflict, "%s", err))
		return
	}
	if req.AllowLiveSource && !st.Active.AllowLiveSource {
		if err := s.convertToLiveCopy(st.Active); err != nil {
			writeError(w, err)
			return
		}
	}
	// Reverification reads whole indices, so it is not bound by the 30s timeout.
	jobs, err := s.resumeJobs(r.Context(), clusters, st.Active)
	if err != nil {
		writeError(w, err)
		return
	}
	s.migrateMu.Lock()
	defer s.migrateMu.Unlock()
	if len(jobs) == 0 {
		s.CompleteMigration()
		if err := s.SaveState(); err != nil {
			s.restoreState(st)
			writeError(w, err)
			return
		}
		httpJSON(w, http.StatusOK, map[string]string{"status": "completed"})
		return
	}
	s.startMigration(clusters, jobs)
	httpJSON(w, http.StatusOK, map[string]string{"status": "started", "count": fmt.Sprint(len(jobs))})
}

// convertToLiveCopy records the operator's consent to finish a strict
// migration as a live copy. Only an unfinished, non-destructive plan may be
// converted: a mixed plan could otherwise modify a source while revalidating an
// older completed copy.
func (s *Server) convertToLiveCopy(a *ActiveMigration) error {
	for _, idx := range a.Indices {
		if !idx.AllowLiveSource && idx.Status.Finished() {
			return failf(http.StatusConflict, "cannot change a completed strict checkpoint to live copy; start a separate new migration")
		}
		if err := validateLiveJob(liveCheckpointJob(idx)); err != nil {
			return failf(http.StatusConflict, "%s", err)
		}
	}
	previous := s.GetState()
	a.AllowLiveSource = true
	for i := range a.Indices {
		a.Indices[i].AllowLiveSource = true
	}
	s.SetActiveMigration(a)
	if err := s.SaveState(); err != nil {
		s.restoreState(previous)
		return err
	}
	return nil
}

// resumeJobs reverifies finished indices and builds jobs for the rest.
func (s *Server) resumeJobs(ctx context.Context, clusters clusterPair, a *ActiveMigration) ([]migrateJob, error) {
	var jobs []migrateJob
	for _, idx := range a.Indices {
		if idx.Status.Finished() {
			if err := s.verifyFinished(ctx, clusters, a, idx); err != nil {
				return nil, failf(http.StatusConflict, "%s", err)
			}
			continue
		}
		if err := checkReconcilable(ctx, clusters, a, idx); err != nil {
			return nil, err
		}
		jobs = append(jobs, resumeJob(a, idx))
	}
	return jobs, nil
}

// checkReconcilable refuses to resume an index whose last destructive or
// native step has an unknown outcome.
func checkReconcilable(ctx context.Context, clusters clusterPair, a *ActiveMigration, idx IndexState) error {
	if idx.Remap.Phase.Uncertain() {
		return failf(http.StatusConflict, "original deletion outcome unknown for %s; manual reconciliation required; destination: %s; backup: %s", idx.Name, idx.TargetIndex, idx.Remap.BackupIndex)
	}
	if idx.ReplacePhase.Uncertain() {
		return failf(http.StatusConflict, "replacement outcome unknown for %s; manual reconciliation required; verified copy: %s", idx.Name, idx.StageIndex)
	}
	if idx.ReindexUncertain {
		return failf(http.StatusConflict, "native task outcome unknown for %s; inspect Elasticsearch before abandoning this migration", idx.Name)
	}
	if idx.TaskID != "" {
		_, dst := clusters.ordered(a.Direction)
		taskCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		if _, err := dst.GetTaskStatus(taskCtx, idx.TaskID); err != nil {
			return failf(http.StatusConflict, "native task %s cannot be verified", idx.TaskID)
		}
	}
	return nil
}

// resumeJob rebuilds a job from its checkpoint, queued for the runner.
func resumeJob(a *ActiveMigration, idx IndexState) migrateJob {
	job := migrateJob{
		IndexCheckpoint: idx.IndexCheckpoint.clone(),
		SourceIndex:     idx.Name,
		Resume:          idx.Status.Resumable(),
		// Old checkpoints without a choice default to skipping existing destinations.
		Overwrite: a.Overwrite != nil && *a.Overwrite,
		Query:     a.Query,
		Direction: a.Direction,
		Progress:  idx.Transferred,
		Total:     idx.DocsTotal,
	}
	job.TargetIndex = checkpointTarget(idx)
	job.Local = a.Source.ClusterUUID == a.Dest.ClusterUUID
	// A persisted checkpoint is rebuilt rather than transitioned: the process
	// that wrote "running" may have crashed mid-step.
	job.Status, job.Error = StatusQueued, ""
	return job
}

func checkpointTarget(idx IndexState) string {
	if idx.TargetIndex != "" {
		return idx.TargetIndex
	}
	return idx.Name
}

// handleMigrateStop cancels the running migration. The current index fails
// with a resumable checkpoint and cleanup (restoring closed indices, clearing
// scroll cursors) still runs. Steps whose outcome would become uncertain if
// interrupted, such as deleting an index, finish before the stop takes effect.
func (s *Server) handleMigrateStop(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
		return
	}
	s.migrateMu.Lock()
	defer s.migrateMu.Unlock()
	if !s.migrateActive || s.migrateCancel == nil {
		writeError(w, failf(http.StatusConflict, "no migration is running"))
		return
	}
	s.migrateCancel()
	s.Log.Info("migration", "stop requested by operator")
	httpJSON(w, http.StatusOK, map[string]string{"status": "stopping"})
}

// handleMigrateAbandon discards a saved migration after restoring any source
// it had temporarily opened. Unresolved destructive steps cannot be abandoned.
func (s *Server) handleMigrateAbandon(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
		return
	}
	// operationMu keeps a migration from starting while sources are restored,
	// so migrateMu is not held across those cluster calls.
	if !s.serialized(w) {
		return
	}
	if s.migrationBusy().active {
		writeError(w, failf(http.StatusConflict, "migration in progress"))
		return
	}
	previous := s.GetState()
	if previous.Active != nil {
		for _, idx := range previous.Active.Indices {
			if idx.Remap.Phase.Uncertain() || idx.ReindexUncertain || idx.TaskID != "" || idx.ReplacePhase.Uncertain() {
				writeError(w, failf(http.StatusConflict, "cannot abandon an unresolved native task or replacement request; reconcile its outcome first"))
				return
			}
		}
		if err := s.restoreAbandonedSources(r.Context(), previous.Active); err != nil {
			writeError(w, failf(http.StatusConflict, "cannot abandon before restoring source state: %s", err))
			return
		}
	}
	s.AbandonMigration()
	if err := s.SaveState(); err != nil {
		s.restoreState(previous)
		writeError(w, err)
		return
	}
	httpJSON(w, http.StatusOK, map[string]string{"status": "abandoned"})
}

// Abandon must not erase the only record that a source needs to be closed.
// Restore only the recorded cluster/index identities; retain the checkpoint on
// any failure so the operator can reconnect and retry safely.
func (s *Server) restoreAbandonedSources(ctx context.Context, a *ActiveMigration) error {
	side, saved := "source", a.Source
	if a.Direction == directionReverse {
		side, saved = "target", a.Dest
	}
	src, cfg := s.clients().side(side)
	checked := false
	for _, idx := range a.Indices {
		if idx.Remap.SourceDeleted || idx.SourceWasClosed == nil || !*idx.SourceWasClosed {
			continue
		}
		if !checked {
			if len(cfg.Hosts) != 1 || saved.ClusterUUID == "" {
				return fmt.Errorf("original source cluster identity is unavailable")
			}
			info, err := src.ClusterIdentity(ctx)
			if err != nil {
				return err
			}
			if info.ClusterUUID != saved.ClusterUUID {
				return fmt.Errorf("reconnect the original source cluster")
			}
			checked = true
		}
		if err := restoreClosed(ctx, src, idx.Name, idx.SourceUUID); err != nil {
			return err
		}
	}
	return nil
}

func (s *Server) handleMigrateState(w http.ResponseWriter, r *http.Request) {
	httpJSON(w, http.StatusOK, s.GetState())
}

func (s *Server) handleMigrateStatus(w http.ResponseWriter, r *http.Request) {
	s.migrateMu.Lock()
	defer s.migrateMu.Unlock()
	httpJSON(w, http.StatusOK, map[string]any{
		"active":    s.migrateActive,
		"preparing": s.migratePreparing,
		"jobs":      s.migrateJobs,
	})
}

// busyState reports what currently prevents starting a new migration.
type busyState struct {
	active    bool // jobs are running
	preparing bool // a start or Continue is validating against the clusters
	saved     bool // an unfinished migration is checkpointed
}

func (s *Server) migrationBusy() busyState {
	s.migrateMu.Lock()
	defer s.migrateMu.Unlock()
	return busyState{active: s.migrateActive, preparing: s.migratePreparing, saved: s.hasActiveMigration()}
}

// serialized reports whether the request holds operationMu, which
// connectionRequests takes for every POST. Starting, continuing and
// abandoning a migration and switching a connection rely on it instead of
// holding migrateMu across cluster calls, so a route that bypassed the
// middleware fails here rather than racing. TryLock cannot tell which request
// holds the lock; it catches a missing lock whenever no other POST is running.
func (s *Server) serialized(w http.ResponseWriter) bool {
	if !s.operationMu.TryLock() {
		return true
	}
	s.operationMu.Unlock()
	s.Log.Error("web", "state-changing request was not serialized by operationMu")
	writeError(w, failf(http.StatusInternalServerError, "internal error: request was not serialized"))
	return false
}

// beginPreparing marks a start or Continue as validating. The caller holds
// operationMu, which keeps any other migration request out until it returns;
// migrateMu is held only briefly so status polling is never blocked by
// cluster round trips or a full reverification.
func (s *Server) beginPreparing() (done func()) {
	s.migrateMu.Lock()
	s.migratePreparing = true
	s.migrateMu.Unlock()
	return func() {
		s.migrateMu.Lock()
		s.migratePreparing = false
		s.migrateMu.Unlock()
	}
}
