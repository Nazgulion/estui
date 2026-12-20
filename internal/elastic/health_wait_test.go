package elastic

import (
	"context"
	"errors"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"testing"
)

var healthWaitCases = []struct {
	name       string
	wait       func(*Client, context.Context, string) error
	wantStatus string
	timedOut   string
	ready      string
	timeouts   []string
	exhausted  string
}{
	{
		name:       "WaitIndexAllocated",
		wait:       (*Client).WaitIndexAllocated,
		wantStatus: "yellow",
		timedOut:   `{"status":"red","timed_out":true}`,
		ready:      `{"status":"yellow","timed_out":false}`,
		timeouts:   []string{"20000ms", "20000ms", "20000ms"},
		exhausted:  "index logs primary shards were not allocated after opening",
	},
	{
		name:       "WaitIndexGreen",
		wait:       (*Client).WaitIndexGreen,
		wantStatus: "green",
		timedOut:   `{"status":"yellow","timed_out":true}`,
		ready:      `{"status":"green","timed_out":false}`,
		timeouts:   []string{"20000ms", "10000ms"},
		exhausted:  "index logs must have green health before clone/replacement",
	},
}

func TestIndexHealthWaitsPollOnHTTP408(t *testing.T) {
	for _, tc := range healthWaitCases {
		wait := func(t *testing.T, readyOnLastPoll bool) error {
			t.Helper()
			var timeouts []string
			client := mockClient(t, func(r *http.Request) (*http.Response, error) {
				query := r.URL.Query()
				if r.Method != http.MethodGet || r.URL.Path != "/_cluster/health/logs" || query.Get("wait_for_status") != tc.wantStatus {
					t.Fatalf("unexpected request: %s %s", r.Method, r.URL)
				}
				if query.Has("return_200_for_cluster_health_timeout") {
					t.Fatal("health request uses a parameter unsupported by Elasticsearch 7.14")
				}
				timeouts = append(timeouts, query.Get("timeout"))
				if len(timeouts) > len(tc.timeouts) {
					t.Fatalf("extra health poll: %v", timeouts)
				}
				if readyOnLastPoll && len(timeouts) == len(tc.timeouts) {
					return response(http.StatusOK, tc.ready), nil
				}
				return response(http.StatusRequestTimeout, tc.timedOut), nil
			})
			err := tc.wait(client, t.Context(), "logs")
			if !slices.Equal(timeouts, tc.timeouts) {
				t.Errorf("health request timeouts = %v, want %v", timeouts, tc.timeouts)
			}
			return err
		}

		t.Run(tc.name+"/ready_on_last_poll", func(t *testing.T) {
			if err := wait(t, true); err != nil {
				t.Fatalf("expected success after reaching %s, got %v", tc.wantStatus, err)
			}
		})
		t.Run(tc.name+"/repeated_408_exhausts_budget", func(t *testing.T) {
			if err := wait(t, false); err == nil || err.Error() != tc.exhausted {
				t.Fatalf("got %v, want %q", err, tc.exhausted)
			}
		})
	}
}

func TestIndexHealthWaitsStopImmediatelyOnOtherHTTPErrors(t *testing.T) {
	for _, tc := range healthWaitCases {
		for _, failure := range []struct {
			name string
			code int
			body string
		}{
			{"408_html", 408, "<html>Request Timeout</html>"},
			{"408_missing_timed_out", 408, `{"status":"red"}`},
			{"408_not_timed_out", 408, tc.ready},
			{"500_even_with_timed_out", 500, tc.timedOut},
		} {
			t.Run(tc.name+"/"+failure.name, func(t *testing.T) {
				// A fatal response must stop both the first poll and a poll after a valid 408.
				for _, failAt := range []int{1, 2} {
					calls := 0
					client := mockClient(t, func(*http.Request) (*http.Response, error) {
						calls++
						if calls < failAt {
							return response(http.StatusRequestTimeout, tc.timedOut), nil
						}
						if calls > failAt {
							t.Fatalf("retried HTTP %d from poll %d", failure.code, failAt)
						}
						return response(failure.code, failure.body), nil
					})
					err := tc.wait(client, t.Context(), "logs")
					if calls != failAt {
						t.Errorf("stopped at poll %d before HTTP %d on poll %d: %v", calls, failure.code, failAt, err)
					} else if err == nil || !strings.Contains(err.Error(), strconv.Itoa(failure.code)) {
						t.Errorf("expected HTTP %d error on poll %d, got %v", failure.code, failAt, err)
					}
				}
			})
		}
	}
}

// Cancel as the client finishes the first response, before it can start another poll.
type cancelAfterHealthPoll struct {
	io.ReadCloser
	cancel context.CancelFunc
}

func (b cancelAfterHealthPoll) Close() error {
	err := b.ReadCloser.Close()
	b.cancel()
	return err
}

func TestIndexHealthWaitsStopOnCancellationAfterFirstHTTP408(t *testing.T) {
	for _, tc := range healthWaitCases {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			calls := 0
			client := mockClient(t, func(*http.Request) (*http.Response, error) {
				calls++
				if calls > 1 {
					t.Fatal("sent another health request after cancellation")
				}
				resp := response(http.StatusRequestTimeout, tc.timedOut)
				resp.Body = cancelAfterHealthPoll{resp.Body, cancel}
				return resp, nil
			})
			err := tc.wait(client, ctx, "logs")
			if calls != 1 || !errors.Is(err, context.Canceled) {
				t.Fatalf("requests = %d, error = %v, want one request and context.Canceled", calls, err)
			}
		})
	}
}
