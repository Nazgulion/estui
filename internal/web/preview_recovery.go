package web

import (
	"context"
	"fmt"
	"time"

	"estui/internal/elastic"
)

// nodeName is the UI's name for a side.
func nodeName(side string) string {
	if side == "target" {
		return "Node B"
	}
	return "Node A"
}

type PreviewRecovery struct {
	Side        string `json:"side"`
	ClusterUUID string `json:"cluster_uuid"`
	Index       string `json:"index"`
	IndexUUID   string `json:"index_uuid"`
}

// Record the restoration obligation before opening a closed production index.
func (s *Server) acquirePreview(side, index string) (func() error, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	client, cfg := s.clients().side(side)
	if len(cfg.Hosts) != 1 {
		return nil, fmt.Errorf("preview requires a configured cluster")
	}
	info, err := client.ClusterIdentity(ctx)
	if err != nil {
		return nil, err
	}
	if info.ClusterUUID == "" || info.ClusterUUID == "_na_" {
		return nil, fmt.Errorf("preview cluster UUID is unknown")
	}
	uuid, err := migrationIndexUUID(ctx, client, index)
	if err != nil {
		return nil, err
	}
	pending := &PreviewRecovery{Side: side, ClusterUUID: info.ClusterUUID, Index: index, IndexUUID: uuid}
	s.setPreviewRecovery(pending)
	if err := s.SaveState(); err != nil {
		return nil, err
	}
	return s.recoverPreview, nil
}

func (s *Server) recoverPreview() error {
	pending := s.GetState().Preview
	if pending == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	client, cfg := s.clients().side(pending.Side)
	if client == nil {
		return fmt.Errorf("a query preview left index %s open on %s; connect that cluster so estui can close it again: %w",
			pending.Index, nodeName(pending.Side), elastic.ErrNotConnected)
	}
	if len(cfg.Hosts) != 1 {
		return fmt.Errorf("cannot restore preview without its configured cluster")
	}
	info, err := client.ClusterIdentity(ctx)
	if err != nil {
		return err
	}
	if info.ClusterUUID != pending.ClusterUUID {
		return fmt.Errorf("pending preview belongs to a different cluster; reconnect using the original configuration")
	}
	if err := restoreClosed(ctx, client, pending.Index, pending.IndexUUID); err != nil {
		return err
	}
	s.setPreviewRecovery(nil)
	if err := s.SaveState(); err != nil {
		s.setPreviewRecovery(pending)
		return err
	}
	return nil
}
