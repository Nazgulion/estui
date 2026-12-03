package web

import (
	"context"
	"crypto/rand"
	"fmt"
	"unicode/utf8"

	"estui/internal/elastic"
)

func newCopyName(source string, local bool) (string, error) {
	base := source
	for len(base) > 180 {
		_, size := utf8.DecodeLastRuneInString(base)
		base = base[:len(base)-size]
	}
	token := make([]byte, 8)
	if _, err := rand.Read(token); err != nil {
		return "", err
	}
	if local {
		return fmt.Sprintf("reindex_%s_%x", base, token), nil
	}
	return fmt.Sprintf("%s_reindex_%x", base, token), nil
}

func (s *Server) completeTransfer(ctx context.Context, src, dst *elastic.Client, j *migrateJob) error {
	if j.AllowLiveSource {
		return s.finishLiveCopy(ctx, src, dst, j)
	}
	if j.Remap.enabled() {
		return s.finishRemap(ctx, src, dst, j)
	}
	if err := s.finishCopy(ctx, src, dst, j); err != nil {
		return err
	}
	if j.FinalIndex == "" {
		return nil
	}
	s.migrateMu.Lock()
	j.StageIndex, j.StageUUID = j.TargetIndex, j.TargetUUID
	s.migrateMu.Unlock()
	if err := s.setReplacePhase(j, ReplaceVerified); err != nil {
		return err
	}
	return s.publishReplacement(ctx, src, dst, j)
}

// Destruction is a single explicitly authorized transition. An ambiguous delete
// or clone is never reissued by Continue, even after a process crash.
func (s *Server) publishReplacement(ctx context.Context, src, dst *elastic.Client, j *migrateJob) error {
	if j.Local || j.FinalIndex != j.SourceIndex || j.StageIndex == j.FinalIndex || j.StageUUID == "" || j.ReplaceUUID == "" {
		return fmt.Errorf("invalid replacement checkpoint; refusing mutation")
	}
	if j.ReplacePhase.Uncertain() {
		return fmt.Errorf("replacement %s outcome is unknown; manual reconciliation required (verified copy: %s)", j.ReplacePhase, j.StageIndex)
	}
	fingerprint, err := verifyCopy(ctx, src, dst, j.SourceIndex, j.StageIndex, j.SourceUUID, j.StageUUID, j.Query)
	if err != nil {
		return err
	}
	if fingerprint.Hash != j.VerifiedHash || fingerprint.Count != j.VerifiedCount {
		return fmt.Errorf("staging copy no longer matches verified checkpoint")
	}
	if j.ReplacePhase == ReplaceVerified {
		if err := s.deleteReplacedDestination(ctx, dst, j); err != nil {
			return err
		}
	}
	if j.ReplacePhase == ReplaceDeleted {
		if err := s.cloneIntoFinalName(ctx, dst, j); err != nil {
			return err
		}
	}
	if j.ReplacePhase != ReplaceFinalizing && j.ReplacePhase != ReplaceComplete {
		return fmt.Errorf("unrecognized replacement phase %q", j.ReplacePhase)
	}
	if err := dst.WaitIndexGreen(ctx, j.TargetIndex); err != nil {
		return err
	}
	if err := s.finishCopy(ctx, src, dst, j); err != nil {
		return err
	}
	// Saved by the runner together with the completed status.
	s.migrateMu.Lock()
	defer s.migrateMu.Unlock()
	if !j.ReplacePhase.CanBecome(ReplaceComplete) {
		return fmt.Errorf("invalid replacement step for %s: %q → %q", j.SourceIndex, j.ReplacePhase, ReplaceComplete)
	}
	j.ReplacePhase = ReplaceComplete
	return nil
}

// deleteReplacedDestination deletes the confirmed destination, the only
// destructive migration step, once the staging copy is ready to clone.
func (s *Server) deleteReplacedDestination(ctx context.Context, dst *elastic.Client, j *migrateJob) error {
	// Clone's green-health prerequisite must be satisfied before deletion.
	if err := dst.WaitIndexGreen(ctx, j.StageIndex); err != nil {
		return err
	}
	original, err := dst.GetIndexDetail(ctx, j.FinalIndex)
	if err != nil {
		return err
	}
	if elastic.Setting(original, "uuid") != j.ReplaceUUID || !elastic.WriteBlocked(original) {
		return fmt.Errorf("confirmed destination changed or is writable; refusing overwrite")
	}
	// Pin the live clusters again before the only destructive migration operation.
	if _, _, err := s.validateClusters(ctx, j.clusters, s.GetState().Active); err != nil {
		return err
	}
	if err := s.setReplacePhase(j, ReplaceDeletePending); err != nil {
		return err
	}
	s.jobLog(j, "overwriting confirmed destination %s; verified copy retained at %s", j.FinalIndex, j.StageIndex)
	// Stop must not leave the deletion outcome unknown.
	if err := dst.DeleteIndex(context.WithoutCancel(ctx), j.FinalIndex); err != nil {
		return err
	}
	return s.setReplacePhase(j, ReplaceDeleted)
}

// cloneIntoFinalName recreates the final name from the verified staging copy.
// Clone creates it with a write block already installed, so there is no
// writable empty-index interval in which application writes can race the copy.
func (s *Server) cloneIntoFinalName(ctx context.Context, dst *elastic.Client, j *migrateJob) error {
	if err := s.setReplacePhase(j, ReplaceClonePending); err != nil {
		return err
	}
	if err := dst.CloneBlocked(context.WithoutCancel(ctx), j.StageIndex, j.FinalIndex); err != nil {
		return err
	}
	uuid, err := migrationIndexUUID(ctx, dst, j.FinalIndex)
	if err != nil {
		return err
	}
	s.migrateMu.Lock()
	j.RetainedTargets = append(j.RetainedTargets, j.StageIndex)
	j.TargetIndex, j.TargetUUID = j.FinalIndex, uuid
	s.migrateMu.Unlock()
	return s.setReplacePhase(j, ReplaceFinalizing)
}
