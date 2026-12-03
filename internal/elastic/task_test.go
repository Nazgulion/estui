package elastic

import (
	"encoding/json"
	"testing"
)

func TestTaskResponseInterpretation(t *testing.T) {
	for _, tc := range []struct {
		name, body, status string
		created, total     int64
		wantErr            bool
	}{
		{"running", `{"completed":false,"task":{"status":{"created":3,"total":10,"requests_per_second":-1.0}}}`, "running", 3, 10, false},
		{"completed", `{"completed":true,"task":{"status":{"created":3}},"response":{"created":10,"total":10,"failures":[]}}`, "completed", 10, 10, false},
		{"failures", `{"completed":true,"response":{"created":4,"total":10,"failures":[{"cause":"x"}]}}`, "failed", 4, 10, false},
		{"timed out", `{"completed":true,"response":{"total":10,"timed_out":true}}`, "failed", 0, 10, false},
		{"task error", `{"completed":true,"error":{"type":"boom"}}`, "failed", 0, 0, false},
		{"no result", `{"completed":true}`, "", 0, 0, true},
		{"no completed flag", `{"task":{"status":{}}}`, "", 0, 0, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var r taskResponse
			if err := json.Unmarshal([]byte(tc.body), &r); err != nil {
				t.Fatal(err)
			}
			task, err := r.task("node:1")
			if tc.wantErr {
				if err == nil {
					t.Fatalf("accepted %s: %+v", tc.body, task)
				}
				return
			}
			if err != nil || task.Status != tc.status || task.Created != tc.created || task.Total != tc.total {
				t.Fatalf("got %+v, %v", task, err)
			}
		})
	}
}
