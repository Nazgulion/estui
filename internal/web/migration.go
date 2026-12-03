package web

import (
	"context"
	"errors"
	"fmt"
	"time"

	"estui/internal/elastic"
)

// startMigration runs jobs in the background against a fixed pair of
// clusters. The caller holds migrateMu.
func (s *Server) startMigration(clusters clusterPair, jobs []migrateJob) {
	ctx, cancel := context.WithCancel(context.Background())
	for i := range jobs {
		jobs[i].clusters = clusters
	}
	s.migrateJobs = jobs
	s.migrateActive = true
	s.migrateCancel = cancel
	done := make(chan struct{})
	s.migrateDone = done
	go func() {
		defer close(done)
		s.runMigration(ctx, jobs)
	}()
}

// runMigration copies indices in order and stops at the first failure, so one
// outage is not amplified across the remaining indices.
func (s *Server) runMigration(ctx context.Context, jobs []migrateJob) {
	defer s.finishRun(jobs)
	for i := range jobs {
		if ctx.Err() != nil {
			return // stopped before this index began; it stays queued for Continue
		}
		if err := s.runJob(ctx, &jobs[i]); err != nil {
			return
		}
	}
}

// finishRun archives a fully finished migration and releases the runner.
func (s *Server) finishRun(jobs []migrateJob) {
	s.migrateMu.Lock()
	defer s.migrateMu.Unlock()
	if s.migrateCancel != nil {
		s.migrateCancel()
		s.migrateCancel = nil
	}
	allDone := true
	for _, j := range jobs {
		allDone = allDone && j.Status.Finished()
	}
	if allDone {
		previous := s.GetState()
		s.CompleteMigration()
		if err := s.SaveState(); err != nil {
			s.restoreState(previous)
			s.Log.Error("migration", "save completion: %v", err)
		}
	}
	s.migrateActive = false
}

// runJob migrates one index and checkpoints the outcome. It returns the
// failure, if any, after recording it on the job.
func (s *Server) runJob(ctx context.Context, j *migrateJob) error {
	s.migrateMu.Lock()
	j.Error = ""
	s.migrateMu.Unlock()
	if err := s.setStatus(j, StatusRunning); err != nil {
		s.failJob(j, err)
		return err
	}
	s.jobLog(j, "starting migration")
	s.countSource(ctx, j)
	if err := s.updateStateFromJob(j); err != nil {
		s.failJob(j, err)
		return err
	}
	err := s.runIndexMigration(ctx, j)
	if err != nil && ctx.Err() != nil {
		err = fmt.Errorf("stopped by operator: %w", err)
	}
	if err != nil {
		s.failJob(j, err)
	}
	if saveErr := s.updateStateFromJob(j); saveErr != nil {
		s.failJob(j, saveErr)
		return saveErr
	}
	return err
}

// countSource records the source document total for progress display. A failed
// count is logged; the copy itself does not depend on it.
func (s *Server) countSource(ctx context.Context, j *migrateJob) {
	if j.Total > 0 {
		return
	}
	src, _ := j.clusters.ordered(j.Direction)
	countCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	count, err := src.Count(countCtx, j.SourceIndex)
	if err != nil {
		s.jobLog(j, "could not count source documents: %v", err)
		return
	}
	s.migrateMu.Lock()
	j.Total = count
	s.migrateMu.Unlock()
}

// runIndexMigration resumes an index from wherever its checkpoint left off.
func (s *Server) runIndexMigration(ctx context.Context, j *migrateJob) (err error) {
	src, dst := j.clusters.ordered(j.Direction)
	if j.Local && (j.TargetIndex == j.SourceIndex || j.FinalIndex != "") {
		return fmt.Errorf("same-cluster destination must differ from source and cannot overwrite")
	}
	defer s.restoreAfterIndex(src, dst, j, &err)

	if err := checkResumable(j); err != nil {
		return err
	}
	if j.Remap.enabled() && j.Remap.SourceDeleted {
		return s.completeDeletedRemap(ctx, src, dst, j)
	}
	detail, err := s.prepareSource(ctx, src, j)
	if err != nil {
		return err
	}
	switch {
	case !j.AllowLiveSource && j.Remap.enabled() && j.Remap.Phase != RemapCopying:
		return s.finishRemap(ctx, src, dst, j)
	case j.FinalIndex != "" && j.ReplacePhase != ReplaceStaging:
		return s.publishReplacement(ctx, src, dst, j)
	}
	if j.TaskID != "" {
		completed, err := s.resumeNativeTask(ctx, dst, j)
		if err != nil {
			return err
		}
		if completed {
			return s.completeTransfer(ctx, src, dst, j)
		}
	}
	return s.copyToNewDestination(ctx, src, dst, j, detail)
}

// checkResumable rejects checkpoints that must not be resumed automatically.
func checkResumable(j *migrateJob) error {
	if j.AllowLiveSource {
		if err := validateLiveJob(j); err != nil {
			return err
		}
	}
	if j.Remap.enabled() && j.Remap.Phase.Uncertain() {
		return fmt.Errorf("original deletion outcome is unknown; manual reconciliation required")
	}
	if j.TaskID != "" && j.SourceUUID == "" && !j.Remap.SourceDeleted {
		return fmt.Errorf("legacy native task lacks source identity; manual reconciliation is required")
	}
	return nil
}

// prepareSource verifies the source identity, records its original state, and
// makes it readable and (unless live copy was authorized) write-blocked.
// Validation happens before any destination mutation, including recovery.
func (s *Server) prepareSource(ctx context.Context, src *elastic.Client, j *migrateJob) (*elastic.IndexDetail, error) {
	detail, err := src.GetIndexDetail(ctx, j.SourceIndex)
	if err != nil {
		return nil, err
	}
	identity := elastic.SourceIdentity
	if j.AllowLiveSource {
		identity = elastic.ReadableSourceIdentity
	}
	sourceUUID, err := identity(detail)
	if err != nil {
		return nil, err
	}
	if j.SourceUUID != "" && j.SourceUUID != sourceUUID {
		return nil, fmt.Errorf("source index %s was replaced", j.SourceIndex)
	}
	status, err := previewIndexStatus(ctx, src, j.SourceIndex)
	if err != nil {
		return nil, err
	}
	s.migrateMu.Lock()
	j.SourceUUID = sourceUUID
	if j.SourceWriteBlocked == nil {
		blocked := elastic.WriteBlocked(detail)
		j.SourceWriteBlocked = &blocked
	}
	if j.SourceWasClosed == nil {
		closed := status == "close"
		j.SourceWasClosed = &closed
	}
	s.migrateMu.Unlock()
	// Checkpoint the original state before changing it.
	if err := s.updateStateFromJob(j); err != nil {
		return nil, err
	}
	if status == "close" {
		s.jobLog(j, "temporarily opening source; its original closed state is checkpointed and will be restored")
		if err := src.OpenIndex(ctx, j.SourceIndex); err != nil {
			return nil, err
		}
		if err := waitPreviewIndexOpen(ctx, src, j.SourceIndex); err != nil {
			return nil, err
		}
	}
	if j.AllowLiveSource {
		s.jobLog(j, "live copy authorized: no source write block or settings changes; temporarily opened sources will be closed afterward; later writes are not synchronized")
		return detail, nil
	}
	// The explicit block API waits for in-flight writes to drain.
	if err := src.BlockWrites(ctx, j.SourceIndex); err != nil {
		return nil, err
	}
	if err := src.RefreshIndex(ctx, j.SourceIndex); err != nil {
		return nil, err
	}
	return detail, nil
}

// restoreAfterIndex returns a temporarily opened source to its closed state
// and, after success, closes the destination and restores its write setting.
// Failures join the job's error.
func (s *Server) restoreAfterIndex(src, dst *elastic.Client, j *migrateJob, err *error) {
	if j.TaskID != "" || j.ReindexUncertain {
		return
	}
	cleanup, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if !j.Remap.SourceDeleted && !j.Remap.Phase.Uncertain() && j.SourceWasClosed != nil && *j.SourceWasClosed && j.SourceUUID != "" {
		*err = errors.Join(*err, closeOwned(cleanup, src, j.SourceIndex, j.SourceUUID))
	}
	if *err == nil && (j.Status == StatusCompleted || j.Status == StatusCopiedLive) {
		*err = closeOwned(cleanup, dst, j.TargetIndex, j.TargetUUID)
		if *err == nil {
			*err = restoreDestinationWriteBlock(cleanup, dst, j.TargetIndex, j.TargetUUID, j.SourceWriteBlocked)
		}
	}
}

// closeOwned closes an index only if it is still the one this migration recorded.
func closeOwned(ctx context.Context, c *elastic.Client, name, uuid string) error {
	actual, err := migrationIndexUUID(ctx, c, name)
	if err != nil {
		return err
	}
	if uuid == "" || actual != uuid {
		return fmt.Errorf("index %s replaced; refusing to close", name)
	}
	return c.CloseIndex(ctx, name)
}

// resumeNativeTask follows a reindex task saved by an older version. It
// reports whether the task completed; a failed task falls back to a new copy.
func (s *Server) resumeNativeTask(ctx context.Context, dst *elastic.Client, j *migrateJob) (bool, error) {
	actual, err := migrationIndexUUID(ctx, dst, j.TargetIndex)
	if err != nil {
		return false, err
	}
	if actual != j.TargetUUID || j.TargetUUID == "" {
		return false, fmt.Errorf("destination %s was replaced since this migration", j.TargetIndex)
	}
	task, err := s.pollMigrationTask(ctx, dst, j)
	if err != nil {
		return false, err
	}
	if task.Status == "completed" {
		return true, nil
	}
	s.jobLog(j, "saved native task failed; retaining partial index and starting a fresh copy")
	return false, s.updateStateFromJob(j)
}

// copyToNewDestination creates the destination index, copies every matching
// document through the configured source connection, and verifies the result.
func (s *Server) copyToNewDestination(ctx context.Context, src, dst *elastic.Client, j *migrateJob, detail *elastic.IndexDetail) error {
	if j.Remap.enabled() {
		mapping, err := decodeMapping(j.Remap.Options.Mapping, j.SourceIndex)
		if err != nil {
			return err
		}
		remapped := *detail
		remapped.Mappings = mapping
		detail = &remapped
	}
	if err := s.prepareDestination(ctx, dst, j, detail); err != nil {
		return err
	}
	if j.Status == StatusSkipped {
		return nil
	}
	if j.Remap.enabled() {
		if err := checkRemapMapping(ctx, dst, j); err != nil {
			return err
		}
	}
	// A destination-side remote reindex address cannot be proven to refer to the
	// same source from this process, so documents always flow through estui.
	s.jobLog(j, "copying through the configured source connection")
	if err := s.copyDocuments(ctx, src, dst, j); err != nil {
		return err
	}
	return s.completeTransfer(ctx, src, dst, j)
}

// prepareDestination makes sure the job owns a new, empty destination index.
func (s *Server) prepareDestination(ctx context.Context, dst *elastic.Client, j *migrateJob, detail *elastic.IndexDetail) error {
	status, err := dst.IndexStatus(ctx, j.TargetIndex)
	exists := err == nil && status != ""
	if err != nil && !isIndexNotFound(err) {
		return err
	}
	if exists {
		skip, err := s.moveOffExistingDestination(ctx, dst, j)
		if err != nil || skip {
			return err
		}
	}
	return s.createDestination(ctx, dst, j, detail)
}

func isIndexNotFound(err error) bool {
	return err != nil && errors.Is(err, elastic.ErrIndexNotFound)
}

// moveOffExistingDestination handles a destination name that is already taken:
// skip it when no new name was authorized, or retain it and pick a fresh name.
// Existing data is never reused or deleted here.
func (s *Server) moveOffExistingDestination(ctx context.Context, dst *elastic.Client, j *migrateJob) (skip bool, err error) {
	if j.TargetUUID != "" {
		actual, err := migrationIndexUUID(ctx, dst, j.TargetIndex)
		if err != nil {
			return false, err
		}
		if actual != j.TargetUUID {
			return false, fmt.Errorf("destination %s was replaced since this migration", j.TargetIndex)
		}
	}
	if j.Remap.enabled() && !j.Resume {
		return false, fmt.Errorf("planned destination appeared after confirmation; refusing to reuse it")
	}
	if !j.Overwrite && !j.Resume && !j.Local && j.FinalIndex == "" {
		if err := s.setStatus(j, StatusSkipped); err != nil {
			return false, err
		}
		s.jobLog(j, "skipped existing destination; no index was changed")
		return true, nil
	}
	previous := j.TargetIndex
	next, err := newCopyName(j.SourceIndex, j.Local)
	if err != nil {
		return false, err
	}
	s.migrateMu.Lock()
	if j.TargetUUID != "" {
		j.RetainedTargets = append(j.RetainedTargets, previous)
	}
	j.TargetIndex, j.TargetUUID = next, ""
	j.Progress, j.Total = 0, 0
	j.VerifiedHash, j.VerifiedCount = "", 0
	j.CapturedHash, j.CapturedCount = "", 0
	s.migrateMu.Unlock()
	s.jobLog(j, "preserved %s; new destination is %s", previous, j.TargetIndex)
	return false, nil
}

// createDestination creates the index and records its UUID as owned by the job.
func (s *Server) createDestination(ctx context.Context, dst *elastic.Client, j *migrateJob, detail *elastic.IndexDetail) error {
	// Persist the intended name before submitting a non-retried create request.
	if err := s.updateStateFromJob(j); err != nil {
		return err
	}
	if err := dst.CheckTemplates(ctx, j.TargetIndex); err != nil {
		return err
	}
	if err := dst.CreateIndexFromSource(ctx, j.TargetIndex, detail); err != nil {
		return err
	}
	actual, err := dst.GetIndexDetail(ctx, j.TargetIndex)
	if err != nil {
		return err
	}
	uuid, ok := elastic.Setting(actual, "uuid").(string)
	if !ok || uuid == "" {
		return fmt.Errorf("created index has no UUID")
	}
	s.migrateMu.Lock()
	j.TargetUUID = uuid
	s.migrateMu.Unlock()
	if err := s.updateStateFromJob(j); err != nil {
		return err
	}
	if len(actual.Aliases) != 0 || elastic.Setting(actual, "lifecycle.name") != nil {
		return fmt.Errorf("destination unexpectedly has aliases or lifecycle settings; copy stopped")
	}
	for _, key := range []string{"default_pipeline", "final_pipeline"} {
		if v := elastic.Setting(actual, key); v != nil && v != "_none" {
			return fmt.Errorf("destination unexpectedly has %s; copy stopped", key)
		}
	}
	return nil
}

// finishCopy write-blocks the destination and verifies it against the source.
func (s *Server) finishCopy(ctx context.Context, src, dst *elastic.Client, j *migrateJob) error {
	actual, err := migrationIndexUUID(ctx, dst, j.TargetIndex)
	if err != nil {
		return err
	}
	if j.TargetUUID == "" || actual != j.TargetUUID {
		return fmt.Errorf("destination identity changed before verification; refusing to block writes")
	}
	// Block before reading back so no outside writer can race the verification.
	if err := dst.BlockWrites(ctx, j.TargetIndex); err != nil {
		return err
	}
	s.jobLog(j, "verifying source and destination document IDs, routing, and contents")
	fingerprint, err := verifyCopy(ctx, src, dst, j.SourceIndex, j.TargetIndex, j.SourceUUID, j.TargetUUID, j.Query)
	if err != nil {
		return err
	}
	next := StatusCompleted
	switch {
	case j.FinalIndex != "" && j.ReplacePhase != ReplaceFinalizing && j.ReplacePhase != ReplaceComplete:
		next = StatusVerified // the staged copy still has to replace the original
	case j.Remap.enabled():
		next = StatusVerifying // backup or removal of the original may follow
	}
	if err := s.setStatus(j, next); err != nil {
		return err
	}
	s.migrateMu.Lock()
	j.VerifiedHash, j.VerifiedCount = fingerprint.Hash, fingerprint.Count
	j.Progress, j.Total = fingerprint.Count, fingerprint.Count
	s.migrateMu.Unlock()
	s.jobLog(j, "verified %d documents; destination %s remains write-blocked", fingerprint.Count, j.TargetIndex)
	return nil
}

func (s *Server) updateStateFromJob(j *migrateJob) error {
	s.storeJob(*j)
	if err := s.SaveState(); err != nil {
		s.Log.Error("web", "save state failed: %v", err)
		return err
	}
	return nil
}

func (s *Server) copyDocuments(ctx context.Context, src, dst *elastic.Client, j *migrateJob) error {
	ctx, cancel := context.WithCancel(ctx)
	docCh, errCh := src.ScrollAll(ctx, j.SourceIndex, 1000, j.Query)
	defer func() {
		cancel()
		// Wait for the producer to release its cursor, even when a bulk write fails.
		for range docCh {
		}
		for range errCh {
		}
	}()

	total := int64(0)
	lastLog := time.Now()
	var captured elastic.FingerprintAccumulator
	for batch := range docCh {
		if j.AllowLiveSource {
			if err := captured.Add(batch); err != nil {
				return err
			}
		}
		created, err := dst.BulkInsert(ctx, j.TargetIndex, batch)
		total += int64(created)
		s.migrateMu.Lock()
		j.Progress = total
		// Progress is reported through j.Progress; log only periodically.
		if time.Since(lastLog) >= progressStep {
			lastLog = time.Now()
			j.Logs = appendLog(j.Logs, fmt.Sprintf("[%s] transferred %d docs...", lastLog.Format("15:04:05"), total))
		}
		s.migrateMu.Unlock()
		if err != nil {
			return fmt.Errorf("bulk insert: %w", err)
		}
	}

	for err := range errCh {
		if err != nil {
			return err
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}

	s.migrateMu.Lock()
	j.Progress = total
	j.Total = total
	if j.AllowLiveSource {
		fp := captured.Result()
		j.CapturedHash, j.CapturedCount = fp.Hash, fp.Count
	}
	s.migrateMu.Unlock()
	return nil
}

func (s *Server) failJob(j *migrateJob, err error) {
	s.migrateMu.Lock()
	defer s.migrateMu.Unlock()
	j.Status, j.Error = StatusFailed, err.Error()
	j.Logs = appendLog(j.Logs, fmt.Sprintf("[%s] ERROR: %v", time.Now().Format("15:04:05"), err))
}

func (s *Server) jobLog(j *migrateJob, format string, args ...any) {
	s.migrateMu.Lock()
	defer s.migrateMu.Unlock()
	j.Logs = appendLog(j.Logs, fmt.Sprintf("[%s] %s", time.Now().Format("15:04:05"), fmt.Sprintf(format, args...)))
}

func migrationIndexUUID(ctx context.Context, client *elastic.Client, name string) (string, error) {
	detail, err := client.GetIndexDetail(ctx, name)
	if err != nil {
		return "", err
	}
	settings, _ := detail.Settings["index"].(map[string]any)
	uuid, _ := settings["uuid"].(string)
	if uuid == "" {
		return "", fmt.Errorf("destination %s has no index UUID; cannot checkpoint ownership", name)
	}
	return uuid, nil
}

func (s *Server) pollMigrationTask(ctx context.Context, dst *elastic.Client, j *migrateJob) (*elastic.MigrationTask, error) {
	taskID := j.TaskID
	for {
		task, err := dst.GetTaskStatus(ctx, taskID)
		if err != nil {
			return nil, fmt.Errorf("cannot verify native task %s; Continue will reconnect when the cluster is available: %w", taskID, err)
		}
		s.migrateMu.Lock()
		j.Progress, j.Total = task.Created+task.Updated+task.Deleted, task.Total
		if task.Status != "running" {
			j.TaskID = ""
		}
		// Completion is only recorded after independent verification.
		s.migrateMu.Unlock()
		if task.Status != "running" {
			s.jobLog(j, "native reindex %s: %d/%d docs", task.Status, j.Progress, j.Total)
			return task, nil
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(time.Second):
		}
	}
}
