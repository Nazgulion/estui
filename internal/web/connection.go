package web

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"estui/internal/elastic"
)

func (s *Server) handleTestSource(w http.ResponseWriter, r *http.Request) {
	s.testConnection(w, r, "source")
}

func (s *Server) handleTestDest(w http.ResponseWriter, r *http.Request) {
	s.testConnection(w, r, "target")
}

// testConnection connects to the requested host and, on success, makes it the
// active connection for one side. A host that matches any configured cluster
// keeps that cluster's credentials and TLS settings, so reconnecting or
// swapping roles works on secured clusters. connectionRequests has already
// refused the request if a migration is running.
func (s *Server) testConnection(w http.ResponseWriter, r *http.Request, side string) {
	if r.Method != http.MethodPost {
		httpJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
		return
	}
	if !s.serialized(w) {
		return
	}
	var req struct {
		Host string `json:"host"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&req); err != nil {
		httpJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON"})
		return
	}
	if strings.TrimSpace(req.Host) == "" {
		httpJSON(w, http.StatusBadRequest, map[string]string{"error": "host required"})
		return
	}

	// One deadline covers connecting and the identity check; a stop cancels both.
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	cfg := s.connectionFor(req.Host)
	client, err := elastic.NewClientContext(ctx, cfg, s.Log)
	if err != nil {
		httpJSON(w, http.StatusOK, map[string]any{"ok": false, "error": err.Error()})
		return
	}

	info, err := client.GetClusterInfo(ctx)
	if err != nil {
		httpJSON(w, http.StatusOK, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	s.setConnection(side, client, cfg)
	if err := s.recoverPreview(); err != nil {
		s.Log.Warn("preview", "interrupted preview not restored yet: %v", err)
	}
	httpJSON(w, http.StatusOK, map[string]any{"ok": true, "info": info})
}

func (s *Server) handleCheckCompat(w http.ResponseWriter, r *http.Request) {
	st := s.GetState()
	if st.Active == nil {
		httpJSON(w, 404, map[string]string{"error": "no active migration"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	// A failed lookup leaves that side unmatched, which the response reports.
	conn := s.clients()
	srcInfo, _ := conn.source.ClusterIdentity(ctx)
	tgtInfo, _ := conn.target.ClusterIdentity(ctx)

	source := compareCluster("source", st.Active.Source, srcInfo)
	dest := compareCluster("destination", st.Active.Dest, tgtInfo)
	result := map[string]any{"source": source, "dest": dest, "compatible": source.Match && dest.Match}
	// Both clusters present, but each matches the other's saved role.
	if !source.Match && !dest.Match && sameCluster(srcInfo, st.Active.Dest) && sameCluster(tgtInfo, st.Active.Source) {
		result["swapped"] = true
		result["swap_suggestion"] = "Source and destination roles appear to be swapped. Click 'Swap & Continue' to fix."
	}
	httpJSON(w, 200, result)
}

type clusterIdentity struct {
	UUID string `json:"uuid"`
	Name string `json:"name"`
	Host string `json:"host"`
}

// clusterComparison is one side of the Check Compat response.
type clusterComparison struct {
	Match   bool             `json:"match"`
	Role    string           `json:"role"`
	Saved   clusterIdentity  `json:"saved"`
	Current *clusterIdentity `json:"current,omitempty"`
}

func compareCluster(role string, saved ConnectionState, current *elastic.ClusterInfo) clusterComparison {
	c := clusterComparison{
		Match: sameCluster(current, saved),
		Role:  role,
		Saved: clusterIdentity{UUID: saved.ClusterUUID, Name: saved.ClusterName, Host: saved.Host},
	}
	if current != nil {
		c.Current = &clusterIdentity{UUID: current.ClusterUUID, Name: current.ClusterName, Host: current.Host}
	}
	return c
}

// sameCluster compares both UUID and name, so a recreated cluster that reuses
// a name, or a restored snapshot that reuses a UUID, is not mistaken for it.
func sameCluster(current *elastic.ClusterInfo, saved ConnectionState) bool {
	return current != nil && current.ClusterUUID == saved.ClusterUUID && current.ClusterName == saved.ClusterName
}
