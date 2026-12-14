import { useCallback, useEffect, useState, type KeyboardEvent } from 'react'
import { useApi } from './api/context'
import type { Direction, Side } from './api/types'
import { Changelog } from './components/Changelog'
import { Notice } from './components/ui/primitives'
import { Docs } from './features/docs/Docs'
import { IndicesTab } from './features/indices/IndicesTab'
import { MigrationTab, type MigrationForm } from './features/migration/MigrationTab'
import { useConnections } from './hooks/useConnections'
import { useDashboard } from './hooks/useDashboard'
import { useScopedState } from './hooks/useScopedState'
import { useStoredState } from './hooks/useStoredState'
import { CURRENT_VERSION } from './lib/changelog'
import { applyViewChange, DEFAULT_VIEW, type ListView, type ViewChange } from './lib/indexList'
import styles from './App.module.css'

type Tab = 'indices' | 'migration'
/** Each index list keeps its own view: the Indices tab's per node, and the two migration panels. */
type ListKey = `indices.${Side}` | Side
type Selections = Record<Side, ReadonlySet<string>>

const TABS: readonly { id: Tab; label: string }[] = [
  { id: 'indices', label: 'Indices' },
  { id: 'migration', label: 'Migration' },
]

const NO_SELECTIONS: Selections = { source: new Set(), target: new Set() }

export function App({ pollInterval = 3000 }: { pollInterval?: number }) {
  const api = useApi()
  const { dashboard, refresh } = useDashboard(api, pollInterval)
  const [tab, setTab] = useState<Tab>('indices')
  // The node the Indices tab shows; kept across tab switches.
  const [indicesSide, setIndicesSide] = useState<Side>('source')
  const [direction, setDirection] = useState<Direction>('source->target')
  const [connectionEpoch, setConnectionEpoch] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)
  const [showChangelog, setShowChangelog] = useState(false)
  const [showDocs, setShowDocs] = useState(false)
  useDocsShortcut(useCallback(() => { setShowDocs(true) }, []))
  const [form, setForm] = useState<MigrationForm>({ query: '', description: '' })
  const [tagA, setTagA] = useStoredState('estui.tag.nodeA')
  const [tagB, setTagB] = useStoredState('estui.tag.nodeB')
  const [views, setViews] = useState<Record<ListKey, ListView>>({
    'indices.source': DEFAULT_VIEW,
    'indices.target': DEFAULT_VIEW,
    source: DEFAULT_VIEW,
    target: DEFAULT_VIEW,
  })

  // Each node has its own selection, and it only ever applies to the tab,
  // node, direction and clusters it was made on: changing any of them, or
  // reconnecting, clears it.
  const selectionScope = [
    tab,
    indicesSide,
    direction,
    dashboard.source.info?.cluster_uuid ?? '',
    dashboard.target.info?.cluster_uuid ?? '',
    connectionEpoch,
  ].join('|')
  const [selections, setSelections] = useScopedState(selectionScope, NO_SELECTIONS)
  const select = (side: Side, update: (current: ReadonlySet<string>) => ReadonlySet<string>) => {
    setSelections((prev) => ({ ...prev, [side]: update(prev[side]) }))
  }

  const connections = useConnections(api, dashboard, refresh, {
    onConnected: useCallback(() => { setConnectionEpoch((n) => n + 1) }, []),
    onError: setNotice,
  })

  const changeView = (key: ListKey, change: ViewChange) => {
    const side: Side = key === 'target' || key === 'indices.target' ? 'target' : 'source'
    const cluster = dashboard[side].info?.cluster_uuid
    setViews((prev) => ({ ...prev, [key]: applyViewChange(prev[key], change, cluster) }))
  }

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    const next = TABS[(TABS.findIndex((t) => t.id === tab) + 1) % TABS.length]
    if (!next) return
    setTab(next.id)
    document.getElementById(`tab-${next.id}`)?.focus()
  }

  return (
    <div className={styles.app}>
      <header className={styles.header}>
        <div className={styles.brand}>
          <Logo />
          <span className={styles.logo}>estui</span>
          <h1 className={styles.subtitle}>Elasticsearch TUI</h1>
        </div>

        <nav className={styles.tabs} role="tablist" aria-label="Sections">
          {TABS.map(({ id, label }) => (
            <button
              key={id}
              id={`tab-${id}`}
              type="button"
              role="tab"
              className={styles.tab}
              aria-selected={tab === id}
              aria-controls="panel"
              tabIndex={tab === id ? 0 : -1}
              onKeyDown={onTabKey}
              onClick={() => { setTab(id) }}
            >
              {label}
            </button>
          ))}
        </nav>

        <button
          type="button"
          className={styles.docs}
          aria-haspopup="dialog"
          title="Documentation (?)"
          onClick={() => { setShowDocs(true) }}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2.5 3.2c1.9-.6 3.8-.4 5.5.8v9.3c-1.7-1.2-3.6-1.4-5.5-.8zM13.5 3.2c-1.9-.6-3.8-.4-5.5.8v9.3c1.7-1.2 3.6-1.4 5.5-.8z" />
          </svg>
          Docs
        </button>
        <button
          type="button"
          className={styles.version}
          aria-haspopup="dialog"
          aria-label={`estui v${CURRENT_VERSION} — view changelog`}
          title="View changelog"
          onClick={() => { setShowChangelog(true) }}
        >
          v{CURRENT_VERSION}
        </button>
      </header>

      <main id="panel" className={styles.main} role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {notice && (
          <Notice tone="error" onDismiss={() => { setNotice(null) }}>
            {notice}
          </Notice>
        )}
        {!dashboard.loaded ? (
          <p className={styles.loading} role="status">
            Loading…
          </p>
        ) : tab === 'indices' ? (
          <IndicesTab
            side={indicesSide}
            onSideChange={setIndicesSide}
            cluster={dashboard[indicesSide]}
            connections={connections}
            view={views[`indices.${indicesSide}`]}
            onViewChange={(change) => { changeView(`indices.${indicesSide}`, change) }}
            selected={selections[indicesSide]}
            onSelect={(update) => { select(indicesSide, update) }}
            refresh={refresh}
          />
        ) : (
          <MigrationTab
            dashboard={dashboard}
            connections={connections}
            direction={direction}
            onFlip={() => {
              setDirection((d) => (d === 'source->target' ? 'target->source' : 'source->target'))
            }}
            tags={{ source: tagA, target: tagB }}
            onTagChange={(side, value) => { (side === 'source' ? setTagA : setTagB)(value) }}
            form={form}
            onFormChange={setForm}
            views={{ source: views.source, target: views.target }}
            onViewChange={changeView}
            selected={selections}
            onSelect={select}
            refresh={refresh}
            notify={setNotice}
          />
        )}
      </main>

      <footer className={styles.footer}>
        <span className={styles.status}>
          <span className={styles.statusDot} data-ok={dashboard.source.ok || undefined} aria-hidden="true" />
          {dashboard.source.indices.length} src · {dashboard.target.indices.length} tgt indices
        </span>
        <span className={styles.clusters}>
          {(['source', 'target'] as const).map((side) => {
            const name = dashboard[side].info?.cluster_name
            return name ? <span key={side}>{side === 'source' ? 'A' : 'B'} · {name}</span> : null
          })}
        </span>
      </footer>

      {showChangelog && <Changelog onClose={() => { setShowChangelog(false) }} />}
      {showDocs && <Docs onClose={() => { setShowDocs(false) }} />}
    </div>
  )
}

/** Opens the guide on "?", unless the user is typing or a dialog is open. */
function useDocsShortcut(open: () => void) {
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== '?' || event.ctrlKey || event.metaKey || event.altKey) return
      const target = event.target
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select'))) return
      if (document.querySelector('dialog[open]')) return
      event.preventDefault()
      open()
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [open])
}

/** The estui mark: a four-point star in the accent gradient. */
function Logo() {
  return (
    <svg className={styles.mark} viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="estui-mark" x1="4" y1="4" x2="28" y2="28" gradientUnits="userSpaceOnUse">
          <stop stopColor="#b59cff" />
          <stop offset="1" stopColor="#6a8dff" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill="#141724" />
      <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" fill="none" stroke="#ffffff" strokeOpacity="0.1" />
      <path d="M16 5c.9 5.6 4.4 9.1 11 11-6.6 1.9-10.1 5.4-11 11-.9-5.6-4.4-9.1-11-11 6.6-1.9 10.1-5.4 11-11z" fill="url(#estui-mark)" />
    </svg>
  )
}
