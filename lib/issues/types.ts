// Shared contract for Shadow Issues: bugs, feature requests and questions about Shadow itself (specs/shadow-issues-v1.md).
// Table: public.shadow_issues (supabase/applied/2026-12-08-shadow-issues.sql), service role only.
// Not client tickets: those are public.conversations. Pure and client-safe (no I/O).
import { z } from 'zod'

export const ISSUE_TYPES = ['bug', 'feature', 'question'] as const
export type IssueType = (typeof ISSUE_TYPES)[number]

export const ISSUE_AREAS = ['web', 'teams', 'data', 'other'] as const
export type IssueArea = (typeof ISSUE_AREAS)[number]

export const ISSUE_SEVERITIES = ['blocker', 'major', 'minor'] as const
export type IssueSeverity = (typeof ISSUE_SEVERITIES)[number]

export const ISSUE_PRIORITIES = ['p0', 'p1', 'p2', 'p3'] as const
export type IssuePriority = (typeof ISSUE_PRIORITIES)[number]

export const ISSUE_STATUSES = ['new', 'triaged', 'in_progress', 'done', 'wont_do', 'duplicate'] as const
export type IssueStatus = (typeof ISSUE_STATUSES)[number]

/** Statuses that close an issue (closed_at is set). */
export const CLOSED_STATUSES: readonly IssueStatus[] = ['done', 'wont_do', 'duplicate']

export const ISSUE_SOURCES = ['web', 'teams'] as const
export type IssueSource = (typeof ISSUE_SOURCES)[number]

export const ISSUE_TYPE_LABELS: Record<IssueType, string> = { bug: 'Bug', feature: 'Idea', question: 'Question' }
export const ISSUE_AREA_LABELS: Record<IssueArea, string> = {
  web: 'Shadow site',
  teams: 'Shadow in Teams',
  data: 'Data (numbers, messages, files)',
  other: 'Other',
}
export const ISSUE_SEVERITY_LABELS: Record<IssueSeverity, string> = {
  blocker: 'Blocker (cannot work)',
  major: 'Major',
  minor: 'Minor',
}
export const ISSUE_PRIORITY_LABELS: Record<IssuePriority, string> = { p0: 'P0', p1: 'P1', p2: 'P2', p3: 'P3' }
export const ISSUE_STATUS_LABELS: Record<IssueStatus, string> = {
  new: 'New',
  triaged: 'Triaged',
  in_progress: 'In progress',
  done: 'Done',
  wont_do: "Won't do",
  duplicate: 'Duplicate',
}

// Limits. Title and description match the table's check constraints.
export const TITLE_MIN = 5
export const TITLE_MAX = 120
export const DESCRIPTION_MAX = 4000
export const COMMENT_MAX = 2000
/** Issues one person may raise per IST day (stops a stuck button or loop, not people). */
export const MAX_ISSUES_PER_DAY = 20
/** Activity entries kept on one issue; past this, nothing more is added (the row must not grow without bound). */
export const MAX_ACTIVITY = 300
/**
 * Reporters' comments stop this many entries earlier, so a reporter can never fill the history and block the
 * Engineer from closing the issue.
 */
export const REPORTER_ACTIVITY_MAX = MAX_ACTIVITY - 50
/** Postgres integer max (issue numbers and duplicate_of are `integer`). */
export const MAX_ISSUE_NUMBER = 2147483647

export const ISSUE_KEY_PREFIX = 'SHD'

/** "SHD-12" for issue number 12. */
export function issueKey(number: number): string {
  return `${ISSUE_KEY_PREFIX}-${number}`
}

/** Issue number from "SHD-12", "shd 12", "#12" or "12"; null when it is not one. */
export function parseIssueKey(text: string): number | null {
  const m = /^\s*(?:shd[\s-]?|#)?(\d{1,9})\s*$/i.exec(text)
  if (!m) return null
  const n = Number(m[1])
  return Number.isSafeInteger(n) && n > 0 && n <= MAX_ISSUE_NUMBER ? n : null
}

// Control characters except tab, line feed and carriage return; Postgres refuses NUL in text and jsonb.
const UNSAFE_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g
// A surrogate half with no partner: invalid UTF-16, refused when the row is sent as JSON.
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g

/** Removes characters the database would refuse (NUL and other control characters, broken surrogate pairs). */
export function stripUnsafeText(text: string): string {
  return text.replace(UNSAFE_CONTROL, '').replace(LONE_SURROGATE, '')
}

/** Length in characters as Postgres counts them (code points, so an emoji is 1, not 2). */
export function charLength(text: string): number {
  return Array.from(text).length
}

/** Captured by the system, never typed by the reporter. Every field optional and clipped (see sanitizeContext). */
export type IssueContext = {
  /** Same-site path the reporter was on, without query string, e.g. "/clients/abc". */
  page?: string
  userAgent?: string
  /** Deployed git commit (VERCEL_GIT_COMMIT_SHA), short. */
  appVersion?: string
  /** Teams: 'personal' or 'channel'. */
  teamsConversation?: string
}

export const ACTIVITY_KINDS = ['created', 'status', 'priority', 'assignee', 'duplicate', 'comment'] as const
export type ActivityKind = (typeof ACTIVITY_KINDS)[number]

/** One entry of shadow_issues.activity (append-only). */
export type ActivityEntry = {
  at: string
  /** Email of who did it. */
  by: string
  byName: string
  kind: ActivityKind
  from?: string | null
  to?: string | null
  /** Comment text (masked). */
  text?: string
}

export type ReporterRole = 'intern' | 'senior_accountant' | 'admin' | 'engineer'

/** One row of public.shadow_issues. */
export type IssueRow = {
  id: string
  number: number
  type: IssueType
  title: string
  description: string
  area: IssueArea
  severity: IssueSeverity | null
  priority: IssuePriority | null
  status: IssueStatus
  assignee_email: string | null
  duplicate_of: number | null
  reporter_email: string
  reporter_name: string
  reporter_role: ReporterRole
  source: IssueSource
  context: IssueContext
  activity: ActivityEntry[]
  created_at: string
  updated_at: string
  closed_at: string | null
}

/** Insert shape (number, id and the engineer fields come from the table defaults). */
export type NewIssueRow = Pick<
  IssueRow,
  | 'type'
  | 'title'
  | 'description'
  | 'area'
  | 'severity'
  | 'reporter_email'
  | 'reporter_name'
  | 'reporter_role'
  | 'source'
  | 'context'
  | 'activity'
  | 'created_at'
  | 'updated_at'
>

/** What an update writes: the changed engineer fields plus the new activity list and updated_at. */
export type IssueRowPatch = Partial<Pick<IssueRow, 'status' | 'priority' | 'assignee_email' | 'duplicate_of' | 'closed_at'>> & {
  activity: ActivityEntry[]
  updated_at: string
}

// ---------------------------------------------------------------- input from forms and the Teams bot

/** Cleaned of characters the database refuses, trimmed, at most `max` characters (zod v4 counts code points). */
const safeText = (max: number) => z.string().transform(stripUnsafeText).pipe(z.string().trim().max(max))

/** What a reporter sends. Reporter identity, source and context never come from here. */
export const newIssueInputSchema = z
  .object({
    type: z.enum(ISSUE_TYPES),
    // The minimum is counted in characters, as the table's check constraint counts them.
    title: safeText(TITLE_MAX).refine((s) => charLength(s) >= TITLE_MIN, `Give the issue a title of at least ${TITLE_MIN} characters.`),
    description: safeText(DESCRIPTION_MAX)
      .nullish()
      .transform((v) => v ?? ''),
    area: z.enum(ISSUE_AREAS).default('web'),
    severity: z.enum(ISSUE_SEVERITIES).nullish(),
  })
  .transform((v) => ({ ...v, severity: v.type === 'bug' ? (v.severity ?? null) : null }))
export type NewIssueInput = z.input<typeof newIssueInputSchema>
export type NewIssue = z.output<typeof newIssueInputSchema>

/** What the engineer may change. Omitted fields stay as they are; null clears priority, assignee or duplicate_of. */
export const issuePatchInputSchema = z.strictObject({
  status: z.enum(ISSUE_STATUSES).optional(),
  priority: z.enum(ISSUE_PRIORITIES).nullable().optional(),
  assigneeEmail: z.string().trim().toLowerCase().pipe(z.email()).nullable().optional(),
  duplicateOf: z.number().int().positive().max(MAX_ISSUE_NUMBER).nullable().optional(),
})
export type IssuePatchInput = z.input<typeof issuePatchInputSchema>
export type IssuePatch = z.output<typeof issuePatchInputSchema>

export const commentInputSchema = safeText(COMMENT_MAX).pipe(z.string().min(1, 'Write a comment first.'))
