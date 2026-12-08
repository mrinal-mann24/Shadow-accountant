// Pieces of the Issues pages that need no state: chips, board, list and the filter form. Usable from server components.
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { formatAgo } from '@/components/accountant/logic'
import {
  ISSUE_AREA_LABELS,
  ISSUE_AREAS,
  ISSUE_PRIORITY_LABELS,
  ISSUE_STATUS_LABELS,
  ISSUE_STATUSES,
  ISSUE_TYPE_LABELS,
  ISSUE_TYPES,
  issueKey,
  type IssuePriority,
  type IssueRow,
  type IssueSeverity,
  type IssueStatus,
  type IssueType,
} from '@/lib/issues/types'
import { cn } from '@/lib/utils'
import { BOARD_STATUSES, issuesHref, STATUS_FILTER_LABELS, type BoardStatus, type IssueFilters } from './logic'

const CHIP = 'inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium whitespace-nowrap'

const STATUS_TONE: Record<IssueStatus, string> = {
  new: 'bg-primary-soft text-accent-foreground',
  triaged: 'bg-secondary text-foreground',
  in_progress: 'bg-warning-soft text-warning',
  done: 'bg-success-soft text-success',
  wont_do: 'bg-secondary text-muted-foreground',
  duplicate: 'bg-secondary text-muted-foreground',
}

export function StatusChip({ status }: { status: IssueStatus }) {
  return <span className={cn(CHIP, STATUS_TONE[status])}>{ISSUE_STATUS_LABELS[status]}</span>
}

export function TypeChip({ type }: { type: IssueType }) {
  return <span className={cn(CHIP, 'border bg-card text-foreground')}>{ISSUE_TYPE_LABELS[type]}</span>
}

const SEVERITY_TONE: Record<IssueSeverity, string> = {
  blocker: 'bg-destructive-soft text-destructive',
  major: 'bg-warning-soft text-warning',
  minor: 'bg-secondary text-muted-foreground',
}
const SEVERITY_SHORT: Record<IssueSeverity, string> = { blocker: 'Blocker', major: 'Major', minor: 'Minor' }

export function SeverityChip({ severity }: { severity: IssueSeverity | null }) {
  if (!severity) return null
  return <span className={cn(CHIP, SEVERITY_TONE[severity])}>{SEVERITY_SHORT[severity]}</span>
}

export function PriorityChip({ priority }: { priority: IssuePriority | null }) {
  if (!priority) return null
  return (
    <span className={cn(CHIP, 'border bg-card font-mono', priority === 'p0' && 'border-destructive/40 text-destructive')} title="Priority">
      {ISSUE_PRIORITY_LABELS[priority]}
    </span>
  )
}

export function issueHref(number: number): string {
  return `/issues/${issueKey(number)}`
}

/** "3 d ago" for an issue's age, in mono like other numbers. */
function Age({ at, now }: { at: string; now: Date }) {
  return <span className="font-mono text-xs whitespace-nowrap text-muted-foreground tabular-nums">{formatAgo(at, now)}</span>
}

const COLUMN_LABELS: Record<BoardStatus, string> = { new: 'New', triaged: 'Triaged', in_progress: 'In progress', done: 'Done (last 14 days)' }

export function IssueBoard({ columns, now }: { columns: Record<BoardStatus, IssueRow[]>; now: Date }) {
  return (
    <div className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-4">
      {BOARD_STATUSES.map((s, i) => (
        <section
          key={s}
          aria-labelledby={`col-${s}`}
          className={cn('anim-rise flex flex-col gap-2 rounded-2xl border bg-secondary/40 p-2.5', `anim-d${i + 1}`)}
        >
          <h2 id={`col-${s}`} className="flex items-center justify-between px-1.5 pt-0.5 text-sm font-semibold">
            {COLUMN_LABELS[s]}
            <span className="rounded-full bg-card px-2 py-0.5 font-mono text-xs font-medium tabular-nums">{columns[s].length}</span>
          </h2>
          {columns[s].length === 0 ? (
            <p className="px-1.5 pb-1.5 text-xs text-muted-foreground">Nothing here.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {columns[s].map((r) => (
                <li key={r.id}>
                  <Link
                    href={issueHref(r.number)}
                    className="lift flex flex-col gap-2 rounded-xl border bg-card p-3 transition-colors hover:border-primary/40"
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs text-muted-foreground">{issueKey(r.number)}</span>
                      <Age at={r.created_at} now={now} />
                    </span>
                    <span className="line-clamp-2 text-sm font-medium">{r.title}</span>
                    <span className="flex flex-wrap items-center gap-1.5">
                      <TypeChip type={r.type} />
                      <SeverityChip severity={r.severity} />
                      <PriorityChip priority={r.priority} />
                    </span>
                    <span className="truncate text-xs text-muted-foreground">{r.reporter_name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  )
}

export function IssueList({ rows, now, showReporter, emptyText }: { rows: IssueRow[]; now: Date; showReporter: boolean; emptyText: string }) {
  if (rows.length === 0) {
    return <p className="anim-rise rounded-2xl border bg-card px-5 py-8 text-center text-sm text-muted-foreground">{emptyText}</p>
  }
  return (
    <ul className="anim-rise divide-y overflow-hidden rounded-2xl border bg-card">
      {rows.map((r) => (
        <li key={r.id}>
          <Link href={issueHref(r.number)} className="flex flex-col gap-1.5 px-4 py-3 transition-colors hover:bg-secondary/50 sm:flex-row sm:items-center sm:gap-4">
            <span className="w-16 shrink-0 font-mono text-xs text-muted-foreground">{issueKey(r.number)}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{r.title}</span>
              {showReporter && <span className="block truncate text-xs text-muted-foreground">{r.reporter_name}</span>}
            </span>
            <span className="flex flex-wrap items-center gap-1.5">
              <TypeChip type={r.type} />
              <SeverityChip severity={r.severity} />
              <PriorityChip priority={r.priority} />
              <StatusChip status={r.status} />
              <Age at={r.created_at} now={now} />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  )
}

const SELECT = 'h-9 rounded-lg border border-input bg-card px-2 text-sm'

/** GET form, like the Tickets filters. The board ignores status (it has its own columns), so it hides that field. */
export function IssueFiltersForm({ filters, reporters }: { filters: IssueFilters; reporters: { email: string; name: string }[] }) {
  const on = filters.type || filters.area || filters.reporter || filters.q || (filters.view === 'list' && filters.status !== 'open')
  return (
    <form
      action="/issues"
      role="search"
      aria-label="Filter issues"
      className="anim-rise anim-d1 mb-4 flex flex-col gap-2 rounded-2xl border bg-card p-3 sm:flex-row sm:flex-wrap sm:items-end"
    >
      <input type="hidden" name="view" value={filters.view} />
      {filters.view === 'list' && (
        <div className="flex flex-col gap-1">
          <label htmlFor="f-status" className="text-xs text-muted-foreground">
            Status
          </label>
          <select id="f-status" name="status" defaultValue={filters.status} className={SELECT}>
            {(['open', 'closed', 'all'] as const).map((s) => (
              <option key={s} value={s}>
                {STATUS_FILTER_LABELS[s]}
              </option>
            ))}
            {ISSUE_STATUSES.map((s) => (
              <option key={s} value={s}>
                Only {ISSUE_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="flex flex-col gap-1">
        <label htmlFor="f-type" className="text-xs text-muted-foreground">
          Type
        </label>
        <select id="f-type" name="type" defaultValue={filters.type ?? ''} className={SELECT}>
          <option value="">Any type</option>
          {ISSUE_TYPES.map((t) => (
            <option key={t} value={t}>
              {ISSUE_TYPE_LABELS[t]}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="f-area" className="text-xs text-muted-foreground">
          Where
        </label>
        <select id="f-area" name="area" defaultValue={filters.area ?? ''} className={SELECT}>
          <option value="">Anywhere</option>
          {ISSUE_AREAS.map((a) => (
            <option key={a} value={a}>
              {ISSUE_AREA_LABELS[a]}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="f-reporter" className="text-xs text-muted-foreground">
          Raised by
        </label>
        <select id="f-reporter" name="reporter" defaultValue={filters.reporter ?? ''} className={cn(SELECT, 'max-w-48')}>
          <option value="">Anyone</option>
          {reporters.map((r) => (
            <option key={r.email} value={r.email}>
              {r.name}
            </option>
          ))}
        </select>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <label htmlFor="f-q" className="text-xs text-muted-foreground">
          Search
        </label>
        <Input id="f-q" name="q" defaultValue={filters.q} placeholder="SHD-12 or words in the title" className="rounded-lg" />
      </div>
      <div className="flex gap-2">
        <Button type="submit" variant="outline" className="press rounded-lg">
          Apply
        </Button>
        {on && (
          <Button asChild variant="ghost" className="rounded-lg">
            <Link href={issuesHref({ view: filters.view })}>Reset</Link>
          </Button>
        )}
      </div>
    </form>
  )
}
