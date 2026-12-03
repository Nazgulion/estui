package web

import "fmt"

// The migration safety guarantees depend on which steps may follow which. All
// statuses and phases are typed and every change goes through a transition
// table, so an unexpected step fails the job instead of silently proceeding.
// Values are persisted as plain strings, so checkpoints stay compatible.

// JobStatus is the lifecycle of one index in a migration.
type JobStatus string

const (
	StatusQueued     JobStatus = "queued"
	StatusRunning    JobStatus = "running"
	StatusVerifying  JobStatus = "verifying" // copy verified; remap steps remain
	StatusVerified   JobStatus = "verified"  // staging copy verified; replacement remains
	StatusCompleted  JobStatus = "completed"
	StatusCopiedLive JobStatus = "copied_live"
	StatusSkipped    JobStatus = "skipped"
	StatusFailed     JobStatus = "failed"
	StatusAbandoned  JobStatus = "abandoned"
)

// Finished reports whether the index needs no further work.
func (s JobStatus) Finished() bool {
	return s == StatusCompleted || s == StatusCopiedLive || s == StatusSkipped
}

// Resumable reports whether Continue resumes an index from its checkpoint
// rather than starting it fresh.
func (s JobStatus) Resumable() bool {
	return s == StatusFailed || s == StatusRunning || s == StatusVerified || s == StatusVerifying
}

// Any status may become failed (for example when restoring a closed index
// fails after a copy completed) and any status may stay the same.
var statusTransitions = map[JobStatus][]JobStatus{
	StatusQueued:     {StatusRunning, StatusAbandoned},
	StatusRunning:    {StatusSkipped, StatusVerifying, StatusVerified, StatusCompleted, StatusCopiedLive, StatusQueued, StatusAbandoned},
	StatusVerifying:  {StatusCompleted, StatusQueued, StatusAbandoned},
	StatusVerified:   {StatusCompleted, StatusQueued, StatusAbandoned},
	StatusFailed:     {StatusQueued, StatusAbandoned},
	StatusCompleted:  {},
	StatusCopiedLive: {},
	StatusSkipped:    {},
	StatusAbandoned:  {},
}

// CanBecome reports whether next may follow s.
func (s JobStatus) CanBecome(next JobStatus) bool {
	if next == s || next == StatusFailed {
		return true
	}
	allowed, known := statusTransitions[s]
	if !known {
		return false
	}
	for _, candidate := range allowed {
		if candidate == next {
			return true
		}
	}
	return false
}

// ReplacementPhase tracks a staged overwrite of an existing destination.
type ReplacementPhase string

const (
	ReplaceNone          ReplacementPhase = ""
	ReplaceStaging       ReplacementPhase = "staging"
	ReplaceVerified      ReplacementPhase = "verified"
	ReplaceDeletePending ReplacementPhase = "delete_pending"
	ReplaceDeleted       ReplacementPhase = "deleted"
	ReplaceClonePending  ReplacementPhase = "clone_pending"
	ReplaceFinalizing    ReplacementPhase = "finalizing"
	ReplaceComplete      ReplacementPhase = "complete"
)

// Uncertain reports a destructive request whose outcome is unknown. It needs
// manual reconciliation and is never repeated automatically.
func (p ReplacementPhase) Uncertain() bool {
	return p == ReplaceDeletePending || p == ReplaceClonePending
}

var replacementTransitions = map[ReplacementPhase][]ReplacementPhase{
	ReplaceNone:          {ReplaceStaging},
	ReplaceStaging:       {ReplaceVerified},
	ReplaceVerified:      {ReplaceDeletePending},
	ReplaceDeletePending: {ReplaceDeleted},
	ReplaceDeleted:       {ReplaceClonePending},
	ReplaceClonePending:  {ReplaceFinalizing},
	ReplaceFinalizing:    {ReplaceComplete},
	ReplaceComplete:      {},
}

func (p ReplacementPhase) CanBecome(next ReplacementPhase) bool {
	return next == p || contains(replacementTransitions[p], next)
}

// RemapPhase tracks a reindex into a new mapping and the optional removal of
// the original index.
type RemapPhase string

const (
	RemapCopying        RemapPhase = "copying"
	RemapCopied         RemapPhase = "copied"
	RemapBackupCopying  RemapPhase = "backup_copying"
	RemapBackupVerified RemapPhase = "backup_verified"
	RemapDeletePending  RemapPhase = "delete_pending"
	RemapDeleted        RemapPhase = "deleted"
	RemapComplete       RemapPhase = "complete"
)

// Uncertain reports that the original's deletion outcome is unknown.
func (p RemapPhase) Uncertain() bool { return p == RemapDeletePending }

var remapTransitions = map[RemapPhase][]RemapPhase{
	RemapCopying:        {RemapCopied, RemapComplete}, // live copies keep the original
	RemapCopied:         {RemapBackupCopying, RemapDeletePending, RemapComplete},
	RemapBackupCopying:  {RemapBackupVerified},
	RemapBackupVerified: {RemapDeletePending},
	RemapDeletePending:  {RemapDeleted},
	RemapDeleted:        {RemapComplete},
	RemapComplete:       {},
}

func (p RemapPhase) CanBecome(next RemapPhase) bool {
	return next == p || contains(remapTransitions[p], next)
}

func contains[T comparable](list []T, value T) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

// setStatus moves a job to next, refusing transitions the table does not allow.
func (s *Server) setStatus(j *migrateJob, next JobStatus) error {
	s.migrateMu.Lock()
	defer s.migrateMu.Unlock()
	if !j.Status.CanBecome(next) {
		return fmt.Errorf("invalid status change for %s: %s → %s", j.SourceIndex, j.Status, next)
	}
	j.Status = next
	return nil
}

// setReplacePhase advances a staged overwrite and checkpoints it.
func (s *Server) setReplacePhase(j *migrateJob, next ReplacementPhase) error {
	s.migrateMu.Lock()
	if !j.ReplacePhase.CanBecome(next) {
		s.migrateMu.Unlock()
		return fmt.Errorf("invalid replacement step for %s: %q → %q", j.SourceIndex, j.ReplacePhase, next)
	}
	j.ReplacePhase = next
	s.migrateMu.Unlock()
	return s.updateStateFromJob(j)
}

// setRemapPhase advances a mapping reindex, marks the job as verifying and
// checkpoints it.
func (s *Server) setRemapPhase(j *migrateJob, next RemapPhase) error {
	s.migrateMu.Lock()
	if !j.Remap.Phase.CanBecome(next) {
		s.migrateMu.Unlock()
		return fmt.Errorf("invalid mapping-reindex step for %s: %q → %q", j.SourceIndex, j.Remap.Phase, next)
	}
	j.Remap.Phase = next
	s.migrateMu.Unlock()
	if err := s.setStatus(j, StatusVerifying); err != nil {
		return err
	}
	return s.updateStateFromJob(j)
}
