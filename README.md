# estui

Local web dashboard for copying and reindexing Elasticsearch indices, within or between clusters.

Click **Docs** in the top bar, or press `?`, for the built-in user guide:
configuration, browsing, migrating, document queries, live copy, mapping changes,
recovery, statuses and troubleshooting, with copyable examples. It ships inside
the binary and works offline; its text is in `web/src/features/docs/content.tsx`.

Click the version in the top-right corner to view the changelog, newest version
first. Release notes and the displayed version share one source:
`web/src/lib/changelog.ts`. Add a new entry at the top when preparing a version;
the notes are bundled into the binary and work offline.

## Run

```bash
go run .
```

That is all estui needs: it starts with no cluster connected. Open the page,
enter a cluster's address under **Node A** and click **Test Connection**. That
one cluster is enough for the **Indices** tab (browse, open, close, delete). For
a migration, the **Migration** tab also asks for **Node B**, the other cluster.
Connect a different cluster to either node at any time, except while a migration
is running.

`config.yaml` is optional. Without it, estui uses port 8080 and keeps its log
and `migration_state.json` in the working directory. Add one to change the port
or log settings, or to give a cluster's credentials, which the UI's address
field cannot carry:

```yaml
port: 8082
sources:
  - name: production
    hosts: [https://es-a.example:9200]
    username: elastic          # or api_key: ...
    password: changeme
    ca_cert: /path/to/ca.pem   # optional; insecure_skip_verify is refused
targets:
  - name: staging
    hosts: [https://es-b.example:9200]
    api_key: ...
```

Every cluster listed is optional. Credentials belong to a host: when the UI
connects to a host listed here, under either node, that host's credentials and
CA are used; any other host is contacted without credentials. The first source
and target are connected at startup when reachable; one that is not starts
disconnected, with its address filled in for reconnecting.

```bash
# Override the configured port:
go run . -port 8080
# Or use another configuration file:
go run . -port 8080 /path/to/config.yaml
# Keep migration state and a relative log_file elsewhere than beside the config:
go run . -state-dir /var/lib/estui /etc/estui/config.yaml
```

The configured port in this checkout is 8082; the default without a port setting
is 8080. A relative `log_file` (default `estui.log`) is written beside the config
file, like `migration_state.json`. Open `http://localhost:8082`. By default the server listens only on `127.0.0.1`,
accepts localhost Host headers for its configured port, and rejects cross-origin
requests. For remote administration, use an SSH tunnel with the same local port,
for example `ssh -L 8082:127.0.0.1:8082 user@server`, or open it to the network
(below). Local processes are trusted.

### Open it to the network

Anyone who can open the dashboard can delete indices on the clusters it is
connected to, so estui serves the network only behind a password:

```yaml
listen: 0.0.0.0                    # or one address, such as 10.0.0.5
port: 8080
allowed_hosts:                     # names or IPs typed in the browser, no port
  - migrate.prod.example
  - 10.0.0.5
ui_password: "a long random secret" # required off localhost; 12+ characters
tls_cert: /etc/estui/cert.pem      # optional, both or neither: serve HTTPS
tls_key: /etc/estui/key.pem
```

- The browser asks for the password once per session (any user name). Five
  different wrong passwords from one address lock it out for a minute; the same
  stale password resent by an open tab counts once. A browser that signed in
  since estui started keeps working through a lockout (a session cookie lets
  it past; the password is still checked on every request).
- Requests naming a host not in `allowed_hosts` (or localhost) are refused, which
  stops hostile web pages from reaching estui through DNS tricks. A specific
  `listen` address is allowed automatically; `0.0.0.0` needs the list.
- Without `tls_cert`/`tls_key`, the password and cluster data cross the network
  unencrypted and estui logs a warning. Use them, or a TLS reverse proxy that
  passes the original Host header. Behind a proxy every user shares the proxy's
  address, so someone guessing locks out new sign-ins for a minute, but not
  browsers that are already signed in.
- Limit the port to admin machines with a firewall as well, for example
  `sudo ufw allow from 10.0.0.0/24 to any port 8080 proto tcp`.
- estui refuses to start with a non-localhost `listen` and no `ui_password`.
  Setting `ui_password` on localhost requires it there too.

## Run as a systemd service

Both ways restart estui if it crashes and stop it cleanly. On a server, use the
**system service**: it starts at boot and is shared by every admin. On your own
machine, the **user service** runs as you, without root.

Stopping (`systemctl stop`, a restart, or Ctrl-C when run by hand) is clean:
estui stops taking requests and gives those in progress 30 seconds to finish.
A longer one, such as Continue reverifying large indices, is then cancelled; it
closes again any index it had opened, and the saved migration stays as it was.
Then estui stops a running migration at a resumable checkpoint, as the **Stop** button does; a
delete or clone underway completes first. Click **Continue** after the next
start. systemd waits up to 5 minutes (`TimeoutStopSec`) before forcing the
process down. The units are `Type=notify`, so `systemctl start` returns once
estui is serving.

### On a server: system service

Build the binary on a machine with Go, copy it and `deploy/systemd/system/` to
the server, and run the installer there once with sudo:

```bash
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -o estui-linux-amd64 .
scp -r estui-linux-amd64 deploy/systemd/system server:estui-install/
ssh -t server sudo estui-install/system/install.sh estui-install/estui-linux-amd64 alice bob
```

It runs estui as the `estui` system user from boot, sandboxed, at
`http://127.0.0.1:8080` until `/etc/estui/config.yaml` says otherwise (see
[Open it to the network](#open-it-to-the-network)). The users named, and the
one running sudo, join the `estui` group, which can do the day-to-day work
**without sudo** (from their next login):

```bash
systemctl restart estui              # or stop / start; reset-failed after repeated failures
systemctl status estui               # "Serving on http://127.0.0.1:8080"
journalctl -u estui -f               # follow the log
$EDITOR /etc/estui/config.yaml       # then restart
```

| Path | Contents |
| --- | --- |
| `/opt/estui/bin/estui` | the binary; the estui group may replace it |
| `/etc/estui/config.yaml` | optional settings, editable by the estui group; keep CA and TLS files here too |
| `/var/lib/estui` | migration state, history and log (`-state-dir`) |
| `/etc/polkit-1/rules.d/50-estui.rules` | lets the estui group start, stop and restart the service |

Deploy a new version without sudo:

```bash
scp estui-linux-amd64 server:/opt/estui/bin/.estui.new
ssh server 'mv /opt/estui/bin/.estui.new /opt/estui/bin/estui && systemctl restart estui'
```

Rerun the installer to update the unit or the polkit rule, or to add admins; it
keeps the config and state. The service cannot read home directories or write
outside `/var/lib/estui` and `/var/cache/estui`. To remove it:

```bash
sudo systemctl disable --now estui
sudo rm -r /etc/systemd/system/estui.service /etc/polkit-1/rules.d/50-estui.rules /opt/estui
sudo systemctl daemon-reload   # /etc/estui and /var/lib/estui hold the config and history
```

### On your machine: user service

```bash
deploy/systemd/install.sh                      # ~/.config/estui/config.yaml, which need not exist
deploy/systemd/install.sh /path/to/config.yaml # or any other config
```

The script builds estui into `~/.local/bin/estui`, installs
`deploy/systemd/estui.service` into `~/.config/systemd/user/`, points it at the
config in `estui.service.d/config.conf`, then enables and starts it. Rerun it after
pulling changes to rebuild and restart. No config file is needed. Migration state
and a relative `log_file` live in the config's directory (`~/.config/estui` by
default), so pointing the service at an existing config keeps its history. It
runs while you are logged in; `sudo loginctl enable-linger "$USER"` starts it at
boot instead.

```bash
systemctl --user status estui        # state, including "Serving on http://127.0.0.1:8082"
journalctl --user -u estui -f        # follow the log
systemctl --user restart estui       # or stop / start
```

To remove it:

```bash
systemctl --user disable --now estui
rm -r ~/.config/systemd/user/estui.service ~/.config/systemd/user/estui.service.d ~/.local/bin/estui
systemctl --user daemon-reload
```

## Browsing large index lists

The Indices tab and both migration panels show 25 rows per page by default.
Choose 10, 25, 50, or 100 rows, use the first/previous/next/last buttons, or enter a
page number. Each panel keeps its own page and page size.

Regex search always filters the complete cluster list before pagination. Changing
the filter returns to the first matching page. Selections survive page changes;
**All matches** and **Clear matches** apply to every filtered result across all
pages. Refreshes and index actions preserve the filter and page, adjusting the
page only when the remaining results no longer fill it.

Each table also has **Sort by** and order controls for name, creation date,
open/closed status, and size. Sorting applies to all filtered indices before
pagination and keeps selections intact. Each panel remembers its own sort during
refreshes and index actions. Creation dates are shown in UTC; sizes sort by bytes.
Unavailable dates/sizes sort last in either direction.

## Reindex with a different mapping

1. Select indices in the Migration tab and choose the direction. For a local
   reindex, connect both sides to the same cluster.
2. Click **Reindex with mapping**. For each index, paste mapping JSON or upload a
   JSON file (up to 1 MiB). Accepted forms are the mappings object itself,
   `{"mappings": {...}}`, or that index's `GET /index/_mapping` response.
3. Edit the suggested `tmp_reindexed_<name>_<suffix>` destination if needed.
   Choose **Keep original** (default), **Back up original, then remove old name**,
   or **Remove original without a backup**. The backup name defaults to
   `original_<name>_<suffix>` and is editable.
4. Click **Review steps** to inspect the source/destination, names, supplied
   mapping, document filter, verification steps, and original-retention policy.
   Source removal requires a separate acknowledgement. Then click **Start reindex**.
   To copy without adding a source write block, select **Allow live copy —
   no write block**. This forces **Keep original unchanged** and changes
   the verification scope as described below.

The new index is created with the supplied mapping before documents are copied.
The original mapping is never modified. All destination and backup names must be
unused; this flow cannot overwrite existing indices. Mappings, source/destination
UUIDs, retention choices, and progress are saved for Continue.

Backups are created **on the source cluster** with the original mapping and **all
original documents**, including documents excluded by a migration filter. They
are independently verified and closed with writes blocked before the original
name is removed. A filtered migration cannot remove the original without a full
backup. Backup copies are not snapshots: aliases and lifecycle policies are
withheld, and pipelines are disabled. Removing an original also removes its
aliases; application cutover is a separate operator action.

Only after destination verification (and backup verification when selected) may
estui delete the original. An uncertain delete cannot be repeated by Continue or
forgotten with Abandon; it requires manual reconciliation. After an acknowledged
removal, Continue verifies the destination and backup against their saved
fingerprints and mapping metadata without requiring the removed source. Partial
copies are retained after failure; a retry may allocate a fresh name, displayed
in the job log and history.

Supply mappings only, not settings, aliases, or a full index-creation request.
Existing compatible source settings, including analysis definitions, are reused.
New custom analyzers must be defined in those settings; this editor does not add
analysis settings. Disabled, filtered, or synthetic `_source` in the supplied
mapping is rejected. Elasticsearch validates field definitions when creating the
new index; rejected mappings or documents stop the job and preserve the original.
Full document readback and mapping checks precede any original removal.

## Migration behavior and safety boundaries

- Migration supports matching Elasticsearch major versions: **7 → 7** (7.14+
  on both ends), **8 → 8**, and **9 → 9**, including different minor/patch
  releases. Cross-major migrations, older releases, and prerelease versions are
  rejected. Matching major versions do not guarantee that every mapping, plugin,
  or index setting is available at the destination: index creation and independent
  document verification must still succeed before any confirmed removal.
  The 7.14 minimum retains the client's product identity check and required safety
  APIs. Requests use native JSON for 7.x and the v8 REST contract for 8.x/9.x,
  following Elasticsearch's [REST API compatibility mechanism](https://www.elastic.co/docs/reference/elasticsearch/rest-apis/compatibility).
  Source credentials must have full
  document and field visibility for selected indices; filtered security roles
  cannot establish that an entire index was copied.
- Cross-cluster migration and same-cluster reindexing are supported. Cluster UUIDs
  determine whether the connections point to the same cluster. Ordinary same-cluster copies
  use `reindex_<name>_<unique suffix>` and preserve the original index. The separate
  mapping workflow below supports editable names and explicit original removal.
- By default, source indices must already have an explicit write block. Stop application
  writers first, then apply `PUT /your-index/_block/write` and check its result.
  estui does not unblock sources. Keep them blocked until the entire migration
  and recovery verification finish. Disabled or filtered `_source` is rejected.
- Transfers use scroll/bulk through the configured, authenticated source
  connection; native remote reindex is never started. This avoids trusting a
  different address from the destination's network. The retired
  `remote_reindex_host` and `force_scroll` settings are ignored if present.
- When destination names already exist on another cluster, the UI asks whether
  to create `<name>_reindex_<unique suffix>` (the default) or overwrite the same
  name. Overwrite requires an explicit data-loss acknowledgement, current cluster
  and destination index UUIDs, and a write-blocked destination. It permanently
  removes the old destination's data, configuration, and aliases. Only documents
  matching the migration query are included in the replacement.
- Overwrite first creates and independently verifies a separate staging copy.
  After checking staging health and the confirmed destination identity, it deletes
  the old destination and clones staging into the original name, already
  write-blocked. It verifies the final copy and retains staging. This is not an
  atomic cutover: failure after deletion can leave the original name unavailable.
  Green staging health and sufficient disk space for cloning are required.
- The API uses `collision_action: "rename"` or `"overwrite"`; overwrite also
  requires `source_uuid`, `target_uuid`, and `overwrite_uuids: {"name":"uuid"}`.
  A collision without a choice is rejected. The legacy `overwrite: true` field
  requests a separate copy and never authorizes deletion; explicit legacy false
  or `collision_action: "skip"` skips collisions.
- If interrupted during deletion or clone submission, Continue and Abandon stop
  for manual reconciliation; they never automatically repeat an uncertain destructive
  step. An acknowledged deletion checkpoint resumes cloning, and finalizing copies
  resume verification. Inspect the recorded staging/final names and UUIDs before
  reconciling state; do not discard the checkpoint to force a retry.
- Interrupted copies are retained. Continue starts unfinished proxy copies in
  fresh indices, preserving the partial copy and its recorded name. Cleanup is
  an explicit administrative action, not part of migration recovery.
- Aliases and lifecycle policies are withheld. Default/final ingest pipelines
  are explicitly disabled on copies. Destination templates that introduce
  aliases or lifecycle settings are rejected before creation, including component
  templates. Template inspection permissions are required; errors fail closed.
- In the default mode, estui write-blocks the destination, refreshes both indices, and
  independently reads every matching source document and every destination
  document. It compares counts and a 256-bit multiset fingerprint covering
  `_id`, `_routing`, and canonical JSON `_source`, preserving large JSON numbers.
  It checks index UUIDs and write blocks before and after verification.
- Only verified copies become **completed**. Destinations are closed and their
  write-block state matches the source’s original state after successful
  verification; retained sources return to their original open/closed state.
  Restoration failures fail the job. Reopening a copy is a separate cutover step.
- Source data, query semantics, templates, index identities, and cluster routing
  must remain stable during migration. Do not run external index-management,
  lifecycle deletion/rollover, template changes, or another migration tool on
  involved indices. This is an offline copy workflow, not continuous replication.
  Use fixed query date boundaries instead of relative `now` expressions.
- **Stop** on the Migration Jobs card cancels a running migration. The current
  index fails with a resumable checkpoint, its partial copy is retained, and
  closed indices are restored as on any failure. Deleting or cloning an index
  is allowed to finish first, so Stop never makes a destructive step uncertain.
  Use Continue to resume or Abandon to give up.
- Each index keeps its most recent 200 log lines; progress is logged at most
  every 5 seconds and is otherwise shown by the progress bar.
- The app stops at the first failure. Continue rechecks previously completed
  copies against their saved fingerprints before skipping them. It verifies
  source and destination cluster/index identities and restarts unfinished copies.
- Saved native tasks with recorded source/target identities can be monitored and
  their completed data verified. Uncertain tasks, unverifiable tasks, and old
  completed checkpoints without verification metadata require manual
  reconciliation. Abandon cannot erase an unresolved task checkpoint.
- State is saved atomically to `migration_state.json` **beside the config file**,
  independent of the launch directory. When upgrading from a run in another
  working directory, move its existing state file beside the configuration before
  starting. Keep a backup. Do not delete state to bypass unresolved tasks.
- Unix process locks prevent simultaneous instances for the same OS user or
  shared state file. Administrative mutations/previews are serialized and blocked
  while migration state is unresolved. Local processes remain trusted.
- Closed-index preview restoration is checkpointed before opening. Startup and
  subsequent mutations restore pending previews only after checking cluster and
  index UUIDs; an unrelated replacement is never closed automatically.
- Connections accept one HTTP or HTTPS endpoint, including remote HTTP hosts.
  HTTP traffic, including credentials, is unencrypted. HTTPS verifies certificates;
  embedded URL credentials and `insecure_skip_verify` are still rejected.
- The UI loads cluster identities from the backend, preserves the confirmation
  choice, checks stale cluster identities, and reports each bulk-action failure.
- HTTP retries are disabled: a lost advancing-scroll response fails the copy
  rather than silently skipping a page. Retrying happens at index level.

Only ordinary, visible indices are supported. System indices, data streams,
cluster settings, templates, users, roles, ingest pipelines and lifecycle policies
are not a complete-cluster migration or backup. Maintain tested Elasticsearch
snapshots separately. TLS, least-privilege credentials, disk capacity, and
production-version compatibility must be validated in your environment.

## Live copy without adding a source write block

The unchecked-by-default **Allow live copy — no write block** checkbox
is available in migration confirmation, mapping reindex, and on the Continue card.
It permits copying without an enforced source write block. Estui does not block
writes, refresh, alter mappings/settings, back up, or delete that source. Closed
sources are temporarily opened and closed again afterward, including on failure.
Their original state is saved before opening; after a forced shutdown, restart
and click Continue to finish recovery and restore that state. Until then, an
interrupted source may remain open. Restoration errors fail the operation; index
UUID checks prevent closing a replacement index with the same name. Destination
overwrite and source removal/backup policies are rejected in this mode.

During the scroll, estui records a count and SHA-256-based fingerprint of the
captured IDs, routing, and canonical JSON contents. After copying, it write-blocks
and refreshes the destination, reads it independently, and compares its count and
fingerprint against the capture. It also checks index identities and any supplied
mapping. Partial reads, bulk failures, or a destination mismatch fail the job.

A successful result is **Live copy** (`copied_live`), with a visible warning in
jobs and history: captured documents were verified, but equality with the current
source was not. Later writes/deletes and changes not visible to the initial scroll
are not synchronized. This mode cannot establish readiness for lossless cutover
or original deletion. Destinations are blocked throughout verification, then closed.
After success, the temporary write block is removed if the source was originally
unblocked; otherwise the destination remains blocked. This original source state
is checkpointed, so later source changes do not change the destination policy.
Continue temporarily blocks the destination again before opening and reverifying
it, then restores the saved write-block state on success. A verification failure
keeps that block in place. Older completed checkpoints without the captured source
write state retain their existing block.

Consent and verification scope are checkpointed. Continue rechecks finished
destinations against their captured fingerprints and restores originally closed
sources; incomplete copies restart into fresh names. An unfinished ordinary copy that
failed the write-block prerequisite can opt into live mode on Continue. Checkpoints
with completed strict copies, replacement operations, or native tasks cannot be
converted; start a separate copy instead.

## Development checks

```bash
go test -race ./... -count=1
go vet ./...
go build -o /tmp/estui .
```

Default tests use mocks and temporary localhost servers, including process-kill
recovery and document-corruption detection. They do not read configured clusters.

Opt-in integration tests require two **disposable** Elasticsearch clusters:

```bash
ESTUI_TEST_SOURCE=http://127.0.0.1:9200 \
ESTUI_TEST_TARGET=http://127.0.0.1:9201 \
go test ./internal/web -run '^TestElasticsearchIntegration$' -v -timeout=5m
```

These tests create, block, close/open, and clean up unique `estui-integration-*`
indices, covering new destinations, rename, staged overwrite, and same-cluster
reindexing, plus local/cross-cluster mapping changes with filtered destinations and
full original backups. Every case also reloads a saved checkpoint and uses Continue
to independently revalidate the completed copy and restore closed states. Run the
suite against a separate pair for each supported major version; it never reads
the application's configured cluster endpoints.
Optional `ESTUI_TEST_SOURCE_API_KEY`, `ESTUI_TEST_TARGET_API_KEY`,
`ESTUI_TEST_SOURCE_CA`, and `ESTUI_TEST_TARGET_CA` configure authentication/TLS.
The supplied Docker Compose file is a development fixture with security disabled;
its ports bind only to loopback. Do not use it as production configuration.

## Web UI

The UI source is in `web/` (React 19, strict TypeScript, Vite, CSS modules). Its
production build is committed to `internal/web/static` and embedded into the
binary, so building or running estui needs only Go. Node.js 22.12 or later is
needed only to change the UI:

```bash
cd web
npm ci
npm run dev     # hot-reloading UI; proxies /api to ESTUI_URL (default http://localhost:8080)
npm run check   # typecheck, lint, Vitest + Testing Library, then rebuild internal/web/static
npm run e2e     # builds estui and drives it in Google Chrome against read-only fake clusters
```

Commit the rebuilt `internal/web/static` together with UI source changes; CI
fails when the committed build differs from a fresh one. The page is served with
a strict Content-Security-Policy (scripts and styles from estui only), and all API
calls go through the typed client in `web/src/api`. The end-to-end run uses its
own temporary config, state and cache directories, so it never touches a running
estui or a real cluster, and it fails if the UI sends any write to a cluster.

## Continuous integration

`.github/workflows/ci.yml` runs on every push to `main` and every pull request:
gofmt, `go vet`, `go test -race` and a build; the web checks, the build
freshness check and the end-to-end tests; and the integration suite against
disposable Elasticsearch 7.17, 8.17 and 9.0 cluster pairs.
