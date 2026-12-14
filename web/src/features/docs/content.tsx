import type { ReactNode } from 'react'
import { Callout, Code, Dot, Kbd, Steps, Table } from './parts'

export interface DocSection {
  id: string
  group: 'Getting started' | 'Using estui' | 'Reference'
  title: string
  /** One line shown under the title. */
  lead: string
  body: ReactNode
}

// Keep this in step with the behaviour it describes. Facts here come from the
// server and UI code; README.md has the full safety model.
export const SECTIONS: readonly DocSection[] = [
  {
    id: 'overview',
    group: 'Getting started',
    title: 'Overview',
    lead: 'A local dashboard for browsing Elasticsearch indices and copying them safely, within or between clusters.',
    body: (
      <>
        <p>
          estui runs on your machine and talks to one or two Elasticsearch clusters. It has two sections, switched
          with the tabs at the top:
        </p>
        <Table
          head={['Section', 'What it does']}
          rows={[
            [<strong key="i">Indices</strong>, 'Browse, filter and sort the indices on Node A or Node B, and open, close or delete them in bulk.'],
            [
              <strong key="m">Migration</strong>,
              'Copy selected indices from one node to the other (or within one cluster), optionally filtered by a query or reindexed with a new mapping. Interrupted migrations are resumed here.',
            ],
          ]}
        />
        <p>
          <strong>Node A</strong> and <strong>Node B</strong> are the two connections. estui starts with neither
          connected and needs no config: enter a cluster&rsquo;s address when you need it. The Indices tab needs only
          the node it shows; a migration needs both. Either can be pointed at another cluster at any time. The arrow
          between them on the Migration tab sets which way data is copied.
        </p>
        <Callout tone="tip" title="The core promise">
          A copy is only marked <em>completed</em> after estui independently reads every document on both sides and
          their counts and fingerprints match. Nothing is deleted unless you explicitly ask for it and confirm.
        </Callout>
      </>
    ),
  },
  {
    id: 'quick-start',
    group: 'Getting started',
    title: 'Quick start',
    lead: 'From an empty folder to your first verified copy in a few minutes.',
    body: (
      <>
        <Steps>
          <li>
            <strong>Start estui.</strong> No config is needed. From a source checkout, <code>go run .</code> works
            the same way.
            <Code lang="shell">{`
./estui                          # port 8080; reads ./config.yaml if there is one
./estui -port 8090               # another port
./estui /etc/estui/config.yaml   # another config (see Configuration)
`}</Code>
          </li>
          <li>
            <strong>Open the dashboard</strong> at <code>http://localhost:8080</code> and connect{' '}
            <strong>Node A</strong>: type its address, such as <code>http://es-a.internal:9200</code>, and press{' '}
            <Kbd>Enter</Kbd>. That is enough for the Indices tab.
          </li>
          <li>
            <strong>For a copy, connect Node B</strong> on the Migration tab the same way. A green dot next to each
            node means the connection works.
          </li>
          <li>
            <strong>Block writes on the indices you want to copy.</strong> A strict copy requires it, so the source
            cannot change while it is compared:
            <Code lang="Kibana Dev Tools">{`
PUT /orders-2024/_block/write
`}</Code>
          </li>
          <li>
            <strong>Copy.</strong> On the Migration tab, tick the indices, check the arrow points from source to
            destination, and click <strong>Start</strong>. Review the summary and confirm.
          </li>
        </Steps>
        <Callout title="Running on a server">
          estui listens on <code>127.0.0.1</code> by default. To use it on a remote machine, tunnel the port over SSH
          and open it locally, or open it to the network with a password (see Configuration):
          <Code lang="shell">{`ssh -L 8082:127.0.0.1:8082 user@server`}</Code>
        </Callout>
      </>
    ),
  },
  {
    id: 'service',
    group: 'Getting started',
    title: 'Running as a service',
    lead: 'Keep estui running with systemd: a system service on a server, or a user service on your machine.',
    body: (
      <>
        <h3>On a server: system service</h3>
        <p>
          The system service runs estui as its own <code>estui</code> user from boot, sandboxed, and is shared by every
          admin. Build the binary where Go is installed, copy it and <code>deploy/systemd/system</code> to the server,
          and run the installer once with sudo, naming the admins:
        </p>
        <Code lang="shell">{`
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -o estui-linux-amd64 .
scp -r estui-linux-amd64 deploy/systemd/system server:estui-install/
ssh -t server sudo estui-install/system/install.sh estui-install/estui-linux-amd64 alice bob
`}</Code>
        <p>
          Admins (those named, and whoever ran sudo) join the <code>estui</code> group and, from their next login,
          need no sudo for the daily work:
        </p>
        <Code lang="shell">{`
systemctl restart estui             # or stop / start; reset-failed after repeated failures
journalctl -u estui -f              # follow the log
$EDITOR /etc/estui/config.yaml      # optional settings; restart afterwards
`}</Code>
        <Table
          head={['Path', 'Contents']}
          rows={[
            [<code key="b">/opt/estui/bin/estui</code>, 'The binary. Admins may replace it, then restart.'],
            [<code key="c">/etc/estui/config.yaml</code>, 'Optional settings. Keep CA and TLS files here: the service cannot read home directories.'],
            [<code key="s">/var/lib/estui</code>, 'Migration state, history and log.'],
          ]}
        />
        <Code lang="shell — deploy a new version">{`
scp estui-linux-amd64 server:/opt/estui/bin/.estui.new
ssh server 'mv /opt/estui/bin/.estui.new /opt/estui/bin/estui && systemctl restart estui'
`}</Code>
        <h3>On your machine: user service</h3>
        <p>
          From a source checkout, one script builds estui, installs it as a systemd user service for you, and starts
          it. No root and no config are needed: it serves on port 8080 and keeps migration state and history in{' '}
          <code>~/.config/estui</code>. Pass a config to use another port, credentials or folder.
        </p>
        <Code lang="shell">{`
deploy/systemd/install.sh                        # ~/.config/estui/config.yaml, if it exists
deploy/systemd/install.sh ~/estui/config.yaml    # or any other config
`}</Code>
        <p>Run the same command again after updating estui to rebuild and restart it. Day to day:</p>
        <Code lang="shell">{`
systemctl --user status estui      # is it running, and on which address
journalctl --user -u estui -f      # follow the log
systemctl --user restart estui     # or stop / start
`}</Code>
        <Callout tone="tip" title="Start at boot">
          A user service runs while you are logged in. To have it start at boot instead, enable lingering once:
          <Code lang="shell">{`sudo loginctl enable-linger "$USER"`}</Code>
        </Callout>
        <Callout title="Stopping is safe">
          On stop or restart, estui stops taking requests, lets operations in progress finish, and stops a running
          migration at a resumable checkpoint, just like the <strong>Stop</strong> button. Click{' '}
          <strong>Continue</strong> after it starts again.
        </Callout>
      </>
    ),
  },
  {
    id: 'configuration',
    group: 'Getting started',
    title: 'Configuration',
    lead: 'Optional settings in config.yaml, with defaults.',
    body: (
      <>
        <p>
          estui runs without a config file. Add one to change the port or logging, or to give credentials for
          secured clusters, which a connection field cannot carry. Every key is optional.
        </p>
        <Table
          head={['Key', 'Meaning']}
          rows={[
            [<code key="p">port</code>, <>Port to serve on, default <code>8080</code>. The <code>-port</code> flag overrides it.</>],
            [<code key="lf">log_file</code>, <>Log file path, default <code>estui.log</code>. A relative path is beside the config file. Rotated automatically.</>],
            [<code key="ll">log_level</code>, <><code>debug</code>, <code>info</code> (default), <code>warn</code> or <code>error</code>.</>],
            [<code key="s">sources</code>, 'Clusters for Node A. The first one is connected at startup if it is reachable.'],
            [<code key="t">targets</code>, 'Clusters for Node B. The first one is connected at startup if it is reachable.'],
            [<code key="li">listen</code>, <>Address to serve on, without the port: <code>127.0.0.1</code> (default), one IP, or <code>0.0.0.0</code> for all. Anything but localhost requires <code>ui_password</code>.</>],
            [<code key="ah">allowed_hosts</code>, 'Names or IPs, without a port, that people type in the browser. Other hosts are refused. A specific listen IP is added for you.'],
            [<code key="up">ui_password</code>, 'Dashboard password, asked by the browser (any user name). Required, at least 12 characters, when listen is not localhost. Five different wrong passwords lock an address out for a minute; browsers already signed in keep working.'],
            [<><code>tls_cert</code> / <code>tls_key</code></>, 'PEM certificate and key: serve HTTPS. Set both or neither. Relative paths are beside the config.'],
          ]}
        />
        <p>Each entry in <code>sources</code> and <code>targets</code> takes:</p>
        <Table
          head={['Key', 'Meaning']}
          rows={[
            [<code key="n">name</code>, 'A label for logs and the UI.'],
            [<code key="h">hosts</code>, <>One <code>http://</code> or <code>https://</code> URL. Do not embed credentials in it.</>],
            [<><code>username</code> / <code>password</code></>, 'Basic authentication.'],
            [<code key="k">api_key</code>, 'An Elasticsearch API key (the base64 form), used instead of a username and password.'],
            [<code key="c">ca_cert</code>, 'Path to a PEM CA certificate for clusters with a private CA.'],
            [<code key="i">insecure_skip_verify</code>, 'Refused. Use ca_cert instead of turning certificate checks off.'],
          ]}
        />
        <Code lang="config.yaml — full example">{`
port: 8082
log_file: /var/log/estui/estui.log
log_level: info
sources:
  - name: prod-eu
    hosts: [https://es-prod.internal:9200]
    api_key: "VnVhQ2ZHY0JDZGJrUW0tZTVhT3g6dWkybHAyYXhUTm1zeWFrdzl0dk5udw=="
    ca_cert: /etc/estui/prod-ca.pem
  - name: prod-us
    hosts: [https://es-us.internal:9200]
    username: estui
    password: "s3cret"
targets:
  - name: staging
    hosts: [https://es-staging.internal:9200]
    api_key: "c3RhZ2luZy1rZXk6c2VjcmV0"
`}</Code>
        <Code lang="config.yaml — open to the network">{`
listen: 0.0.0.0
port: 8080
allowed_hosts: [migrate.prod.example, 10.0.0.5]
ui_password: "a long random secret"
tls_cert: /etc/estui/cert.pem
tls_key: /etc/estui/key.pem
`}</Code>
        <Callout tone="danger" title="Anyone who opens it can delete indices">
          Keep <code>ui_password</code> secret, use HTTPS (<code>tls_cert</code>/<code>tls_key</code> or a TLS proxy
          that keeps the Host header), and limit the port to admin machines with a firewall. Without HTTPS the
          password crosses the network readable, and estui logs a warning.
        </Callout>
        <Callout title="Credentials follow the host">
          When you type a host into a connection field, estui reuses the credentials and CA of the config entry with
          that host, whichever list it is in. A host that is not in the config is contacted without credentials.
        </Callout>
        <Callout tone="warn" title="Keep the state file with the config">
          Migration progress is saved to <code>migration_state.json</code> beside the config file (or where it would
          be, if there is none), whatever folder you start estui from. Keep it, and never delete it to get past an unresolved migration.
        </Callout>
      </>
    ),
  },
  {
    id: 'connections',
    group: 'Using estui',
    title: 'Connecting to clusters',
    lead: 'Point Node A and Node B at any host, test them, and read their health at a glance.',
    body: (
      <>
        <p>
          Nothing is connected when estui starts (unless a config lists clusters). Connect only what the task needs:
          one node for the Indices tab, Node A and Node B for a migration.
        </p>
        <p>
          Each connection row has a host field and a <strong>Test</strong> button (<strong>Reconnect</strong> on the
          Indices tab). estui only switches to a new host after the test succeeds, so a typo never drops a working
          connection. Press <Kbd>Enter</Kbd> in the field to test.
        </p>
        <Table
          head={['Dot', 'Meaning']}
          rows={[
            [<Dot key="g" state="ok">Green</Dot>, 'Connected.'],
            [<Dot key="a" state="testing">Amber, pulsing</Dot>, 'Testing.'],
            [<Dot key="r" state="error">Red</Dot>, 'The last test or refresh failed.'],
            [<Dot key="x" state="idle">Grey</Dot>, 'Not connected.'],
          ]}
        />
        <p>
          Next to a connected node you see its cluster name, version, node count and disk use. The bar turns amber,
          then red, as the disk fills.
        </p>
        <p>
          On the Migration tab you can give each node a <strong>tag</strong>, such as <em>Production</em> or{' '}
          <em>Staging</em>. Tags appear in dialogs and history, so it is always clear which side is which. They are
          remembered in this browser.
        </p>
        <Callout tone="tip" title="Copy within one cluster">
          Point both nodes at the same cluster. estui recognises it by cluster UUID and makes copies under new names
          instead of overwriting.
        </Callout>
      </>
    ),
  },
  {
    id: 'indices',
    group: 'Using estui',
    title: 'Indices tab',
    lead: 'Find indices on Node A or Node B quickly, then open, close or delete them in bulk.',
    body: (
      <>
        <h3>Choosing a node</h3>
        <p>
          The <strong>Node A</strong> / <strong>Node B</strong> switch at the left of the connection bar picks the
          cluster to browse. Both connections stay as they are, so you never retype a host to look at the other
          node. Each node keeps its own filter, sorting and page; switching clears the selection.
        </p>
        <h3>Filtering</h3>
        <p>
          The filter box takes a regular expression, matched anywhere in the index name and ignoring case. It filters
          the whole list before paging. An invalid expression shows everything.
        </p>
        <Table
          head={['Filter', 'Matches']}
          rows={[
            [<code key="1">logs</code>, <>Any name containing <em>logs</em>.</>],
            [<code key="2">^logs-2024</code>, <>Names starting with <em>logs-2024</em>.</>],
            [<code key="3">2024\.0[1-3]</code>, <>January to March 2024, as in <em>logs-2024.02.15</em>.</>],
            [<code key="4">^(orders|customers)-v\d+$</code>, <><em>orders-v2</em>, <em>customers-v10</em>, but not <em>orders-v2-old</em>.</>],
            [<code key="5">-old$|-tmp$</code>, <>Names ending in <em>-old</em> or <em>-tmp</em>.</>],
            [<code key="6">^(?!\.)</code>, 'Everything that does not start with a dot.'],
          ]}
        />
        <h3>Sorting and paging</h3>
        <p>
          Sort by name, creation date, open/closed status or size, in either direction. Sizes sort by bytes, and
          indices without a date or size always sort last. Show 10, 25, 50 or 100 rows per page, use the arrow
          buttons, or type a page number and press <Kbd>Enter</Kbd>.
        </p>
        <h3>Selecting</h3>
        <p>
          Click a row or its checkbox to select it. Selections survive paging and sorting. <strong>All matches</strong>{' '}
          selects every index the filter matches, across all pages; <strong>Clear matches</strong> deselects them.
        </p>
        <Callout tone="tip" title="Example: close last year’s log indices">
          Filter by <code>^logs-2025\.</code>, click <strong>All matches</strong>, then <strong>Close</strong> and
          confirm.
        </Callout>
        <h3>Bulk actions</h3>
        <p>
          <strong>Open</strong>, <strong>Close</strong> and <strong>Delete</strong> act on the selection and always ask
          first, naming the node and cluster and listing every index. estui checks that the node is still connected to
          the cluster you were looking at before acting. Indices that fail stay selected with the reason shown, so you can retry them.
        </p>
        <Callout tone="danger" title="Delete is permanent">
          Deleted indices cannot be recovered except from a snapshot. Bulk actions are disabled while a migration is
          running or waiting to be resumed.
        </Callout>
      </>
    ),
  },
  {
    id: 'migration',
    group: 'Using estui',
    title: 'Migrating indices',
    lead: 'Copy indices between clusters, or within one, and have every copy verified.',
    body: (
      <>
        <Steps>
          <li>
            <strong>Connect both nodes</strong> on the Migration tab. Index lists appear once both connections work.
          </li>
          <li>
            <strong>Choose the direction</strong> with the button between the nodes. Start copies the selection on
            the side being copied from; the count beside Start names that node.
          </li>
          <li>
            <strong>Select indices</strong> in that side’s panel, optionally narrowing the documents with a{' '}
            <a href="#query">query</a>.
          </li>
          <li>
            <strong>Add a description</strong> (optional). It labels the migration in history.
          </li>
          <li>
            <strong>Click Start</strong>, review the summary, choose what happens to names that already exist, and
            confirm.
          </li>
        </Steps>
        <p>
          Each panel also has its own <strong>Open</strong>, <strong>Close</strong> and <strong>Delete</strong> for the
          indices selected in it, on either node, so you can tidy up before or after a copy without leaving the tab.
          They ask first, like on the Indices tab.
        </p>
        <h3>Before you start</h3>
        <p>
          By default every source index must already have a write block, so it cannot change while being compared.
          Stop the applications that write to it, then:
        </p>
        <Code lang="Kibana Dev Tools">{`
PUT /orders-2024/_block/write

# Several at once:
PUT /logs-2024.01.*/_block/write
`}</Code>
        <p>
          estui never removes that block. If you cannot stop writers, use <a href="#live-copy">live copy</a>{' '}
          instead.
        </p>
        <h3>What a copy does</h3>
        <Steps>
          <li>Creates the destination with the source’s settings and mappings. Aliases and lifecycle policies are left out, and ingest pipelines are disabled.</li>
          <li>Opens closed sources if needed, then copies documents in batches through estui itself (scroll and bulk), never through remote reindex.</li>
          <li>Write-blocks and refreshes the destination, reads every document on both sides, and compares counts and a fingerprint of IDs, routing and contents.</li>
          <li>Closes the verified destination, matches its write block to the source’s, and returns closed sources to their original state.</li>
        </Steps>
        <h3>Destination names</h3>
        <Table
          head={['Situation', 'Destination']}
          rows={[
            ['Name is free on the other cluster', <>Same name, e.g. <code key="a">orders-2024</code>.</>],
            ['Name exists, “Reindex into a new name” (default)', <code key="b">orders-2024_reindex_&lt;suffix&gt;</code>],
            ['Name exists, “Overwrite”', <>Same name, after a verified staging copy. See below.</>],
            ['Both nodes are the same cluster', <code key="c">reindex_orders-2024_&lt;suffix&gt;</code>],
          ]}
        />
        <Callout tone="danger" title="Overwrite replaces data permanently">
          Overwrite needs a separate acknowledgement and a write-blocked destination. estui first builds and verifies
          a staging copy, then deletes the old destination (with its aliases) and clones the staging copy into the
          name. This is not atomic: a failure after the delete can leave the name empty, with the staging copy
          retained. Only documents matching the query are included.
        </Callout>
      </>
    ),
  },
  {
    id: 'query',
    group: 'Using estui',
    title: 'Filtering documents with a query',
    lead: 'Copy only the documents you need, using Lucene query syntax.',
    body: (
      <>
        <p>
          The <strong>Query</strong> field above the index panels applies to every selected index. Leave it empty
          (or <code>*</code>) to copy all documents. It is an Elasticsearch <code>query_string</code> query:
        </p>
        <Table
          head={['Query', 'Copies']}
          rows={[
            [<code key="1">status:active</code>, <>Documents whose <em>status</em> is <em>active</em>.</>],
            [<code key="2">level:(error OR warn)</code>, 'Errors and warnings.'],
            [<code key="3">{'@timestamp:[2024-01-01 TO 2024-04-01}'}</code>, 'The first quarter of 2024: start included, end excluded.'],
            [<code key="4">customer.id:42 AND NOT deleted:true</code>, 'One customer’s live records.'],
            [<code key="5">_exists_:email</code>, <>Documents that have an <em>email</em> field.</>],
            [<code key="6">region:eu* AND amount:&gt;=100</code>, 'Prefix and range together.'],
          ]}
        />
        <p>
          To check a query before copying, pick one of the selected indices in the preview list and click{' '}
          <strong>Preview</strong>. It shows how many documents match. A closed index is opened briefly for the count
          and closed again.
        </p>
        <Callout tone="warn" title="Use fixed dates">
          The query is evaluated more than once (copy, verification, and Continue). Relative dates like{' '}
          <code>now-7d</code> move between runs and break verification; write the dates out.
        </Callout>
        <Callout title="Filtered copies keep the original">
          With a query, a reindex can remove the original only after a full backup, and an overwrite replaces the
          destination with just the matching documents.
        </Callout>
      </>
    ),
  },
  {
    id: 'live-copy',
    group: 'Using estui',
    title: 'Live copy (no write block)',
    lead: 'Copy an index that is still being written to, with a narrower guarantee.',
    body: (
      <>
        <p>
          Tick <strong>Allow live copy — no write block</strong> in the start dialog, the mapping wizard or the
          Continue card. estui then copies without requiring or adding a source write block, and never changes the
          source’s settings or mappings.
        </p>
        <Table
          head={['', 'Strict copy (default)', 'Live copy']}
          rows={[
            ['Source must be write-blocked', 'Yes', 'No'],
            ['Verified against', 'The source, read again after copying', 'The documents captured while copying'],
            ['Later writes and deletes', 'Impossible: the source is blocked', 'Not copied; this is a snapshot, not replication'],
            ['Original removal, backup, overwrite', 'Allowed with confirmation', 'Not allowed'],
            ['Result status', <strong key="c">completed</strong>, <strong key="l">Live copy</strong>],
          ]}
        />
        <p>
          Closed sources are opened for the copy and closed again afterwards, even on failure. If estui is killed
          mid-copy, start it again and click <strong>Continue</strong> to restore them.
        </p>
        <Callout tone="warn" title="Not ready for cutover">
          A live copy proves the destination holds what was read, not that it equals the source now. Use a strict copy
          before switching applications or deleting the original.
        </Callout>
      </>
    ),
  },
  {
    id: 'remap',
    group: 'Using estui',
    title: 'Reindex with a new mapping',
    lead: 'Copy indices into new indices with changed field types, then optionally retire the originals.',
    body: (
      <>
        <Steps>
          <li>Select indices on the Migration tab and set the direction. For an in-place change, point both nodes at the same cluster.</li>
          <li>Click <strong>Reindex with mapping</strong>.</li>
          <li>For each index, paste a mapping or upload a JSON file (up to 1 MiB), and adjust the suggested destination name <code>tmp_reindexed_&lt;name&gt;_&lt;suffix&gt;</code>.</li>
          <li>Choose what happens to the original after verification.</li>
          <li>Click <strong>Review steps</strong>, read the plan, and click <strong>Start reindex</strong>.</li>
        </Steps>
        <h3>Accepted mapping formats</h3>
        <p>Any of these three shapes works; they all describe the same mapping:</p>
        <Code lang="JSON — mappings object">{`
{
  "properties": {
    "order_id":   { "type": "keyword" },
    "amount":     { "type": "scaled_float", "scaling_factor": 100 },
    "created_at": { "type": "date" },
    "note":       { "type": "text", "fields": { "raw": { "type": "keyword" } } }
  }
}
`}</Code>
        <Code lang="JSON — wrapped">{`
{ "mappings": { "properties": { "order_id": { "type": "keyword" } } } }
`}</Code>
        <Code lang="JSON — GET /orders-2024/_mapping response">{`
{ "orders-2024": { "mappings": { "properties": { "order_id": { "type": "keyword" } } } } }
`}</Code>
        <Callout tone="tip" title="Example: turn a text field into a keyword">
          Run <code>GET /orders-2024/_mapping</code>, change <code>"order_id": {'{ "type": "text" }'}</code> to{' '}
          <code>{'{ "type": "keyword" }'}</code>, and paste the whole response. Fields you leave out are mapped
          dynamically as usual.
        </Callout>
        <h3>What happens to the original</h3>
        <Table
          head={['Option', 'Effect']}
          rows={[
            [<strong key="k">Keep original unchanged</strong>, 'Default. The original stays as it is.'],
            [
              <strong key="b">Back up original, then remove old name</strong>,
              <>A full copy of the original, with its original mapping and all documents, is made on the source cluster as <code key="n">original_&lt;name&gt;_&lt;suffix&gt;</code>, verified and closed. Then the original name is removed.</>,
            ],
            [
              <strong key="d">Remove original without backup</strong>,
              'The original is deleted after the new copy is verified. Not allowed with a query.',
            ],
          ]}
        />
        <Callout tone="danger" title="Removing an original">
          Removal needs a separate acknowledgement, removes the original’s aliases too, and only happens after the
          new copy (and backup, if chosen) has been verified. Switching applications to the new index is up to you.
        </Callout>
        <p>
          Supply mappings only: settings, aliases and full create-index requests are rejected. Existing analysis
          settings are reused, so custom analyzers must already exist on the source. Mappings that disable or filter{' '}
          <code>_source</code> are refused, because the copy could not be verified. Destination and backup names must
          be unused; this flow never overwrites.
        </p>
      </>
    ),
  },
  {
    id: 'jobs',
    group: 'Using estui',
    title: 'Watching and stopping a migration',
    lead: 'Follow each index as it copies, read its log, or stop the run safely.',
    body: (
      <>
        <p>
          While a migration runs, the <strong>Migration Jobs</strong> card lists every index with its status and
          progress. Open <strong>logs</strong> under an index to see its recent log lines (the last 200 are kept).
          The run stops at the first failure.
        </p>
        <p>
          <strong>Stop</strong> asks for confirmation, then cancels the run. The index being copied fails with a
          resumable checkpoint and its partial copy is kept. If a delete or clone is in progress, it is allowed to
          finish first, so Stop never leaves a destructive step half-done.
        </p>
        <Callout title="After stopping">
          The migration waits on the Migration tab. Use <strong>Continue</strong> to resume or{' '}
          <strong>Abandon</strong> to give up. See <a href="#recovery">Resuming</a>.
        </Callout>
      </>
    ),
  },
  {
    id: 'recovery',
    group: 'Using estui',
    title: 'Resuming an interrupted migration',
    lead: 'Pick up after a failure, a Stop or a restart, without redoing finished work.',
    body: (
      <>
        <p>
          A migration that did not finish is saved and shown at the top of the Migration tab with each index’s state.
          No new migration can start until it is resolved.
        </p>
        <Steps>
          <li>
            <strong>Reconnect the original clusters.</strong> Click a saved host in the card, or{' '}
            <strong>Use saved endpoint</strong>, then <strong>Reconnect</strong>.
          </li>
          <li>
            <strong>Check Compat</strong> confirms each node is the same cluster as before, by UUID. If Node A and
            Node B are swapped, it offers <strong>Swap &amp; Continue</strong>.
          </li>
          <li>
            <strong>Continue</strong> first re-verifies the copies that already finished, then restarts unfinished
            ones in fresh indices. The page stays usable while it verifies.
          </li>
        </Steps>
        <p>
          <strong>Abandon</strong> closes any sources estui opened, keeps every copy made so far, and moves the
          migration to history. It cannot be continued afterwards.
        </p>
        <Callout tone="warn" title="When estui asks for manual reconciliation">
          If estui was interrupted in the middle of deleting or cloning an index, it cannot know whether that step
          happened, so Continue and Abandon both stop rather than guess. Check the index names and UUIDs in the job
          log against the cluster, and fix the state by hand. Never delete <code>migration_state.json</code> to force
          a retry.
        </Callout>
      </>
    ),
  },
  {
    id: 'history',
    group: 'Using estui',
    title: 'History',
    lead: 'A record of every finished or abandoned migration.',
    body: (
      <>
        <p>
          <strong>Migration History</strong>, at the bottom of the Migration tab, shows each migration’s
          description, hosts, direction, completion time, duration and index count. Open{' '}
          <strong>Show indices</strong> to see where each index was copied, its document count, and anything that
          did not complete. Live copies carry a note on what was and was not verified.
        </p>
      </>
    ),
  },
  {
    id: 'statuses',
    group: 'Reference',
    title: 'Job statuses',
    lead: 'What each index status means.',
    body: (
      <Table
        head={['Status', 'Meaning']}
        rows={[
          [<code key="q">queued</code>, 'Waiting for its turn.'],
          [<code key="r">running</code>, 'Copying documents.'],
          [<code key="v">verifying</code>, 'The copy is verified; mapping-reindex steps such as the backup or removal remain.'],
          [<code key="vd">verified</code>, 'For an overwrite: the staging copy is verified; replacing the destination remains.'],
          [<code key="c">completed</code>, 'Copied and independently verified. Done.'],
          [<code key="l">Live copy</code>, 'Copied and verified against the captured documents only. See Live copy.'],
          [<code key="s">skipped</code>, 'Not copied, for example an existing name you chose to skip through the API.'],
          [<code key="f">failed</code>, 'Stopped with an error. Continue retries it in a fresh index.'],
          [<code key="a">abandoned</code>, 'The migration was abandoned before this index finished.'],
        ]}
      />
    ),
  },
  {
    id: 'safety',
    group: 'Reference',
    title: 'Safety and limits',
    lead: 'What estui guarantees, and what it deliberately does not do.',
    body: (
      <>
        <h3>Supported versions</h3>
        <p>
          Copies run between matching major versions: <strong>7 → 7</strong> (7.14 or newer on both sides),{' '}
          <strong>8 → 8</strong> and <strong>9 → 9</strong>, across minor and patch releases. Cross-major copies and
          prereleases are refused.
        </p>
        <h3>Not copied</h3>
        <ul>
          <li>Aliases and lifecycle (ILM) policies. Destination templates that would add them are rejected.</li>
          <li>Default and final ingest pipelines, which are disabled on copies.</li>
          <li>System indices, data streams, cluster settings, users, roles and templates.</li>
        </ul>
        <h3>Requirements</h3>
        <ul>
          <li>Source credentials must see every document and field; filtered security roles cannot prove a complete copy.</li>
          <li>Indices with disabled or filtered <code>_source</code> cannot be copied.</li>
          <li>Keep sources, templates and index names stable during a migration: no rollover, lifecycle deletes or other tools on the same indices.</li>
        </ul>
        <h3>Access</h3>
        <p>
          By default the dashboard listens on <code>127.0.0.1</code>, accepts only <code>localhost</code> addresses on
          its own port, and refuses cross-site requests, with no login: anyone who can reach the port on this machine
          can use it. Opened to the network with <code>listen</code>, it requires <code>ui_password</code> and accepts
          only the <code>allowed_hosts</code> names. Only one estui can run per user and state file.
        </p>
        <Callout tone="warn" title="Not a backup">
          estui copies indices; it does not replace Elasticsearch snapshots. Keep tested snapshots of anything you
          cannot lose.
        </Callout>
      </>
    ),
  },
  {
    id: 'troubleshooting',
    group: 'Reference',
    title: 'Troubleshooting',
    lead: 'Common messages and how to resolve them.',
    body: (
      <>
        <Table
          head={['Message', 'What to do']}
          rows={[
            [
              <q key="1">no enforced source write block found</q>,
              <>Block writes on the source (<code key="c">PUT /index/_block/write</code>), or tick <em>Allow live copy</em>.</>,
            ],
            [
              <q key="2">unsupported Elasticsearch version</q>,
              'The clusters are on different major versions, or older than 7.14. Copy between matching majors.',
            ],
            [
              <q key="3">connected clusters do not match the saved migration</q>,
              'Reconnect the original clusters using the saved hosts on the recovery card, then Check Compat.',
            ],
            [
              <q key="4">template … supplies aliases or lifecycle settings</q>,
              'A destination index template would add aliases or ILM. Narrow its pattern, or choose a destination name it does not match.',
            ],
            [
              <q key="5">filtered or disabled _source cannot guarantee a complete copy</q>,
              'The index does not store full documents, so a copy cannot be verified.',
            ],
            [
              <q key="6">must have green health before clone/replacement</q>,
              'Wait for the cluster to allocate the staging copy’s shards, or free disk space, then Continue.',
            ],
            [
              <q key="7">another estui process holds …/process.lock</q>,
              <>estui is already running for this user, perhaps as the service. Use that one, or stop it first (<code key="s">systemctl --user stop estui</code>).</>,
            ],
            [
              <q key="8">localhost access required</q>,
              <>Open estui as <code key="u">http://localhost:&lt;port&gt;</code> or <code key="v">127.0.0.1</code>, not by another hostname. Use an SSH tunnel, or <code key="l">listen</code> with <code key="a">allowed_hosts</code>, for remote access.</>,
            ],
            [
              <q key="10">this address is not in allowed_hosts</q>,
              <>The name or IP in the browser&rsquo;s address bar is not listed. Add it to <code key="a">allowed_hosts</code> (without a port) and restart.</>,
            ],
            [
              <q key="11">set ui_password</q>,
              <>estui refuses to start on a network address without a dashboard password. Add <code key="p">ui_password</code> (12+ characters) to the config.</>,
            ],
            [
              <q key="9">original deletion outcome is unknown; manual reconciliation required</q>,
              'estui stopped mid-delete. Check whether the original still exists and reconcile by hand. See Resuming.',
            ],
          ]}
        />
        <h3>Getting more detail</h3>
        <p>
          Each index’s log is under <strong>logs</strong> on the jobs card. For everything else, raise the log level
          and restart:
        </p>
        <Code lang="config.yaml">{`
log_level: debug
log_file: estui.log
`}</Code>
      </>
    ),
  },
  {
    id: 'shortcuts',
    group: 'Reference',
    title: 'Keyboard shortcuts',
    lead: 'Move around without the mouse.',
    body: (
      <Table
        head={['Keys', 'Action']}
        rows={[
          [<Kbd key="q">?</Kbd>, 'Open this documentation.'],
          [<Kbd key="e">Esc</Kbd>, 'Close a dialog.'],
          [<><Kbd>←</Kbd> <Kbd>→</Kbd></>, 'Switch between Indices and Migration when a tab is focused.'],
          [<Kbd key="n">Enter</Kbd>, 'Test a connection from its host field, or go to a typed page number.'],
          [<Kbd key="t">Tab</Kbd>, 'Move between controls. Focus stays inside open dialogs.'],
        ]}
      />
    ),
  },
]
