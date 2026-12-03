package elastic

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
)

type ClusterInfo struct {
	ClusterName string     `json:"cluster_name"`
	ClusterUUID string     `json:"cluster_uuid"`
	Version     string     `json:"version"`
	NodeCount   int        `json:"node_count"`
	Host        string     `json:"host"`
	Disk        *DiskStats `json:"disk,omitempty"`
}

// ClusterIdentity reads only the root endpoint: name, UUID and version. Use it
// for identity guards; GetClusterInfo adds capacity details for display.
func (c *Client) ClusterIdentity(ctx context.Context) (*ClusterInfo, error) {
	if c == nil {
		return nil, ErrNotConnected
	}
	info := &ClusterInfo{}
	if len(c.cfg.Hosts) > 0 {
		info.Host = c.cfg.Hosts[0]
	}

	resp, err := c.es.Info(c.es.Info.WithContext(ctx))
	if err != nil {
		return nil, fmt.Errorf("cluster info: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("read info: %w", err)
	}

	if resp.IsError() {
		return nil, fmt.Errorf("cluster info failed (status %d): %s", resp.StatusCode, body)
	}

	var infoResp struct {
		ClusterName string `json:"cluster_name"`
		ClusterUUID string `json:"cluster_uuid"`
		Version     struct {
			Number string `json:"number"`
		} `json:"version"`
	}
	if err := json.Unmarshal(body, &infoResp); err != nil {
		return nil, fmt.Errorf("parse info: %w", err)
	}

	info.ClusterName = infoResp.ClusterName
	info.ClusterUUID = infoResp.ClusterUUID
	info.Version = infoResp.Version.Number
	return info, nil
}

// GetClusterInfo returns the cluster identity plus disk capacity and node
// count. Capacity details are best effort and omitted when unavailable.
func (c *Client) GetClusterInfo(ctx context.Context) (*ClusterInfo, error) {
	if c == nil {
		return nil, ErrNotConnected
	}
	info, err := c.ClusterIdentity(ctx)
	if err != nil {
		return nil, err
	}
	if ds, err := c.GetDiskStats(ctx); err == nil {
		info.Disk = ds
	}
	var health struct {
		Nodes int `json:"number_of_nodes"`
	}
	if err := c.jsonRequest(ctx, "GET", "/_cluster/health", nil, &health); err == nil {
		info.NodeCount = health.Nodes
	}
	return info, nil
}
