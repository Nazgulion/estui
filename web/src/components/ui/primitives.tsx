import type { ComponentProps, HTMLAttributes, ReactNode } from 'react'
import { diskLevel } from '../../lib/format'
import type { ProgressKind } from '../../lib/status'
import styles from './ui.module.css'

function cx(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(' ')
}

type ButtonVariant = 'primary' | 'danger' | 'warn' | 'secondary'

export function Button({
  variant = 'primary',
  small = false,
  className,
  type = 'button',
  ...props
}: ComponentProps<'button'> & { variant?: ButtonVariant; small?: boolean }) {
  return (
    <button
      type={type}
      className={cx(styles.button, variant !== 'primary' && styles[variant], small && styles.small, className)}
      {...props}
    />
  )
}

export function TextInput({ className, ...props }: ComponentProps<'input'>) {
  return <input className={cx(styles.input, className)} autoComplete="off" spellCheck={false} {...props} />
}

export function Select({ className, ...props }: ComponentProps<'select'>) {
  return <select className={cx(styles.input, className)} {...props} />
}

export function Card({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return <section className={cx(styles.card, className)} {...props} />
}

export function CardHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cx(styles.cardHeader, className)} {...props} />
}

export type DotState = 'ok' | 'error' | 'testing' | 'idle'

export function StatusDot({ state, label }: { state: DotState; label: string }) {
  return <span className={styles.dot} data-state={state} role="img" aria-label={label} />
}

export function Badge({ children, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span className={styles.badge} {...props}>
      {children}
    </span>
  )
}

export function Meter({ percent, width, label }: { percent: number; width: number; label: string }) {
  const value = Math.min(100, Math.max(0, percent))
  return (
    <span
      className={styles.meter}
      style={{ width }}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
    >
      <span className={styles.meterFill} data-level={diskLevel(value)} style={{ width: `${value}%` }} />
    </span>
  )
}

export function ProgressMark({ kind }: { kind: ProgressKind }) {
  return <span className={styles.progress} data-kind={kind} aria-hidden="true" />
}

export type NoticeTone = 'info' | 'error' | 'busy'

export function Notice({
  tone,
  children,
  onDismiss,
}: {
  tone: NoticeTone
  children: ReactNode
  onDismiss?: () => void
}) {
  return (
    <div className={styles.notice} data-tone={tone} role={tone === 'error' ? 'alert' : 'status'}>
      <span className={styles.noticeText}>{children}</span>
      {onDismiss && (
        <button type="button" className={styles.dismiss} onClick={onDismiss} aria-label="Dismiss message">
          ×
        </button>
      )}
    </div>
  )
}

export function LiveConsent({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className={styles.liveConsent}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => {
          onChange(event.target.checked)
        }}
      />
      <span>
        <strong>Allow live copy — no write block</strong>
        <span>
          Important: estui will not block writes or alter source mappings/settings. Closed sources are
          temporarily opened, then closed again after copying or failure. A forced shutdown may leave them open
          until you restart and Continue. Verification checks the captured documents against the destination;
          later additions, updates and deletions are not synchronized. After successful verification, the
          destination is closed and its write block matches the source’s original state. The original is kept,
          and destination overwrite is disabled.
        </span>
      </span>
    </label>
  )
}

export function Summary({ text, tone }: { text: string | null; tone: 'live' | 'remap' }) {
  if (!text) return null
  return <div className={tone === 'live' ? styles.liveSummary : styles.remapSummary}>{text}</div>
}
