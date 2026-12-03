package web

import (
	"context"
	"errors"
	"fmt"
	"time"

	"estui/internal/elastic"
)

const liveCopyNotice = "Captured documents verified against destination; original source retained and its initial open/closed state restored on exit. Later source additions, updates and deletions are not synchronized. Current-source equality is not verified."

func validateLiveJob(j *migrateJob) error {
	if j.FinalIndex != "" || j.ReplacePhase != "" || j.ReplaceUUID != "" || j.StageIndex != "" || j.TaskID != "" || j.ReindexUncertain {
		return fmt.Errorf("live copy cannot overwrite a destination or resume a replacement/native task; use a separate new copy")
	}
	if j.Remap.enabled() && (j.Remap.Options.OriginalAction != "keep" || j.Remap.SourceDeleted || j.Remap.BackupIndex != "" || (j.Remap.Phase != RemapCopying && j.Remap.Phase != RemapComplete)) {
		return fmt.Errorf("live copy requires keeping the original; source backup/removal is not permitted")
	}
	if j.SourceIndex == j.TargetIndex && j.Local {
		return fmt.Errorf("live copy requires a separate destination index")
	}
	return nil
}

func liveCheckpointJob(idx IndexState) *migrateJob {
	return &migrateJob{IndexCheckpoint: idx.IndexCheckpoint.clone(), SourceIndex: idx.Name}
}

func verifyLiveSourceIdentity(ctx context.Context, src *elastic.Client, j *migrateJob) error {
	detail, err := src.GetIndexDetail(ctx, j.SourceIndex)
	if err != nil {
		return err
	}
	uuid, err := elastic.ReadableSourceIdentity(detail)
	if err != nil {
		return err
	}
	if j.SourceUUID == "" || uuid != j.SourceUUID {
		return fmt.Errorf("source identity changed during live copy")
	}
	return nil
}

func verifyCapturedDestination(ctx context.Context, dst *elastic.Client, j *migrateJob) (elastic.Fingerprint, error) {
	if j.CapturedHash == "" || j.CapturedCount < 0 {
		return elastic.Fingerprint{}, fmt.Errorf("live copy has no complete captured-document fingerprint; retry into a new destination")
	}
	if err := verifyIdentity(ctx, dst, j.TargetIndex, j.TargetUUID, false); err != nil {
		return elastic.Fingerprint{}, err
	}
	if err := dst.RefreshIndex(ctx, j.TargetIndex); err != nil {
		return elastic.Fingerprint{}, err
	}
	fp, err := dst.Fingerprint(ctx, j.TargetIndex, "")
	if err != nil {
		return fp, err
	}
	if fp.Hash != j.CapturedHash || fp.Count != j.CapturedCount {
		return fp, fmt.Errorf("captured-copy verification failed: captured count=%d hash=%s, destination count=%d hash=%s", j.CapturedCount, j.CapturedHash, fp.Count, fp.Hash)
	}
	if err := verifyIdentity(ctx, dst, j.TargetIndex, j.TargetUUID, false); err != nil {
		return fp, err
	}
	if j.Remap.enabled() {
		if err := checkRemapMapping(ctx, dst, j); err != nil {
			return fp, err
		}
	}
	return fp, nil
}

func (s *Server) finishLiveCopy(ctx context.Context, src, dst *elastic.Client, j *migrateJob) error {
	if err := validateLiveJob(j); err != nil {
		return err
	}
	uuid, err := migrationIndexUUID(ctx, dst, j.TargetIndex)
	if err != nil {
		return err
	}
	if j.TargetUUID == "" || uuid != j.TargetUUID {
		return fmt.Errorf("live-copy destination identity changed")
	}
	if err := dst.BlockWrites(ctx, j.TargetIndex); err != nil {
		return err
	}
	s.jobLog(j, "verifying destination IDs, routing and contents against the documents captured during copying; source writes are not frozen")
	fp, err := verifyCapturedDestination(ctx, dst, j)
	if err != nil {
		return err
	}
	if err := verifyLiveSourceIdentity(ctx, src, j); err != nil {
		return err
	}
	if err := s.setStatus(j, StatusCopiedLive); err != nil {
		return err
	}
	s.migrateMu.Lock()
	j.VerifiedHash, j.VerifiedCount = fp.Hash, fp.Count
	j.Progress, j.Total = fp.Count, fp.Count
	if j.Remap.enabled() {
		j.Remap.Phase = RemapComplete // live copies always keep the original
	}
	s.migrateMu.Unlock()
	s.jobLog(j, "%s", liveCopyNotice)
	return nil
}

func (s *Server) verifyFinishedLive(ctx context.Context, clusters clusterPair, a *ActiveMigration, idx IndexState) (err error) {
	if !idx.AllowLiveSource || idx.Status != StatusCopiedLive || idx.VerifiedHash == "" || idx.VerifiedHash != idx.CapturedHash || idx.VerifiedCount != idx.CapturedCount {
		return fmt.Errorf("invalid live-copy verification checkpoint")
	}
	j := liveCheckpointJob(idx)
	if err := validateLiveJob(j); err != nil {
		return err
	}
	src, dst := clusters.ordered(a.Direction)
	// A previous process may have stopped after opening the source. Restore
	// its checkpointed state even when completed-copy revalidation fails.
	defer func() {
		if idx.SourceWasClosed != nil && *idx.SourceWasClosed {
			cleanup, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			err = errors.Join(err, restoreClosed(cleanup, src, idx.Name, idx.SourceUUID))
		}
	}()
	if err := verifyLiveSourceIdentity(ctx, src, j); err != nil {
		return err
	}
	// Pin ownership before changing the destination. Legacy checkpoints without
	// the captured source setting retain the old requirement and blocked state.
	if err := verifyDestinationOwnership(ctx, dst, j.TargetIndex, j.TargetUUID); err != nil {
		return err
	}
	if j.SourceWriteBlocked == nil {
		if err := verifyIdentity(ctx, dst, j.TargetIndex, j.TargetUUID, false); err != nil {
			return err
		}
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		err = errors.Join(err, restoreClosed(cleanup, dst, j.TargetIndex, j.TargetUUID))
		if err == nil {
			err = restoreDestinationWriteBlock(cleanup, dst, j.TargetIndex, j.TargetUUID, j.SourceWriteBlocked)
		}
	}()
	if err := openBlocked(ctx, dst, j.TargetIndex); err != nil {
		return err
	}
	_, err = verifyCapturedDestination(ctx, dst, j)
	return err
}

// openBlocked leaves index open and write-blocked. The block is installed
// before a closed index is opened, then writes are drained with the block API,
// so nothing can be written between opening and verification.
func openBlocked(ctx context.Context, client *elastic.Client, index string) error {
	status, err := client.IndexStatus(ctx, index)
	if err != nil {
		return err
	}
	if status == "close" {
		if err := client.SetWriteBlock(ctx, index, true); err != nil {
			return err
		}
		if err := client.OpenIndex(ctx, index); err != nil {
			return err
		}
		if err := waitPreviewIndexOpen(ctx, client, index); err != nil {
			return err
		}
	}
	return client.BlockWrites(ctx, index)
}
