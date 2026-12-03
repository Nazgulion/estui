package web

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

// IndexCheckpoint is the per-index recovery metadata shared by a running job
// and its persisted state. Keeping it in one struct means a field added for
// recovery cannot be silently dropped when a job is saved or resumed.
type IndexCheckpoint struct {
	AllowLiveSource bool             `json:"allow_live_source,omitempty"`
	CapturedHash    string           `json:"captured_hash,omitempty"`
	CapturedCount   int64            `json:"captured_count,omitempty"`
	Remap           RemapState       `json:"remap,omitempty"`
	FinalIndex      string           `json:"final_index,omitempty"`
	ReplaceUUID     string           `json:"replace_uuid,omitempty"`
	ReplacePhase    ReplacementPhase `json:"replace_phase,omitempty"`
	StageIndex      string           `json:"stage_index,omitempty"`
	StageUUID       string           `json:"stage_uuid,omitempty"`
	Local           bool             `json:"local,omitempty"`

	TargetIndex        string    `json:"target_index,omitempty"`
	SourceUUID         string    `json:"source_uuid,omitempty"`
	VerifiedHash       string    `json:"verified_hash,omitempty"`
	VerifiedCount      int64     `json:"verified_count"`
	RetainedTargets    []string  `json:"retained_targets,omitempty"`
	TargetUUID         string    `json:"target_uuid,omitempty"`
	SourceWasClosed    *bool     `json:"source_was_closed,omitempty"`
	SourceWriteBlocked *bool     `json:"source_write_blocked,omitempty"`
	TaskID             string    `json:"task_id,omitempty"`
	ReindexUncertain   bool      `json:"reindex_uncertain,omitempty"`
	Status             JobStatus `json:"status"`
	Error              string    `json:"error,omitempty"`
	Logs               []string  `json:"logs,omitempty"`
}

// clone returns a copy that shares no slices or pointers with the original.
func (c IndexCheckpoint) clone() IndexCheckpoint {
	c.RetainedTargets = append([]string(nil), c.RetainedTargets...)
	c.Logs = append([]string(nil), c.Logs...)
	c.Remap.OriginalMapping = append([]byte(nil), c.Remap.OriginalMapping...)
	c.Remap.Options.Mapping = append([]byte(nil), c.Remap.Options.Mapping...)
	if c.SourceWasClosed != nil {
		v := *c.SourceWasClosed
		c.SourceWasClosed = &v
	}
	if c.SourceWriteBlocked != nil {
		v := *c.SourceWriteBlocked
		c.SourceWriteBlocked = &v
	}
	return c
}

type IndexState struct {
	IndexCheckpoint
	Name        string `json:"name"`
	DocsTotal   int64  `json:"docs_total"`
	Transferred int64  `json:"transferred"`
}

type ConnectionState struct {
	Host        string `json:"host"`
	ClusterName string `json:"cluster_name"`
	ClusterUUID string `json:"cluster_uuid"`
}

type MigrationState struct {
	Preview *PreviewRecovery `json:"preview_recovery,omitempty"`
	Active  *ActiveMigration `json:"active,omitempty"`
	History []HistoryEntry   `json:"history,omitempty"`
}

type ActiveMigration struct {
	AllowLiveSource bool            `json:"allow_live_source,omitempty"`
	Description     string          `json:"description"`
	Query           string          `json:"query,omitempty"`
	Direction       string          `json:"direction,omitempty"`
	Overwrite       *bool           `json:"overwrite,omitempty"`
	Source          ConnectionState `json:"source"`
	Dest            ConnectionState `json:"dest"`
	Indices         []IndexState    `json:"indices"`
	StartedAt       string          `json:"started_at"`
	UpdatedAt       string          `json:"updated_at"`
}

type HistoryEntry struct {
	AllowLiveSource bool            `json:"allow_live_source,omitempty"`
	Overwrite       *bool           `json:"overwrite,omitempty"`
	Description     string          `json:"description"`
	Query           string          `json:"query,omitempty"`
	Direction       string          `json:"direction,omitempty"`
	Source          ConnectionState `json:"source"`
	Dest            ConnectionState `json:"dest"`
	Indices         []IndexState    `json:"indices"`
	StartedAt       string          `json:"started_at"`
	CompletedAt     string          `json:"completed_at"`
}

const (
	// maxJobLogs bounds the log kept per index in memory, in the checkpoint
	// file and in every status response.
	maxJobLogs   = 200
	maxHistory   = 10
	progressStep = 5 * time.Second
)

// appendLog adds a line and keeps only the most recent maxJobLogs entries.
func appendLog(logs []string, line string) []string {
	logs = append(logs, line)
	if extra := len(logs) - maxJobLogs; extra > 0 {
		logs = append(logs[:0:0], logs[extra:]...)
	}
	return logs
}

func capLogs(logs []string) []string {
	if extra := len(logs) - maxJobLogs; extra > 0 {
		return append([]string(nil), logs[extra:]...)
	}
	return append([]string(nil), logs...)
}

// LoadState replaces the in-memory state with the checkpoint at s.StatePath.
func (s *Server) LoadState() error {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()

	data, err := os.ReadFile(s.StatePath)
	if err != nil {
		if os.IsNotExist(err) {
			s.state = MigrationState{}
			return nil
		}
		return err
	}
	var loaded MigrationState
	if err := json.Unmarshal(data, &loaded); err != nil {
		return err
	}
	// Older checkpoints stored every progress line; trim them on load.
	trim := func(indices []IndexState) {
		for i := range indices {
			indices[i].Logs = capLogs(indices[i].Logs)
		}
	}
	if loaded.Active != nil {
		trim(loaded.Active.Indices)
	}
	for i := range loaded.History {
		trim(loaded.History[i].Indices)
	}
	s.state = loaded
	return nil
}

// SaveState atomically replaces the checkpoint at s.StatePath.
func (s *Server) SaveState() error {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	if s.StatePath == "" {
		return fmt.Errorf("no migration state path configured")
	}
	if s.state.Active != nil {
		s.state.Active.UpdatedAt = time.Now().Format(time.RFC3339)
	}
	data, err := json.MarshalIndent(s.state, "", "  ")
	if err != nil {
		return err
	}
	// Replace atomically so interruption cannot leave a truncated checkpoint.
	f, err := os.CreateTemp(filepath.Dir(s.StatePath), ".migration-state-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(data); err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err := os.Rename(f.Name(), s.StatePath); err != nil {
		return err
	}
	// Persist the directory entry as well as the checkpoint contents.
	dir, err := os.Open(filepath.Dir(s.StatePath))
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

// hasActiveMigration reports whether an unfinished migration is saved,
// without copying the state.
func (s *Server) hasActiveMigration() bool {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	return s.state.Active != nil
}

// GetState returns a deep copy so readers never race with updates.
func (s *Server) GetState() MigrationState {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	return cloneState(s.state)
}

func cloneState(value MigrationState) MigrationState {
	if value.Preview != nil {
		p := *value.Preview
		value.Preview = &p
	}
	value.Active = cloneActive(value.Active)
	history := make([]HistoryEntry, len(value.History))
	for i, h := range value.History {
		h.Overwrite = cloneBool(h.Overwrite)
		h.Indices = cloneIndices(h.Indices)
		history[i] = h
	}
	if value.History == nil {
		history = nil
	}
	value.History = history
	return value
}

func cloneActive(a *ActiveMigration) *ActiveMigration {
	if a == nil {
		return nil
	}
	c := *a
	c.Overwrite = cloneBool(a.Overwrite)
	c.Indices = cloneIndices(a.Indices)
	return &c
}

func cloneIndices(indices []IndexState) []IndexState {
	if indices == nil {
		return nil
	}
	out := make([]IndexState, len(indices))
	for i, idx := range indices {
		idx.IndexCheckpoint = idx.IndexCheckpoint.clone()
		out[i] = idx
	}
	return out
}

func cloneBool(b *bool) *bool {
	if b == nil {
		return nil
	}
	v := *b
	return &v
}

func (s *Server) SetActiveMigration(active *ActiveMigration) {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	s.state.Active = cloneActive(active)
}

func (s *Server) setPreviewRecovery(value *PreviewRecovery) {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	s.state.Preview = value
}

// CompleteMigration moves the active migration into history.
func (s *Server) CompleteMigration() {
	s.archiveActive("")
}

// AbandonMigration marks unfinished indices abandoned and moves the migration into history.
func (s *Server) AbandonMigration() {
	s.archiveActive(" (abandoned)")
}

func (s *Server) archiveActive(suffix string) {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	a := s.state.Active
	if a == nil {
		return
	}
	if suffix != "" {
		for i := range a.Indices {
			if !a.Indices[i].Status.Finished() {
				a.Indices[i].Status = StatusAbandoned
			}
		}
	}
	h := HistoryEntry{
		AllowLiveSource: a.AllowLiveSource,
		Overwrite:       a.Overwrite,
		Description:     a.Description + suffix,
		Query:           a.Query,
		Direction:       a.Direction,
		Source:          a.Source,
		Dest:            a.Dest,
		Indices:         a.Indices,
		StartedAt:       a.StartedAt,
		CompletedAt:     time.Now().Format(time.RFC3339),
	}
	s.state.History = append([]HistoryEntry{h}, s.state.History...)
	if len(s.state.History) > maxHistory {
		s.state.History = s.state.History[:maxHistory]
	}
	s.state.Active = nil
}

// storeJob copies a job's progress into the active migration's checkpoint.
func (s *Server) storeJob(j migrateJob) {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	if s.state.Active == nil {
		return
	}
	for i := range s.state.Active.Indices {
		idx := &s.state.Active.Indices[i]
		if idx.Name == j.SourceIndex {
			idx.IndexCheckpoint = j.IndexCheckpoint.clone()
			idx.Transferred = j.Progress
			if j.Total > 0 || j.Status == StatusCompleted || j.Status == StatusCopiedLive {
				idx.DocsTotal = j.Total
			}
			return
		}
	}
}

func (s *Server) restoreState(saved MigrationState) {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	s.state = cloneState(saved)
}
