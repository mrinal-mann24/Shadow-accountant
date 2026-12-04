'use client'
// Small building blocks shared by the Shadow GTM screens.
import { cn } from '@/lib/utils'
import { useGtm } from './provider'

type Tone = 'grey' | 'blue' | 'green' | 'amber' | 'red' | 'violet' | 'teal'
const TONES: Record<Tone, string> = {
  grey: 'bg-secondary text-muted-foreground',
  blue: 'bg-primary-soft text-accent-foreground',
  green: 'bg-success-soft text-success',
  amber: 'bg-warning-soft text-warning',
  red: 'bg-destructive-soft text-destructive',
  violet: 'bg-violet-soft text-violet',
  teal: 'bg-teal-soft text-teal',
}

export function Pill({ tone = 'grey', title, className, children }: { tone?: Tone; title?: string; className?: string; children: React.ReactNode }) {
  return (
    <span title={title} className={cn('inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-2 text-[11px] font-medium whitespace-nowrap', TONES[tone], className)}>
      {children}
    </span>
  )
}

export const verdictTone = (v: string): Tone => (v === 'Hot' ? 'green' : v === 'Warm' ? 'amber' : 'grey')
export const sentimentTone = (s: string): Tone =>
  s === 'warm' ? 'green' : s === 'cooling' ? 'amber' : s === 'at risk' ? 'red' : s === 'neutral' ? 'blue' : 'grey'

export function ScorePill({ score, verdict, confidence }: { score: number; verdict: string; confidence?: string }) {
  return (
    <Pill tone={verdictTone(verdict)} title={`Score ${score}/100, ${verdict}${confidence ? `, confidence ${confidence}` : ''}`} className="font-mono tabular-nums">
      {score}
    </Pill>
  )
}

export function NativeSelect({
  value,
  onChange,
  options,
  label,
  className,
}: {
  value: string
  onChange: (v: string) => void
  options: { value: string; label: string }[]
  label: string
  className?: string
}) {
  return (
    <select
      aria-label={label}
      title={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cn(
        'h-8 rounded-lg border bg-card px-2.5 text-[13px] outline-none transition-colors hover:border-foreground/20 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
        value && 'border-primary/40 bg-primary-soft text-accent-foreground',
        className,
      )}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  )
}

export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string; title?: string }[]; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-lg bg-secondary p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.title}
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            'h-7 rounded-md px-2.5 text-[13px] whitespace-nowrap transition-colors duration-200',
            o.value === value ? 'bg-card font-medium text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Kpi({ label, value, hint, tone }: { label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: 'danger' | 'success' }) {
  return (
    <div className="anim-rise flex flex-col gap-1.5 rounded-2xl border bg-card p-4">
      <div className="text-[13px] text-muted-foreground">{label}</div>
      <div className={cn('font-mono text-[24px] leading-none font-medium tracking-[-0.02em] tabular-nums', tone === 'danger' && 'text-destructive', tone === 'success' && 'text-success')}>{value}</div>
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </div>
  )
}

export function GtmTitle({ title, description, children }: { title: string; description?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="anim-rise mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-[28px] leading-tight font-semibold tracking-[-0.03em] md:text-[30px]">{title}</h1>
        {description && <p className="mt-1 max-w-3xl text-sm text-muted-foreground">{description}</p>}
      </div>
      {children}
    </div>
  )
}

/** A row that opens the lead drawer on click or Enter. */
export function leadRowProps(openLead: (row: number) => void, row: number) {
  return {
    role: 'button' as const,
    tabIndex: 0,
    onClick: () => openLead(row),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        openLead(row)
      }
    },
    className: 'cursor-pointer transition-colors hover:bg-secondary/60 focus-visible:bg-secondary/60 focus-visible:outline-none',
  }
}

export function Toasts() {
  const { toasts } = useGtm()
  return (
    <div aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 z-[60] flex flex-col items-end gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          role={t.tone === 'error' ? 'alert' : 'status'}
          className={cn(
            'anim-rise pointer-events-auto max-w-sm rounded-xl border px-3.5 py-2.5 text-sm shadow-lg',
            t.tone === 'error' ? 'border-destructive/30 bg-destructive-soft text-destructive' : 'bg-ink text-white',
          )}
        >
          {t.text}
        </div>
      ))}
    </div>
  )
}

export const fmtDate = (iso: string): string =>
  new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
