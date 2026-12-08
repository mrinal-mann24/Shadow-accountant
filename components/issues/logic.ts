// Pure helpers for the Issues pages (specs/shadow-issues-v1.md, screen 2): filters from the URL, the board's columns,
// and plain-English history lines. No I/O, so they are unit tested; the rows come from lib/data (already scoped).
import {
  CLOSED_STATUSES,
  ISSUE_AREAS,
  ISSUE_PRIORITIES,
  ISSUE_PRIORITY_LABELS,
  ISSUE_STATUS_LABELS,
  ISSUE_STATUSES,
  ISSUE_TYPES,
  parseIssueKey,
  type ActivityEntry,
  type IssueArea,
  type IssueRow,
  type IssueStatus,
  type IssueType,
} from '@/lib/issues/types'

export type IssueView = 'board' | 'list'
/** A group of statuses, or one status. */
export type StatusFilter = 'open' | 'closed' | 'all' | IssueStatus
export type IssueFilters = {
  view: IssueView
  status: StatusFilter
  type?: IssueType
  area?: IssueArea
  /** Reporter email, lower case. Admins and Engineers only. */
  reporter?: string
  q: string
}

export const STATUS_FILTER_LABELS: Record<'open' | 'closed' | 'all', string> = { open: 'Open', closed: 'Closed', all: 'All' }

type Params = Record<string, string | string[] | undefined>
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
const oneOf = <T extends string>(list: readonly T[], v: string | undefined): T | undefined =>
  v !== undefined && (list as readonly string[]).includes(v) ? (v as T) : undefined

/**
 * Filters from the URL. Admins and Engineers get the board by default and the list when they ask for it or pick a
 * status (the System page links to ?status=new). Everyone else gets a plain list of their own issues.
 */
export function parseIssueFilters(sp: Params, canSeeAll: boolean): IssueFilters {
  const rawStatus = first(sp.status)
  const status: StatusFilter =
    rawStatus === 'open' || rawStatus === 'closed' || rawStatus === 'all' ? rawStatus : (oneOf(ISSUE_STATUSES, rawStatus) ?? 'open')
  const rawView = first(sp.view)
  const view: IssueView = !canSeeAll ? 'list' : rawView === 'list' || (rawView !== 'board' && rawStatus !== undefined) ? 'list' : 'board'
  const reporter = canSeeAll ? first(sp.reporter)?.trim().toLowerCase().slice(0, 200) || undefined : undefined
  return {
    view,
    status,
    type: oneOf(ISSUE_TYPES, first(sp.type)),
    area: oneOf(ISSUE_AREAS, first(sp.area)),
    reporter,
    q: first(sp.q)?.trim().slice(0, 100) ?? '',
  }
}

/** /issues with only the filters that differ from the defaults. */
export function issuesHref(f: Partial<IssueFilters>): string {
  const p = new URLSearchParams()
  if (f.view === 'list') p.set('view', 'list')
  if (f.status && f.status !== 'open') p.set('status', f.status)
  if (f.type) p.set('type', f.type)
  if (f.area) p.set('area', f.area)
  if (f.reporter) p.set('reporter', f.reporter)
  if (f.q) p.set('q', f.q)
  const s = p.toString()
  return s ? `/issues?${s}` : '/issues'
}

export function matchesStatus(status: IssueStatus, filter: StatusFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'closed') return CLOSED_STATUSES.includes(status)
  if (filter === 'open') return !CLOSED_STATUSES.includes(status)
  return status === filter
}

/** Type, area, reporter and search (an issue number such as SHD-12, or words in the title; "2026" matches both). Status is separate. */
export function filterIssues(rows: readonly IssueRow[], f: Pick<IssueFilters, 'type' | 'area' | 'reporter' | 'q'>): IssueRow[] {
  const n = f.q ? parseIssueKey(f.q) : null
  const words = f.q.toLowerCase()
  return rows.filter(
    (r) =>
      (!f.type || r.type === f.type) &&
      (!f.area || r.area === f.area) &&
      (!f.reporter || r.reporter_email.toLowerCase() === f.reporter) &&
      (!f.q || (n !== null && r.number === n) || r.title.toLowerCase().includes(words)),
  )
}

const PRIORITY_RANK = new Map<string | null, number>(ISSUE_PRIORITIES.map((p, i) => [p, i]))
const rank = (r: IssueRow) => PRIORITY_RANK.get(r.priority) ?? ISSUE_PRIORITIES.length

/** Board order: priority (P0 first, none last), then blockers, then newest. */
export function compareForBoard(a: IssueRow, b: IssueRow): number {
  return rank(a) - rank(b) || Number(b.severity === 'blocker') - Number(a.severity === 'blocker') || b.number - a.number
}

export const BOARD_STATUSES = ['new', 'triaged', 'in_progress', 'done'] as const
export type BoardStatus = (typeof BOARD_STATUSES)[number]
/** Done issues stay on the board this long after they were closed. */
export const DONE_WINDOW_DAYS = 14

/** The board's four columns. Won't do and Duplicate are not on the board (they are under the Closed filter). */
export function boardColumns(rows: readonly IssueRow[], now: Date): Record<BoardStatus, IssueRow[]> {
  const since = now.getTime() - DONE_WINDOW_DAYS * 86_400_000
  const out: Record<BoardStatus, IssueRow[]> = { new: [], triaged: [], in_progress: [], done: [] }
  for (const r of rows) {
    if (r.status === 'done') {
      const closed = r.closed_at ? Date.parse(r.closed_at) : NaN
      if (!Number.isNaN(closed) && closed >= since) out.done.push(r)
    } else if (r.status === 'new' || r.status === 'triaged' || r.status === 'in_progress') out[r.status].push(r)
  }
  for (const s of BOARD_STATUSES) out[s].sort(compareForBoard)
  return out
}

/** Everyone who raised one of these issues, for the reporter filter. */
export function reporterOptions(rows: readonly IssueRow[]): { email: string; name: string }[] {
  const seen = new Map<string, string>()
  for (const r of rows) if (!seen.has(r.reporter_email)) seen.set(r.reporter_email, r.reporter_name)
  return [...seen].map(([email, name]) => ({ email, name })).sort((a, b) => a.name.localeCompare(b.name))
}

const statusLabel = (s: string | null | undefined) => (s && s in ISSUE_STATUS_LABELS ? ISSUE_STATUS_LABELS[s as IssueStatus] : s || 'none')
const priorityLabel = (p: string | null | undefined) =>
  p && p in ISSUE_PRIORITY_LABELS ? ISSUE_PRIORITY_LABELS[p as keyof typeof ISSUE_PRIORITY_LABELS] : p

/**
 * What happened, after the person's name: "moved it from New to Done". A comment's text is shown separately.
 * nameOf turns an assignee's email into a name when it is known.
 */
export function activitySentence(e: ActivityEntry, nameOf: (email: string) => string = (x) => x): string {
  switch (e.kind) {
    case 'created':
      return 'raised it'
    case 'status':
      return `moved it from ${statusLabel(e.from)} to ${statusLabel(e.to)}`
    case 'priority':
      return e.to ? `set priority to ${priorityLabel(e.to)}` : 'cleared the priority'
    case 'assignee':
      return e.to ? `assigned it to ${nameOf(e.to)}` : 'removed the assignee'
    case 'duplicate':
      return e.to ? `marked it a duplicate of ${e.to}` : 'removed the duplicate link'
    case 'comment':
      return 'commented'
    default:
      return 'changed it'
  }
}
