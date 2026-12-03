import type { RemapDraft } from '../../lib/remap'
import { IndexHeading, Route } from './RemapParts'
import styles from './Remap.module.css'

/** Every step the server will take, per index, before anything starts. */
export function Review({ draft }: { draft: RemapDraft }) {
  const live = draft.allowLiveSource
  return (
    <>
      <Route draft={draft} />
      {live && (
        <p className={styles.liveNote}>
          <strong>Live copy — no write block.</strong> Source mappings/settings are retained. Closed sources are
          temporarily opened and closed again afterward, including on failure. After a forced shutdown, restart and
          Continue to restore their state. Verification covers captured documents only, not later source changes.
          Original removal and overwrite are disabled.
        </p>
      )}
      {draft.query && (
        <p className={styles.filter}>
          Destination document filter: <code>{draft.query}</code>. Any backup includes <strong>all</strong> original
          documents.
        </p>
      )}
      {draft.plans.map((plan, position) => (
        <section key={plan.name} className={styles.index} aria-label={`Steps for ${plan.name}`}>
          <IndexHeading name={plan.name} position={position} />
          <ol className={styles.steps}>
            <li>
              {live
                ? 'Check cluster and source identities; require a new destination. Save the original source state, then temporarily open it if closed.'
                : 'Check cluster identities, source identity and write block; require unused destination and backup names.'}
            </li>
            <li>
              Create <strong>{plan.destination}</strong> on the destination with the supplied mapping and compatible
              source settings.
            </li>
            <li>
              {live
                ? 'Record a fingerprint and count of documents captured during copying. Independently read the destination and compare IDs, routing and contents with that fingerprint; verify the supplied mapping. Later source changes are not synchronized or verified.'
                : 'Copy documents, then verify IDs, routing, contents, and the supplied mapping. Mapping or document errors stop the operation.'}
            </li>
            {plan.originalAction === 'backup' && (
              <li>
                Create <strong>{plan.backupIndex}</strong> on the <strong>source cluster</strong>, using the original
                mapping and all original documents. Independently verify the backup and close it with writes blocked.
              </li>
            )}
            {plan.originalAction === 'keep' ? (
              <li>
                Keep the original index and mapping under <strong>{plan.name}</strong>;{' '}
                {live
                  ? 'retain its mappings/settings and restore its initial open/closed state.'
                  : 'restore its initial open/closed state.'}
              </li>
            ) : (
              <li className={styles.destructive}>
                Only after verification, permanently remove source index <strong>{plan.name}</strong> and its aliases.{' '}
                {plan.originalAction === 'delete' ? (
                  <strong>No original backup will be created.</strong>
                ) : (
                  'The original data and mapping remain in the verified backup.'
                )}
              </li>
            )}
            <li>
              After successful verification, close the new index and match the source’s original write-block state.
              Reopening it and updating application aliases are separate operator actions.
            </li>
          </ol>
          <details className={styles.preview}>
            <summary>Supplied mapping</summary>
            <pre>{plan.mapping}</pre>
          </details>
        </section>
      ))}
      <p className={styles.note}>
        {live
          ? 'Partial copies are retained after failure. Continue retries incomplete indices into fresh copies using a new source read; it does not synchronize later writes into finished copies.'
          : 'Backup copies preserve documents and mappings, not aliases or lifecycle policies. Partial copies are retained after failure; Continue may allocate a fresh name, shown in the job log. An uncertain original deletion stops for manual reconciliation.'}
      </p>
    </>
  )
}
