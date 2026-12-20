---
status: ready
---
# Health waits keep polling when Elasticsearch answers HTTP 408

## Goal
Operators opening a large closed index (migration source prep, previews, live copy, verification, remap), or running an overwrite's green checks, get the full wait estui promises: 60s for primary shards to be allocated and 30s for green health. Today they get a raw `HTTP 408` error after 20s.

## Context
- `waitIndexHealth` in `internal/elastic/safety.go` polls `GET /_cluster/health/<index>?wait_for_status=<yellow|green>&timeout=<ms>`, at most 20000ms per request (`healthPoll`), until its budget runs out. It polls again only when the response is a 200 with `"timed_out": true`.
- Elasticsearch (7.x, 8.x and 9.x by default) answers a timed-out health wait with **HTTP 408** and its normal health JSON, e.g. `{"status":"red","timed_out":true,...}`. `jsonRequest` turns every status of 300 or more into a `*StatusError`, so the first timeout ends the wait with `GET /_cluster/health/…: HTTP 408`.
- The fake in `TestIndexHealthWaitsFitTheResponseTimeout` (`internal/elastic/safety_test.go`) answers timeouts with 200, which hid this.
- Callers: `WaitIndexAllocated` (yellow, 60s budget) via `waitPreviewIndexOpen` in `internal/web`; `WaitIndexGreen` (green, 30s budget) before and after the overwrite clone in `internal/web/replacement.go`.
- The 3.3.0 changelog (already deployed) promises "estui waits the full minute it intends to". That is only true once this is fixed.

## Constraints
- Touch only: `internal/elastic/safety.go` (new non-test files in `internal/elastic/` if needed), `web/src/lib/changelog.ts`, and the rebuilt `internal/web/static/` that `npm --prefix web run build` produces.
- Keep the budgets (60s allocated, 30s green), `healthPoll` (20s) and the per-request timeouts exactly as they are.
- Keep the run-out error messages exactly as they are: `index <name> primary shards were not allocated after opening` and `index <name> must have green health before clone/replacement`.
- A 200 with `"timed_out": true` keeps counting as a timed-out poll, as today.
- Only a 408 whose body is Elasticsearch health JSON with `"timed_out": true` counts as "not ready yet". Every other non-2xx response, a 408 with any other body included, still fails at once with the HTTP error.
- `jsonRequest` and every other endpoint keep treating 408 as an error.
- Do not use the `return_200_for_cluster_health_timeout` parameter; Elasticsearch 7.14 does not support it.
- No new dependencies. No changes to callers in `internal/web/`.

## done_when
- [ ] Against a fake Elasticsearch that answers the first two `_cluster/health/<index>` requests with HTTP 408 and `{"status":"red","timed_out":true}`, then 200 and `{"status":"yellow","timed_out":false}`, `WaitIndexAllocated` returns nil after exactly 3 health requests.
- [ ] Against a fake that answers the first health request with HTTP 408 and `{"status":"yellow","timed_out":true}`, then 200 and `{"status":"green","timed_out":false}`, `WaitIndexGreen` returns nil after exactly 2 health requests.
- [ ] When every health request answers HTTP 408 with `"timed_out": true`, `WaitIndexAllocated` sends requests with `timeout` 20000ms, 20000ms, 20000ms and returns the "primary shards were not allocated after opening" error, and `WaitIndexGreen` sends 20000ms, 10000ms and returns the "must have green health before clone/replacement" error. Neither error contains "408".
- [ ] A health request answered with HTTP 408 and a non-JSON body (e.g. `<html>Request Timeout</html>`), or with HTTP 500, ends the wait after that one request with an error containing the HTTP status code.
- [ ] If the context is cancelled after the first 408 timed-out poll, the wait sends no further health requests and returns an error for which `errors.Is(err, context.Canceled)` is true.
- [ ] The first changelog release is version `3.3.1`, its only change is a `Fixed` entry saying health waits now wait their full time when Elasticsearch answers a timed-out wait with HTTP 408, and the UI header shows `3.3.1`.
- [ ] the full test suite is green

## Out of scope
- Changing the wait budgets, `healthPoll`, or how `waitPreviewIndexOpen` and the replacement code call these waits.
- Retrying any other Elasticsearch request on 408 or other errors.
- The other open review findings: estui exiting at startup when an interrupted preview can't be restored, Stop leaving an overwrite in `clone_pending`, and log lines lost when `log_file` can't be written.
- Deploying to migrate.prod.
