import { useEffect, useId, useRef, type CSSProperties, type ReactNode } from 'react'
import { Button } from './ui/primitives'
import styles from './Dialog.module.css'

export { styles as dialogStyles }

interface DialogProps {
  title: ReactNode
  tone?: 'warn' | 'primary' | 'plain'
  aside?: ReactNode
  width?: number
  /** Buttons shown on the right of the footer. */
  actions: ReactNode
  /** Shown on the left of the footer; defaults to a Cancel button. */
  secondary?: ReactNode
  error?: string | null
  /** Replaces the body's default padding and scrolling. */
  bodyClassName?: string
  onClose: () => void
  children: ReactNode
}

/** A modal built on the native <dialog>: focus is trapped, Escape and a
 * backdrop click close it, and focus returns to the opener. */
export function Dialog({
  title,
  tone = 'plain',
  aside,
  width,
  actions,
  secondary,
  error,
  bodyClassName,
  onClose,
  children,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  })

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (!dialog.open) dialog.showModal()
    const cancel = (event: Event) => {
      event.preventDefault()
      onCloseRef.current()
    }
    dialog.addEventListener('cancel', cancel)
    return () => {
      dialog.removeEventListener('cancel', cancel)
      if (dialog.open) dialog.close()
      opener?.focus()
    }
  }, [])

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      style={width ? ({ '--dialog-width': `${width}px` } as CSSProperties) : undefined}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className={styles.header}>
        <h2 id={titleId} className={styles.title} data-tone={tone}>
          {title}
        </h2>
        {aside && <span className={styles.aside}>{aside}</span>}
      </div>
      <div className={bodyClassName ? `${styles.body} ${bodyClassName}` : styles.body}>
        {children}
        {error && (
          <div className={styles.error} role="alert">
            {error}
          </div>
        )}
      </div>
      <div className={styles.footer}>
        {secondary ?? (
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
        )}
        <div className={styles.actions}>{actions}</div>
      </div>
    </dialog>
  )
}

interface ConfirmProps {
  title: string
  message: ReactNode
  items?: readonly string[]
  confirmLabel: string
  danger?: boolean
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmDialog({ title, message, items, confirmLabel, danger, onConfirm, onCancel }: ConfirmProps) {
  return (
    <Dialog
      title={title}
      tone="warn"
      onClose={onCancel}
      actions={
        <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm} autoFocus>
          {confirmLabel}
        </Button>
      }
    >
      <p className={styles.message}>{message}</p>
      {items && items.length > 0 && (
        <ul className={styles.list}>
          {items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )}
    </Dialog>
  )
}
