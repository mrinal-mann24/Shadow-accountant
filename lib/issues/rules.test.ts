import { describe, expect, it } from 'vitest'
import { ZodError } from 'zod'
import { ForbiddenError, ViewAsReadOnlyError } from '@/lib/auth/roles'
import type { AppUser } from '@/lib/auth/types'
import { HIDDEN } from '@/lib/ai/redact'
import {
  assertUnderDailyLimit,
  canCommentOn,
  canEditIssues,
  canRaiseIssue,
  canSeeAllIssues,
  canSeeIssue,
  isClosed,
  IssueRuleError,
  issueScope,
  istDayStart,
  planComment,
  planIssueUpdate,
  planNewIssue,
  sanitizeContext,
} from './rules'
import {
  issueKey,
  MAX_ACTIVITY,
  MAX_ISSUES_PER_DAY,
  parseIssueKey,
  REPORTER_ACTIVITY_MAX,
  TITLE_MAX,
  type ActivityEntry,
  type IssueRow,
} from './types'

const NOW = new Date('2026-12-08T10:00:00.000Z')

const user = (role: AppUser['role'], email: string, over: Partial<AppUser> = {}): AppUser => ({
  id: `u-${email}`,
  email,
  name: email.split('@')[0],
  role,
  vaId: role === 'senior_accountant' ? 'va-1' : null,
  ...over,
})

const INTERN = user('intern', 'intern@example.com')
const SENIOR = user('senior_accountant', 'senior@example.com')
const ADMIN = user('admin', 'admin@example.com')
const ENGINEER = user('engineer', 'engineer@example.com')
// What applyViewAs makes of an engineer viewing as an accountant.
const VIEWING_AS = user('senior_accountant', 'engineer@example.com', { viewingAs: { vaId: 'va-1', name: 'Senior' } })

const issue = (over: Partial<IssueRow> = {}): IssueRow => ({
  id: 'i-1',
  number: 7,
  type: 'bug',
  title: 'Tickets page is blank',
  description: '',
  area: 'web',
  severity: 'major',
  priority: null,
  status: 'new',
  assignee_email: null,
  duplicate_of: null,
  reporter_email: 'intern@example.com',
  reporter_name: 'intern',
  reporter_role: 'intern',
  source: 'web',
  context: {},
  activity: [{ at: '2026-12-08T09:00:00.000Z', by: 'intern@example.com', byName: 'intern', kind: 'created' }],
  created_at: '2026-12-08T09:00:00.000Z',
  updated_at: '2026-12-08T09:00:00.000Z',
  closed_at: null,
  ...over,
})

describe('issue keys', () => {
  it('formats and parses SHD numbers', () => {
    expect(issueKey(12)).toBe('SHD-12')
    expect(parseIssueKey('SHD-12')).toBe(12)
    expect(parseIssueKey('shd 12')).toBe(12)
    expect(parseIssueKey('#12')).toBe(12)
    expect(parseIssueKey(' 12 ')).toBe(12)
    expect(parseIssueKey('SHD-0')).toBeNull()
    expect(parseIssueKey('ABC-12')).toBeNull()
    expect(parseIssueKey('12 and 13')).toBeNull()
  })
})

describe('access by role', () => {
  const mine = { reporter_email: 'Intern@Example.com ' }
  const someoneElse = { reporter_email: 'other@example.com' }

  it('lets every role raise, but not while viewing as', () => {
    for (const u of [INTERN, SENIOR, ADMIN, ENGINEER]) expect(canRaiseIssue(u)).toBe(true)
    expect(canRaiseIssue(VIEWING_AS)).toBe(false)
  })

  it('shows all issues to Admins and Engineers only', () => {
    expect(canSeeAllIssues(ADMIN)).toBe(true)
    expect(canSeeAllIssues(ENGINEER)).toBe(true)
    expect(canSeeAllIssues(INTERN)).toBe(false)
    expect(canSeeAllIssues(SENIOR)).toBe(false)
    expect(canSeeAllIssues(VIEWING_AS)).toBe(false)
    expect(issueScope(ADMIN)).toEqual({ kind: 'all' })
    expect(issueScope(user('senior_accountant', ' Senior@Example.com'))).toEqual({ kind: 'reporter', email: 'senior@example.com' })
  })

  it('shows interns and Senior Accountants only their own issues (email match ignores case and spaces)', () => {
    expect(canSeeIssue(INTERN, mine)).toBe(true)
    expect(canSeeIssue(INTERN, someoneElse)).toBe(false)
    expect(canSeeIssue(SENIOR, mine)).toBe(false)
    expect(canSeeIssue(ADMIN, someoneElse)).toBe(true)
    expect(canSeeIssue(VIEWING_AS, someoneElse)).toBe(false)
  })

  it('lets only the Engineer edit, never while viewing as', () => {
    expect(canEditIssues(ENGINEER)).toBe(true)
    for (const u of [INTERN, SENIOR, ADMIN, VIEWING_AS]) expect(canEditIssues(u)).toBe(false)
  })

  it('lets the Engineer comment anywhere and others only on their own issues', () => {
    expect(canCommentOn(ENGINEER, someoneElse)).toBe(true)
    expect(canCommentOn(INTERN, mine)).toBe(true)
    expect(canCommentOn(INTERN, someoneElse)).toBe(false)
    expect(canCommentOn(ADMIN, someoneElse)).toBe(false)
    expect(canCommentOn(ADMIN, { reporter_email: 'admin@example.com' })).toBe(true)
    expect(canCommentOn(VIEWING_AS, { reporter_email: 'engineer@example.com' })).toBe(false)
  })
})

describe('sanitizeContext', () => {
  it('keeps a same-site path without its query, and clipped known fields', () => {
    expect(
      sanitizeContext({ page: '/clients/abc?q=secret#x', userAgent: ' Mozilla ', appVersion: 'ABCDEF1234567890', teamsConversation: 'personal', extra: 'no' }),
    ).toEqual({ page: '/clients/abc', userAgent: 'Mozilla', appVersion: 'abcdef123456', teamsConversation: 'personal' })
  })

  it('drops off-site pages, bad versions, unknown conversation types and non-objects', () => {
    expect(sanitizeContext({ page: 'https://evil.example/x' })).toEqual({})
    expect(sanitizeContext({ page: '//evil.example' })).toEqual({})
    expect(sanitizeContext({ page: '/\\evil' })).toEqual({})
    expect(sanitizeContext({ appVersion: 'main; drop' })).toEqual({})
    expect(sanitizeContext({ teamsConversation: 'email' })).toEqual({})
    expect(sanitizeContext('page=/x')).toEqual({})
    expect(sanitizeContext(null)).toEqual({})
    expect(sanitizeContext({ page: '/' + 'a'.repeat(500) }).page).toHaveLength(300)
  })
})

describe('istDayStart', () => {
  it('is midnight IST of the IST day', () => {
    expect(istDayStart(new Date('2026-12-08T10:00:00.000Z'))).toBe('2026-12-07T18:30:00.000Z')
    // 20:00 UTC is 01:30 IST the next day.
    expect(istDayStart(new Date('2026-12-08T20:00:00.000Z'))).toBe('2026-12-08T18:30:00.000Z')
  })
})

describe('planNewIssue', () => {
  it('takes the reporter from the session, never from the input', () => {
    const row = planNewIssue(
      INTERN,
      { type: 'bug', title: '  Tickets page is blank ', description: 'Opened tickets', severity: 'blocker', reporter_email: 'boss@example.com' },
      { source: 'web', context: { page: '/tickets' }, now: NOW },
    )
    expect(row).toEqual({
      type: 'bug',
      title: 'Tickets page is blank',
      description: 'Opened tickets',
      area: 'web',
      severity: 'blocker',
      reporter_email: 'intern@example.com',
      reporter_name: 'intern',
      reporter_role: 'intern',
      source: 'web',
      context: { page: '/tickets' },
      activity: [{ at: NOW.toISOString(), by: 'intern@example.com', byName: 'intern', kind: 'created' }],
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    })
  })

  it('drops severity on ideas and questions, and keeps the area given', () => {
    const row = planNewIssue(SENIOR, { type: 'feature', title: 'Filter by bucket', severity: 'blocker', area: 'teams' }, { source: 'teams', now: NOW })
    expect(row.severity).toBeNull()
    expect(row.area).toBe('teams')
    expect(row.source).toBe('teams')
    expect(row.reporter_role).toBe('senior_accountant')
    expect(row.context).toEqual({})
  })

  it('masks credentials in title and description, then clips to the column limits', () => {
    const row = planNewIssue(
      ADMIN,
      { type: 'bug', title: 'GST login fails password Alpha@2026', description: 'Login id: rahul123 password: Pass@1x' },
      { source: 'web', now: NOW },
    )
    expect(row.title).toBe(`GST login fails password ${HIDDEN}`)
    expect(row.description).toBe(`Login id: ${HIDDEN} password: ${HIDDEN}`)
    const long = planNewIssue(ADMIN, { type: 'question', title: `otp ${'1'.repeat(TITLE_MAX - 4)}` }, { source: 'web', now: NOW })
    expect(long.title.length).toBeLessThanOrEqual(TITLE_MAX)
  })

  it('refuses invalid input and viewing as', () => {
    expect(() => planNewIssue(INTERN, { type: 'bug', title: 'abc' }, { source: 'web', now: NOW })).toThrow(ZodError)
    expect(() => planNewIssue(INTERN, { type: 'task', title: 'A valid title' }, { source: 'web', now: NOW })).toThrow(ZodError)
    expect(() => planNewIssue(INTERN, { type: 'bug', title: 'x'.repeat(TITLE_MAX + 1) }, { source: 'web', now: NOW })).toThrow(ZodError)
    expect(() => planNewIssue(VIEWING_AS, { type: 'bug', title: 'A valid title' }, { source: 'web', now: NOW })).toThrow(ViewAsReadOnlyError)
  })
})

describe('planIssueUpdate', () => {
  it('refuses everyone but the Engineer, and the Engineer while viewing as', () => {
    for (const u of [INTERN, SENIOR, ADMIN]) expect(() => planIssueUpdate(u, issue(), { status: 'triaged' }, NOW)).toThrow(ForbiddenError)
    expect(() => planIssueUpdate(VIEWING_AS, issue(), { status: 'triaged' }, NOW)).toThrow(ViewAsReadOnlyError)
  })

  it('records each change in the activity and moves updated_at', () => {
    const p = planIssueUpdate(ENGINEER, issue(), { status: 'in_progress', priority: 'p1', assigneeEmail: ' Engineer@Example.com ' }, NOW)
    expect(p).toMatchObject({ status: 'in_progress', priority: 'p1', assignee_email: 'engineer@example.com', updated_at: NOW.toISOString() })
    expect(p).not.toHaveProperty('closed_at')
    expect(p!.activity.slice(1)).toEqual([
      { at: NOW.toISOString(), by: 'engineer@example.com', byName: 'engineer', kind: 'status', from: 'new', to: 'in_progress' },
      { at: NOW.toISOString(), by: 'engineer@example.com', byName: 'engineer', kind: 'priority', from: null, to: 'p1' },
      { at: NOW.toISOString(), by: 'engineer@example.com', byName: 'engineer', kind: 'assignee', from: null, to: 'engineer@example.com' },
    ])
  })

  it('returns null when nothing changes', () => {
    const i = issue({ status: 'triaged', priority: 'p2', assignee_email: 'engineer@example.com' })
    expect(planIssueUpdate(ENGINEER, i, {}, NOW)).toBeNull()
    expect(planIssueUpdate(ENGINEER, i, { status: 'triaged', priority: 'p2', assigneeEmail: 'ENGINEER@example.com' }, NOW)).toBeNull()
    expect(planIssueUpdate(ENGINEER, issue(), { assigneeEmail: null, priority: null }, NOW)).toBeNull()
  })

  it('sets closed_at on closing and clears it on reopening', () => {
    expect(planIssueUpdate(ENGINEER, issue(), { status: 'done' }, NOW)).toMatchObject({ status: 'done', closed_at: NOW.toISOString() })
    const closed = issue({ status: 'done', closed_at: '2026-12-01T00:00:00.000Z' })
    expect(planIssueUpdate(ENGINEER, closed, { status: 'triaged' }, NOW)).toMatchObject({ status: 'triaged', closed_at: null })
    // Closed to another closed status keeps the first close time.
    expect(planIssueUpdate(ENGINEER, closed, { status: 'wont_do' }, NOW)).not.toHaveProperty('closed_at')
  })

  it('needs a different issue for Duplicate, and clears the link when it leaves Duplicate', () => {
    expect(() => planIssueUpdate(ENGINEER, issue(), { status: 'duplicate' }, NOW)).toThrow(IssueRuleError)
    expect(() => planIssueUpdate(ENGINEER, issue(), { status: 'duplicate', duplicateOf: 7 }, NOW)).toThrow(IssueRuleError)
    expect(() => planIssueUpdate(ENGINEER, issue(), { duplicateOf: 3 }, NOW)).toThrow(IssueRuleError)

    const dup = planIssueUpdate(ENGINEER, issue(), { status: 'duplicate', duplicateOf: 3 }, NOW)
    expect(dup).toMatchObject({ status: 'duplicate', duplicate_of: 3, closed_at: NOW.toISOString() })
    expect(dup!.activity.at(-1)).toMatchObject({ kind: 'duplicate', from: null, to: 'SHD-3' })

    const reopened = planIssueUpdate(ENGINEER, issue({ status: 'duplicate', duplicate_of: 3, closed_at: NOW.toISOString() }), { status: 'new' }, NOW)
    expect(reopened).toMatchObject({ status: 'new', duplicate_of: null, closed_at: null })
  })

  it('refuses unknown fields and bad values', () => {
    expect(() => planIssueUpdate(ENGINEER, issue(), { title: 'Renamed' }, NOW)).toThrow(ZodError)
    expect(() => planIssueUpdate(ENGINEER, issue(), { status: 'closed' }, NOW)).toThrow(ZodError)
    expect(() => planIssueUpdate(ENGINEER, issue(), { assigneeEmail: 'not an email' }, NOW)).toThrow(ZodError)
  })

  it('refuses to grow the history past the limit', () => {
    const full = Array.from({ length: MAX_ACTIVITY }, (_, i): ActivityEntry => ({ at: NOW.toISOString(), by: 'x@example.com', byName: 'x', kind: 'comment', text: String(i) }))
    expect(() => planIssueUpdate(ENGINEER, issue({ activity: full }), { status: 'done' }, NOW)).toThrow(IssueRuleError)
  })
})

describe('planComment', () => {
  it('adds a masked comment for the reporter and the Engineer', () => {
    const c = planComment(INTERN, issue(), '  It happens with password Alpha@2026 too ', NOW)
    expect(c.updated_at).toBe(NOW.toISOString())
    expect(c.activity.at(-1)).toEqual({
      at: NOW.toISOString(),
      by: 'intern@example.com',
      byName: 'intern',
      kind: 'comment',
      text: `It happens with password ${HIDDEN} too`,
    })
    expect(planComment(ENGINEER, issue(), 'Fixed in the next deploy', NOW).activity).toHaveLength(2)
  })

  it('refuses others, viewing as, and empty or too long comments', () => {
    expect(() => planComment(SENIOR, issue(), 'Me too', NOW)).toThrow(ForbiddenError)
    expect(() => planComment(ADMIN, issue(), 'Me too', NOW)).toThrow(ForbiddenError)
    expect(() => planComment(VIEWING_AS, issue({ reporter_email: 'engineer@example.com' }), 'Note', NOW)).toThrow(ViewAsReadOnlyError)
    expect(() => planComment(INTERN, issue(), '   ', NOW)).toThrow(ZodError)
    expect(() => planComment(INTERN, issue(), 'x'.repeat(2001), NOW)).toThrow(ZodError)
    expect(() => planComment(INTERN, issue(), 42, NOW)).toThrow(ZodError)
  })
})

// ---------------------------------------------------------------- review follow-ups (8 Dec 2026)

const history = (n: number): ActivityEntry[] =>
  Array.from({ length: n }, (_, i) => ({ at: NOW.toISOString(), by: 'intern@example.com', byName: 'intern', kind: 'comment', text: String(i) }))

describe('text the database would refuse', () => {
  it('counts the title minimum in characters, as the table does', () => {
    expect(() => planNewIssue(INTERN, { type: 'bug', title: '😀😀a' }, { source: 'web', now: NOW })).toThrow(ZodError)
    expect(planNewIssue(INTERN, { type: 'bug', title: '😀😀abc' }, { source: 'web', now: NOW }).title).toBe('😀😀abc')
  })

  it('removes NUL, other control characters and broken surrogates, keeping line breaks', () => {
    const row = planNewIssue(
      INTERN,
      { type: 'bug', title: 'Blank\u0000 page\ud800', description: 'Step 1\nStep 2\u0007' },
      { source: 'web', now: NOW },
    )
    expect(row.title).toBe('Blank page')
    expect(row.description).toBe('Step 1\nStep 2')
    // Five NULs pass a length check but are nothing once cleaned.
    expect(() => planNewIssue(INTERN, { type: 'bug', title: '\u0000'.repeat(5) }, { source: 'web', now: NOW })).toThrow(ZodError)
    expect(() => planComment(INTERN, issue(), '\u0000\u0001', NOW)).toThrow(ZodError)
  })

  it('never splits an emoji when masking makes the text longer than the limit', () => {
    // Exactly 120 characters (zod counts characters, like Postgres). Masking turns "Ab@1" into "[hidden]", so the
    // text grows past the limit and is clipped inside the emoji run.
    const title = `password Ab@1 ${'😀'.repeat(TITLE_MAX - 14)}`
    expect(Array.from(title)).toHaveLength(TITLE_MAX)
    const row = planNewIssue(INTERN, { type: 'question', title }, { source: 'web', now: NOW })
    expect(row.title.startsWith(`password ${HIDDEN}`)).toBe(true)
    expect(Array.from(row.title)).toHaveLength(TITLE_MAX)
    expect(row.title).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/)
  })

  it('refuses a duplicate number past the integer range', () => {
    expect(() => planIssueUpdate(ENGINEER, issue(), { status: 'duplicate', duplicateOf: 3_000_000_000 }, NOW)).toThrow(ZodError)
    expect(parseIssueKey('3000000000')).toBeNull()
    expect(parseIssueKey('007')).toBe(7)
    expect(parseIssueKey('#')).toBeNull()
  })
})

describe('sanitizeContext against tricky pages', () => {
  it('drops pages a browser would turn into another site, and cleans the user agent', () => {
    expect(sanitizeContext({ page: '/\t/evil.example' })).toEqual({})
    expect(sanitizeContext({ page: '/\n/evil.example' })).toEqual({})
    expect(sanitizeContext({ userAgent: 'Mozilla\n\u0000 5.0' })).toEqual({ userAgent: 'Mozilla 5.0' })
    expect(sanitizeContext({ userAgent: '  \u0000 ' })).toEqual({})
  })
})

describe('history limits', () => {
  it('stops reporters early so the Engineer can always close the issue', () => {
    expect(planComment(INTERN, issue({ activity: history(REPORTER_ACTIVITY_MAX - 1) }), 'One more', NOW).activity).toHaveLength(REPORTER_ACTIVITY_MAX)
    expect(() => planComment(INTERN, issue({ activity: history(REPORTER_ACTIVITY_MAX) }), 'One more', NOW)).toThrow(IssueRuleError)
    const full = issue({ activity: history(REPORTER_ACTIVITY_MAX) })
    expect(planIssueUpdate(ENGINEER, full, { status: 'done' }, NOW)).toMatchObject({ status: 'done' })
    expect(planComment(ENGINEER, full, 'Closing this', NOW).activity).toHaveLength(REPORTER_ACTIVITY_MAX + 1)
  })

  it('does not change the issue it was given', () => {
    const i = issue()
    const before = JSON.stringify(i)
    planIssueUpdate(ENGINEER, i, { status: 'done', priority: 'p1' }, NOW)
    planComment(INTERN, i, 'Thanks', NOW)
    expect(JSON.stringify(i)).toBe(before)
  })
})

describe('assertUnderDailyLimit', () => {
  it('allows up to the daily limit and refuses after', () => {
    expect(() => assertUnderDailyLimit(MAX_ISSUES_PER_DAY - 1)).not.toThrow()
    expect(() => assertUnderDailyLimit(MAX_ISSUES_PER_DAY)).toThrow(IssueRuleError)
  })
})

describe('planIssueUpdate transitions', () => {
  it('clears priority and assignee with null, recording to: null', () => {
    const p = planIssueUpdate(ENGINEER, issue({ priority: 'p1', assignee_email: 'engineer@example.com' }), { priority: null, assigneeEmail: null }, NOW)
    expect(p).toMatchObject({ priority: null, assignee_email: null })
    expect(p!.activity.slice(1).map((e) => [e.kind, e.from, e.to])).toEqual([
      ['priority', 'p1', null],
      ['assignee', 'engineer@example.com', null],
    ])
  })

  it('moves a closed issue to Duplicate keeping its close time, and retargets a duplicate without a status entry', () => {
    const closed = issue({ status: 'done', closed_at: '2026-12-01T00:00:00.000Z' })
    const dup = planIssueUpdate(ENGINEER, closed, { status: 'duplicate', duplicateOf: 3 }, NOW)
    expect(dup).toMatchObject({ status: 'duplicate', duplicate_of: 3 })
    expect(dup).not.toHaveProperty('closed_at')

    const retarget = planIssueUpdate(ENGINEER, issue({ status: 'duplicate', duplicate_of: 3, closed_at: NOW.toISOString() }), { duplicateOf: 5 }, NOW)
    expect(retarget).toEqual({ duplicate_of: 5, activity: expect.any(Array), updated_at: NOW.toISOString() })
    expect(retarget!.activity.slice(1).map((e) => [e.kind, e.from, e.to])).toEqual([['duplicate', 'SHD-3', 'SHD-5']])
  })

  it('refuses a duplicate link without Duplicate, and Duplicate without a link', () => {
    expect(() => planIssueUpdate(ENGINEER, issue(), { status: 'duplicate', duplicateOf: null }, NOW)).toThrow(IssueRuleError)
    expect(() => planIssueUpdate(ENGINEER, issue(), { status: 'new', duplicateOf: 3 }, NOW)).toThrow(IssueRuleError)
    expect(() => planIssueUpdate(ENGINEER, issue(), { status: 'done', duplicateOf: 3 }, NOW)).toThrow(IssueRuleError)
  })

  it('always leaves a row the table accepts (duplicate needs a link; severity only on bugs)', () => {
    const statuses = ['new', 'triaged', 'in_progress', 'done', 'wont_do', 'duplicate'] as const
    for (const from of statuses) {
      for (const to of statuses) {
        for (const duplicateOf of [undefined, null, 3]) {
          const start = issue({
            status: from,
            duplicate_of: from === 'duplicate' ? 4 : null,
            closed_at: isClosed(from) ? '2026-12-01T00:00:00.000Z' : null,
          })
          let p: ReturnType<typeof planIssueUpdate>
          try {
            p = planIssueUpdate(ENGINEER, start, { status: to, ...(duplicateOf === undefined ? {} : { duplicateOf }) }, NOW)
          } catch (e) {
            expect(e).toBeInstanceOf(IssueRuleError)
            continue
          }
          const after = { ...start, ...(p ?? {}) }
          expect(after.status !== 'duplicate' || after.duplicate_of !== null).toBe(true)
          expect(after.status === 'duplicate' || after.duplicate_of === null).toBe(true)
          expect(after.closed_at !== null).toBe(isClosed(after.status))
        }
      }
    }
  })
})

describe('planNewIssue ignores system fields in the input', () => {
  it('takes no status, priority, source, role or context from the input, and gives a bug with no severity null', () => {
    const row = planNewIssue(
      INTERN,
      { type: 'bug', title: 'A valid title', description: null, status: 'done', priority: 'p0', source: 'teams', reporter_role: 'engineer', context: { page: '/x' } },
      { source: 'web', now: NOW },
    )
    expect(row).not.toHaveProperty('status')
    expect(row).not.toHaveProperty('priority')
    expect(row).toMatchObject({ source: 'web', reporter_role: 'intern', context: {}, severity: null })
  })
})

describe('isClosed', () => {
  it('treats done, wont_do and duplicate as closed', () => {
    expect(['new', 'triaged', 'in_progress', 'done', 'wont_do', 'duplicate'].map((s) => isClosed(s as IssueRow['status']))).toEqual([
      false,
      false,
      false,
      true,
      true,
      true,
    ])
  })
})
