import { useEffect, useRef, useState, type ReactNode } from 'react'
import { StatusDot, type DotState } from '../../components/ui/primitives'
import styles from './Docs.module.css'

/** A code example with a language label and a copy button. */
export function Code({ lang, children }: { lang: string; children: string }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => { clearTimeout(timer.current) }, [])
  const text = children.replace(/^\n/, '').replace(/\n\s*$/, '')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => { setCopied(false) }, 1500)
    } catch {
      // Clipboard access can be refused; the text stays selectable.
    }
  }
  return (
    <figure className={styles.code}>
      <figcaption className={styles.codeBar}>
        <span>{lang}</span>
        <button type="button" className={styles.copy} onClick={() => void copy()} aria-label={`Copy ${lang} example`}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </figcaption>
      <pre>
        <code>{text}</code>
      </pre>
    </figure>
  )
}

export function Callout({ tone = 'info', title, children }: { tone?: 'info' | 'tip' | 'warn' | 'danger'; title: string; children: ReactNode }) {
  return (
    <aside className={styles.callout} data-tone={tone}>
      <strong>{title}</strong>
      <div>{children}</div>
    </aside>
  )
}

export function Kbd({ children }: { children: string }) {
  return <kbd className={styles.kbd}>{children}</kbd>
}

/** A reference table; the first column names each row. */
export function Table({ head, rows }: { head: readonly string[]; rows: readonly (readonly ReactNode[])[] }) {
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            {head.map((title, index) => (
              <th scope="col" key={index}>
                {title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells, row) => (
            <tr key={row}>
              {cells.map((cell, column) => (
                <td key={column}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** A connection dot with its meaning, as shown beside each node. */
export function Dot({ state, children }: { state: DotState; children: string }) {
  return (
    <span className={styles.dotLabel}>
      <StatusDot state={state} label={children} />
      {children}
    </span>
  )
}

/** Numbered steps. */
export function Steps({ children }: { children: ReactNode }) {
  return <ol className={styles.steps}>{children}</ol>
}
