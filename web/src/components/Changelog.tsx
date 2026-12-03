import { RELEASES } from '../lib/changelog'
import { Dialog } from './Dialog'
import { Button } from './ui/primitives'
import styles from '../App.module.css'

export function Changelog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog
      title="What’s new"
      aside="Changes between estui versions"
      width={620}
      onClose={onClose}
      secondary={<span />}
      actions={
        <Button variant="secondary" onClick={onClose} autoFocus>
          Close
        </Button>
      }
    >
      {RELEASES.map((release, index) => (
        <section key={release.version} className={styles.release} aria-label={`Version ${release.version}`}>
          <div className={styles.releaseHeading}>
            <h3>v{release.version}</h3>
            {index === 0 && <span className={styles.current}>Current</span>}
            {release.date && <time dateTime={release.date}>{release.date}</time>}
          </div>
          <p className={styles.releaseSummary}>{release.summary}</p>
          <ul className={styles.changes}>
            {release.changes.map(([kind, text]) => (
              <li key={text}>
                <span className={styles.kind} data-kind={kind.toLowerCase()}>
                  {kind}
                </span>
                <span>{text}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </Dialog>
  )
}
