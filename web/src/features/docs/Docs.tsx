import { useRef, useState, type MouseEvent } from 'react'
import { Dialog } from '../../components/Dialog'
import { Button } from '../../components/ui/primitives'
import { CURRENT_VERSION } from '../../lib/changelog'
import { SECTIONS, type DocSection } from './content'
import { Kbd } from './parts'
import styles from './Docs.module.css'

const GROUPS = [...new Set(SECTIONS.map((section) => section.group))]

/** The user guide: a section index beside one scrolling article. */
export function Docs({ onClose }: { onClose: () => void }) {
  const [active, setActive] = useState(SECTIONS[0]?.id ?? '')
  const article = useRef<HTMLDivElement>(null)
  // A section chosen from the index stays highlighted until the article has
  // finished scrolling to it, even if it cannot reach the top.
  const chosen = useRef<string | null>(null)

  const jump = (id: string) => {
    const container = article.current
    const section = container?.querySelector<HTMLElement>(`#docs-${id}`)
    if (!container || !section) return
    const target = Math.min(section.offsetTop - 8, container.scrollHeight - container.clientHeight)
    chosen.current = Math.abs(target - container.scrollTop) > 1 ? id : null
    section.scrollIntoView({ block: 'start' })
    section.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true })
    setActive(id)
  }

  // Otherwise the highlighted entry is the last section whose top has
  // scrolled past the top of the article.
  const onScroll = () => {
    const container = article.current
    if (!container || chosen.current) return
    let current = SECTIONS[0]?.id ?? ''
    for (const section of container.querySelectorAll<HTMLElement>('[data-section]')) {
      if (section.offsetTop - container.scrollTop > 48) break
      current = section.dataset.section ?? current
    }
    if (container.scrollTop + container.clientHeight >= container.scrollHeight - 4) {
      current = SECTIONS.at(-1)?.id ?? current
    }
    setActive(current)
  }

  // In-page links (href="#id") move within the article instead of the URL.
  const onArticleClick = (event: MouseEvent) => {
    const link = (event.target as HTMLElement).closest('a')
    const href = link?.getAttribute('href')
    if (!href?.startsWith('#')) return
    event.preventDefault()
    jump(href.slice(1))
  }

  return (
    <Dialog
      title="Documentation"
      aside={`estui v${CURRENT_VERSION}`}
      width={1100}
      bodyClassName={styles.body}
      onClose={onClose}
      secondary={
        <span className={styles.hint}>
          Press <Kbd>?</Kbd> anywhere to open this guide
        </span>
      }
      actions={
        <Button variant="secondary" onClick={onClose} autoFocus>
          Close
        </Button>
      }
    >
      <nav className={styles.nav} aria-label="Documentation sections">
        {GROUPS.map((group) => (
          <div key={group} className={styles.group}>
            <p className={styles.groupTitle}>{group}</p>
            <ul>
              {SECTIONS.filter((section) => section.group === group).map((section) => (
                <li key={section.id}>
                  <button
                    type="button"
                    className={styles.navItem}
                    aria-current={active === section.id ? 'location' : undefined}
                    onClick={() => { jump(section.id) }}
                  >
                    {section.title}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div
        ref={article}
        className={styles.article}
        onScroll={onScroll}
        onScrollEnd={() => { chosen.current = null }}
        onClick={onArticleClick}
      >
        {SECTIONS.map((section) => (
          <Section key={section.id} section={section} />
        ))}
      </div>
    </Dialog>
  )
}

function Section({ section }: { section: DocSection }) {
  return (
    <section id={`docs-${section.id}`} data-section={section.id} className={styles.section} aria-labelledby={`docs-${section.id}-title`}>
      <p className={styles.eyebrow}>{section.group}</p>
      <h2 id={`docs-${section.id}-title`} tabIndex={-1}>
        {section.title}
      </h2>
      <p className={styles.lead}>{section.lead}</p>
      <div className={styles.prose}>{section.body}</div>
    </section>
  )
}
