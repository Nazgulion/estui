package elastic

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"strings"
)

type MigrationTask struct {
	ID          string
	SourceIndex string
	TargetIndex string
	Status      string
	Error       string
	Created     int64
	Updated     int64
	Total       int64
	Deleted     int64
	Batches     int64
}

var readOnlySettings = map[string]bool{
	"creation_date":         true,
	"provided_name":         true,
	"uuid":                  true,
	"version":               true,
	"routing_num_shards":    true,
	"verified_before_close": true,
	"verified_read_only":    true,
	"store":                 true,
	"history":               true,
	"history.uuid":          true,
	"creation_date_string":  true,
}

func stripReadOnly(settings map[string]any) map[string]any {
	if idx, ok := settings["index"].(map[string]any); ok {
		cleaned := make(map[string]any)
		for k, v := range idx {
			if !readOnlySettings[k] && k != "lifecycle" && !strings.HasPrefix(k, "lifecycle.") && k != "blocks" && !strings.HasPrefix(k, "blocks.") && k != "default_pipeline" && k != "final_pipeline" {
				cleaned[k] = v
			}
		}
		cleaned["default_pipeline"] = "_none"
		cleaned["final_pipeline"] = "_none"
		cleaned["blocks.write"] = false
		cleaned["blocks.read_only"] = false
		cleaned["blocks.read_only_allow_delete"] = false
		return map[string]any{"index": cleaned}
	}
	return map[string]any{"index": map[string]any{"default_pipeline": "_none", "final_pipeline": "_none"}}
}

func (c *Client) CreateIndexFromSource(ctx context.Context, name string, detail *IndexDetail) error {
	if c == nil {
		return ErrNotConnected
	}
	body := map[string]any{}

	body["settings"] = stripReadOnly(detail.Settings)
	if detail.Mappings != nil {
		body["mappings"] = detail.Mappings
	}
	// Aliases are intentionally withheld; publishing a copy is a separate operation.

	raw, err := json.Marshal(body)
	if err != nil {
		return fmt.Errorf("marshal index body: %w", err)
	}

	resp, err := c.es.Indices.Create(
		name,
		c.es.Indices.Create.WithContext(ctx),
		c.es.Indices.Create.WithBody(bytes.NewReader(raw)),
	)
	if err != nil {
		return fmt.Errorf("create index %s: %w", name, err)
	}
	defer resp.Body.Close()

	if resp.IsError() {
		respBody, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("create index failed (status %d): %s", resp.StatusCode, string(respBody))
	}

	return nil
}

// GetTaskStatus reads a native reindex task. New copies no longer start native
// tasks; this remains so checkpoints from older versions can be resumed.
func (c *Client) GetTaskStatus(ctx context.Context, taskID string) (*MigrationTask, error) {
	if c == nil {
		return nil, ErrNotConnected
	}
	resp, err := c.es.Tasks.Get(
		taskID,
		c.es.Tasks.Get.WithContext(ctx),
	)
	if err != nil {
		return nil, fmt.Errorf("get task %s: %w", taskID, err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("read task response: %w", err)
	}
	if resp.IsError() {
		return nil, fmt.Errorf("task status failed (status %d): %s", resp.StatusCode, string(body))
	}
	var parsed taskResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, fmt.Errorf("parse task response: %w", err)
	}
	return parsed.task(taskID)
}

// taskCounts are the document counters a reindex task reports, both while
// running (task.status) and once finished (response).
type taskCounts struct {
	Created *int64 `json:"created"`
	Updated *int64 `json:"updated"`
	Total   *int64 `json:"total"`
	Deleted *int64 `json:"deleted"`
	Batches *int64 `json:"batches"`
}

// applyTo copies the counters that are present onto t.
func (c taskCounts) applyTo(t *MigrationTask) {
	for _, f := range []struct {
		from *int64
		to   *int64
	}{{c.Created, &t.Created}, {c.Updated, &t.Updated}, {c.Total, &t.Total}, {c.Deleted, &t.Deleted}, {c.Batches, &t.Batches}} {
		if f.from != nil {
			*f.to = *f.from
		}
	}
}

// taskResponse is the body of GET _tasks/<id>.
type taskResponse struct {
	Completed *bool `json:"completed"`
	Task      struct {
		Status taskCounts `json:"status"`
	} `json:"task"`
	Error    json.RawMessage `json:"error"`
	Response *struct {
		taskCounts
		Failures []any `json:"failures"`
		TimedOut bool  `json:"timed_out"`
	} `json:"response"`
}

// task interprets the response. A completed task is only reported completed
// when it has a result without failures or a timeout.
func (r taskResponse) task(id string) (*MigrationTask, error) {
	if r.Completed == nil {
		return nil, fmt.Errorf("task response missing completed flag")
	}
	task := &MigrationTask{ID: id, Status: "running"}
	r.Task.Status.applyTo(task)
	if !*r.Completed {
		return task, nil
	}
	switch {
	case len(r.Error) > 0 && string(r.Error) != "null":
		task.Status, task.Error = "failed", string(r.Error)
	case r.Response == nil:
		return nil, fmt.Errorf("completed task response missing result")
	case len(r.Response.Failures) > 0 || r.Response.TimedOut:
		task.Status = "failed"
		task.Error = fmt.Sprintf("reindex failed: timeout=%t, failures=%v", r.Response.TimedOut, r.Response.Failures)
	default:
		task.Status = "completed"
	}
	if r.Response != nil {
		r.Response.taskCounts.applyTo(task)
	}
	return task, nil
}
