export interface Release {
  version: string
  date?: string
  summary: string
  changes: readonly (readonly [kind: string, text: string])[]
}

// Newest release first. The first entry also supplies the header version.
// Keep entries about user-visible changes; do not invent historical release dates.
export const RELEASES: readonly Release[] = [
  {
    version: '3.3.1',
    summary: 'Health waits run their full time',
    changes: [
      ['Fixed', 'Waiting for shard allocation after opening a closed index, and for green health around an overwrite, no longer fails early with an HTTP 408 error after 20 seconds. Elasticsearch answers a health wait that timed out with HTTP 408; estui now keeps polling and waits its full time (a minute for allocation, 30 seconds for green).'],
    ],
  },
  {
    version: '3.3.0',
    date: '2026-12-14',
    summary: 'Manage Node B indices without reconnecting',
    changes: [
      ['Added', 'The Indices tab has a Node A / Node B switch. Browsing and acting on Node B no longer means typing its host into Node A, which replaced the Node A connection and left the Migration tab showing the wrong hosts. Each node keeps its own filter, sorting and page.'],
      ['Added', 'Open, Close and Delete on both panels of the Migration tab, each acting on that panel’s own selection after a confirmation that names the node and cluster.'],
      ['Changed', 'Both migration panels can be selected. Start copies the selection on the side being copied from, and the count beside it names that node.'],
      ['Fixed', 'The Start Migration and Reindex with mapping dialogs name the connected clusters. They showed a host still being typed (or one whose test failed), which is not where the migration runs.'],
      ['Fixed', 'Opening a closed index no longer fails after 30 seconds while its shards are still being allocated; estui waits the full minute it intends to.'],
      ['Fixed', 'Wrong passwords no longer lock out browsers that are already signed in, such as other users behind the same reverse proxy, and a tab resending one stale password counts as a single wrong try.'],
      ['Fixed', 'Stopping or restarting estui no longer waits on a long Continue, or on a cluster that does not answer a connection test: after 30 seconds they are cancelled, and indices opened for reverification are closed again before estui exits.'],
    ],
  },
  {
    version: '3.2.0',
    date: '2026-12-03',
    summary: 'Rebuilt web interface, built-in documentation, a Stop button and a systemd service',
    changes: [
      ['Added', 'Run estui as a system service on a server: deploy/systemd/system/install.sh runs it as its own sandboxed estui user from boot, with state in /var/lib/estui. Members of the estui group start, stop and restart it, read its log, edit /etc/estui/config.yaml and deploy new binaries without sudo. The new -state-dir flag keeps state apart from the config.'],
      ['Added', 'Open estui to the network: listen on an address, with a required dashboard password (asked by the browser, with a lockout after wrong tries), an allowed_hosts list, and optional HTTPS via tls_cert and tls_key. The default is unchanged: localhost only, no password.'],
      ['Changed', 'estui starts without a config file and without any cluster: connect Node A when you need it, and Node B only for a migration. A config is still read for the port, logging and credentials, and a listed cluster that is unreachable no longer stops estui from starting.'],
      ['Added', 'Run estui as a systemd user service: deploy/systemd/install.sh builds, installs and starts it. Stopping or restarting it shuts down cleanly and checkpoints a running migration for Continue.'],
      ['Changed', 'A relative log_file is now written beside the config file, like the migration state, whatever folder estui is started from.'],
      ['Added', 'Documentation inside estui: click Docs in the top bar or press ? for a guide to configuration, browsing, migrating, live copy, mapping changes, recovery and troubleshooting, with copyable examples.'],
      ['Changed', 'The web interface was rebuilt. Refreshing no longer loses focus, scroll position or open sections, and a host you are typing is kept until a connection test succeeds. Errors appear on the page and risky actions ask in a dialog instead of browser pop-ups.'],
      ['Changed', 'A redesigned dark theme: one top bar for sections, status pills and right-aligned numbers in index tables, and the selection and start actions kept in reach at the bottom of the page.'],
      ['Added', 'Stop a running migration after confirming. The current index is left resumable and Continue picks it up again.'],
      ['Improved', 'While Continue reverifies completed copies, the page stays responsive and shows that verification is in progress; Continue, Check Compat and Abandon are locked until it finishes.'],
      ['Improved', 'An unreachable cluster keeps its configured address in the reconnect field. Node tags are remembered between visits.'],
      ['Security', 'The page is served with a strict Content-Security-Policy, and all text from clusters and error messages is shown as text, never interpreted as HTML.'],
      ['Removed', 'The unused /api/connect endpoint. Reconnect through Test, which checks the cluster before switching to it.'],
    ],
  },
  {
    version: '3.1.1',
    date: '2026-10-15',
    summary: 'Recovery and cluster-selection fixes',
    changes: [
      ['Fixed', 'Abandon restores temporarily opened sources before discarding recovery state. Connection, identity or restoration failures keep the checkpoint available.'],
      ['Fixed', 'Migration selects indices only on the source side. Changing direction or tabs clears selections to prevent applying actions on the wrong cluster. Indices named constructor can be selected normally.'],
      ['Fixed', 'Reverse migration preview uses the selected indices on Node B, and history shows the correct host direction.'],
      ['Fixed', 'An unavailable destination no longer hides a healthy source in the Indices tab.'],
      ['Fixed', 'Invalid or partial document counts and disk statistics are rejected. Disk watermarks reflect configured overrides.'],
    ],
  },
  {
    version: '3.1.0',
    date: '2026-10-15',
    summary: 'Live copies and easier index browsing',
    changes: [
      ['Added', 'Optional live copy without adding a source write block. Verification compares captured document IDs, routing and contents with the destination, and clearly states that later source changes are not synchronized.'],
      ['Improved', 'Closed sources can be temporarily opened for live copy and restored afterward. Saved state supports recovery through Continue after an interruption.'],
      ['Changed', 'Destinations stay write-blocked during verification. After success, they are closed and match the source’s original write-block state. Continue reapplies a temporary block for verification.'],
      ['Added', 'Sort index tables by name, creation date, open/closed status or size. Sorting covers all matching indices before pagination and keeps selections and filters.'],
      ['Added', 'Clickable version label and changelog in the top-right corner.'],
    ],
  },
  {
    version: '3.0',
    summary: 'Previous application baseline',
    changes: [
      ['Supported', 'Migrate between compatible clusters within Elasticsearch 7, 8 or 9; cross-major migrations are rejected. Elasticsearch 7 requires version 7.14 or later.'],
      ['Included', 'Mapping reindex with pasted or uploaded mappings, editable destination names, and explicit original-index retention or backup/removal choices.'],
      ['Included', 'Document verification, saved migration progress and index-level Continue, plus explicit destination collision handling.'],
      ['Included', 'Paginated index lists with search across all indices, filters preserved after actions, and closed-index search preview with state restoration.'],
    ],
  },
]

export const CURRENT_VERSION = RELEASES[0]?.version ?? 'dev'
