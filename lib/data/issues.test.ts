// Fixtures are made up (no real people). The fake database stands in for public.shadow_issues and the auth user list.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ZodError } from 'zod'
import type { AppUser } from '@/lib/auth/types'
import { ForbiddenError, ViewAsReadOnlyError } from '@/lib/auth/roles'
import { IssueRuleError } from '@/lib/issues/rules'
import { MAX_ISSUES_PER_DAY } from '@/lib/issues/types'
import { createFakeSupabase, type FakeCall, type FakeTables } from './testing/fake-supabase'

type R = Record<string, unknown>
const state = vi.hoisted(() => ({
  db: null as unknown,
  users: [] as R[],
  usersError: null as null | { message: string },
}))
vi.mock('@/lib/supabase/admin', () => ({ createAdminSupabase: () => state.db }))

import {
  commentOnIssue,
  createIssue,
  getIssue,
  IssueConflictError,
  IssueNotFoundError,
  issueEngineerNames,
  listIssueAssignees,
  listIssues,
  updateIssue,
} from './issues'

const NOW = new Date('2026-12-08T10:00:00.000Z') // 15:30 IST
const EARLIER = '2026-12-08T09:00:00.000Z'

const intern: AppUser = { id: 'u1', email: 'intern@example.com', name: 'Ira', role: 'intern', vaId: null, clientIds: [] }
const senior: AppUser = { id: 'u2', email: 'senior@example.com', name: 'Sam', role: 'senior_accountant', vaId: 'va1' }
const admin: AppUser = { id: 'u3', email: 'admin@example.com', name: 'Ada', role: 'admin', vaId: null }
const engineer: AppUser = { id: 'u4', email: 'eng@example.com', name: 'Eng', role: 'engineer', vaId: null }
const viewing: AppUser = { ...engineer, role: 'senior_accountant', vaId: 'va1', viewingAs: { vaId: 'va1', name: 'Sam' } }

function row(number: number, over: R = {}): R {
  return {
    id: `id-${number}`,
    number,
    type: 'bug',
    title: `Issue number ${number}`,
    description: '',
    area: 'web',
    severity: 'minor',
    priority: null,
    status: 'new',
    assignee_email: null,
    duplicate_of: null,
    reporter_email: 'intern@example.com',
    reporter_name: 'Ira',
    reporter_role: 'intern',
    source: 'web',
    context: {},
    activity: [{ at: EARLIER, by: 'intern@example.com', byName: 'Ira', kind: 'created' }],
    created_at: EARLIER,
    updated_at: EARLIER,
    closed_at: null,
    ...over,
  }
}

let tables: FakeTables
let calls: FakeCall[]
/** Runs before an update is sent (to simulate someone else writing first). */
let beforeUpdate: (() => void) | null

beforeEach(() => {
  tables = {
    shadow_issues: [
      row(1),
      row(2, { reporter_email: 'senior@example.com', reporter_name: 'Sam', reporter_role: 'senior_accountant' }),
      row(3, { reporter_email: 'eng@example.com', reporter_name: 'Eng', reporter_role: 'engineer' }),
      row(4, { status: 'duplicate', duplicate_of: 1, closed_at: EARLIER }),
    ],
  }
  state.users = [
    { email: 'Eng@Example.com', email_confirmed_at: EARLIER, app_metadata: { role: 'engineer', provider: 'azure' }, user_metadata: { full_name: 'Eng One' } },
    { email: 'admin@example.com', email_confirmed_at: EARLIER, app_metadata: { role: 'admin', provider: 'azure' }, user_metadata: {} },
  ]
  state.usersError = null
  beforeUpdate = null
  const fake = createFakeSupabase(tables, {
    defaults: {
      shadow_issues: (_r, existing) => ({
        id: `id-new-${existing.length + 1}`,
        number: Math.max(0, ...existing.map((e) => Number(e.number))) + 1,
        status: 'new',
        priority: null,
        assignee_email: null,
        duplicate_of: null,
        closed_at: null,
      }),
    },
  })
  calls = fake.calls
  state.db = {
    from: (table: string) => {
      const q = fake.client.from(table)
      const update = q.update.bind(q)
      q.update = (patch: R) => {
        beforeUpdate?.()
        return update(patch)
      }
      return q
    },
    auth: {
      admin: {
        listUsers: async () => (state.usersError ? { data: null, error: state.usersError } : { data: { users: state.users }, error: null }),
      },
    },
  }
})

const numbers = (rows: { number: number }[]) => rows.map((r) => r.number)
const updates = () => calls.filter((c) => c.op === 'update')

describe('listIssues and getIssue: who sees what', () => {
  it('gives Admins and Engineers every issue, newest first', async () => {
    expect(numbers(await listIssues(admin))).toEqual([4, 3, 2, 1])
    expect(numbers(await listIssues(engineer))).toEqual([4, 3, 2, 1])
  })

  it('gives interns and Senior Accountants only the issues they raised', async () => {
    expect(numbers(await listIssues(intern))).toEqual([4, 1])
    expect(numbers(await listIssues(senior))).toEqual([2])
    expect(numbers(await listIssues({ ...senior, email: ' Senior@Example.com ' }))).toEqual([2])
  })

  it('gives an Engineer viewing as someone only the issues they raised themselves', async () => {
    expect(numbers(await listIssues(viewing))).toEqual([3])
  })

  it('returns null for an issue the user may not see, as for one that does not exist', async () => {
    expect(await getIssue(intern, 2)).toBeNull()
    expect(await getIssue(intern, 99)).toBeNull()
    expect(await getIssue(intern, 0)).toBeNull()
    expect(await getIssue(intern, 1.5)).toBeNull()
    expect((await getIssue(intern, 1))?.title).toBe('Issue number 1')
    expect((await getIssue(admin, 2))?.reporter_email).toBe('senior@example.com')
  })

  it('returns null to an Engineer viewing as for an issue someone else raised', async () => {
    expect(await getIssue(viewing, 1)).toBeNull()
    expect((await getIssue(viewing, 3))?.number).toBe(3)
  })

  it('reads context and activity defensively', async () => {
    tables.shadow_issues.push(row(5, { context: null, activity: 'bad' }))
    const i = await getIssue(admin, 5)
    expect(i?.context).toEqual({})
    expect(i?.activity).toEqual([])
  })
})

describe('createIssue', () => {
  it('saves the issue with the reporter from the session and returns it with its number', async () => {
    const i = await createIssue(intern, { type: 'bug', title: 'Tickets page is blank', reporter_email: 'x@example.com' }, { source: 'web', context: { page: '/tickets' }, now: NOW })
    expect(i).toMatchObject({ number: 5, status: 'new', reporter_email: 'intern@example.com', reporter_role: 'intern', context: { page: '/tickets' } })
    expect(tables.shadow_issues).toHaveLength(5)
  })

  it('refuses while viewing as and for invalid input, writing nothing', async () => {
    await expect(createIssue(viewing, { type: 'bug', title: 'A valid title' }, { source: 'web', now: NOW })).rejects.toThrow(ViewAsReadOnlyError)
    await expect(createIssue(intern, { type: 'bug', title: 'ab' }, { source: 'web', now: NOW })).rejects.toThrow(ZodError)
    expect(calls).toHaveLength(0)
  })

  it('stores the reporter email lower-case', async () => {
    const i = await createIssue({ ...intern, email: ' Intern@Example.COM ' }, { type: 'bug', title: 'Mixed case login' }, { source: 'web', now: NOW })
    expect(i.reporter_email).toBe('intern@example.com')
  })

  it('surfaces count and insert errors with their prefixes', async () => {
    const realFrom = (state.db as { from: (t: string) => unknown }).from
    const failing = (op: 'select' | 'insert') => (table: string) => {
      const q = realFrom(table) as Record<string, unknown> & PromiseLike<unknown>
      const fail = { data: null, error: { message: 'db down' }, count: null }
      if (op === 'select') q.select = () => ({ eq: () => ({ gte: async () => fail }) })
      else q.insert = () => ({ select: async () => fail })
      return q
    }
    ;(state.db as { from: unknown }).from = failing('select')
    await expect(createIssue(intern, { type: 'bug', title: 'Count fails' }, { source: 'web', now: NOW })).rejects.toThrow('issue count: db down')
    ;(state.db as { from: unknown }).from = failing('insert')
    await expect(createIssue(intern, { type: 'bug', title: 'Insert fails' }, { source: 'web', now: NOW })).rejects.toThrow('issue insert: db down')
  })

  it('allows MAX_ISSUES_PER_DAY per person per IST day', async () => {
    // SHD-2 (raised at 14:30 IST today) is one; these make it MAX - 1, so one more is allowed.
    const today = Array.from({ length: MAX_ISSUES_PER_DAY - 2 }, (_, i) => row(100 + i, { reporter_email: 'senior@example.com', created_at: '2026-12-08T04:00:00.000Z' }))
    // 18:00 UTC on 7 Dec is 23:30 IST on 7 Dec: yesterday, so it does not count.
    tables.shadow_issues.push(...today, row(200, { reporter_email: 'senior@example.com', created_at: '2026-12-07T18:00:00.000Z' }))
    await expect(createIssue(senior, { type: 'feature', title: 'Filter by bucket' }, { source: 'web', now: NOW })).resolves.toMatchObject({ reporter_email: 'senior@example.com' })
    await expect(createIssue(senior, { type: 'feature', title: 'One more idea' }, { source: 'web', now: NOW })).rejects.toThrow(IssueRuleError)
    // Someone else is not affected.
    await expect(createIssue(intern, { type: 'question', title: 'How do I filter?' }, { source: 'teams', now: NOW })).resolves.toMatchObject({ source: 'teams' })
  })
})

describe('updateIssue', () => {
  it('refuses everyone but the Engineer before reading anything', async () => {
    for (const u of [intern, senior, admin]) await expect(updateIssue(u, 1, { status: 'done' }, NOW)).rejects.toThrow(ForbiddenError)
    await expect(updateIssue(viewing, 1, { status: 'done' }, NOW)).rejects.toThrow(ViewAsReadOnlyError)
    expect(calls).toHaveLength(0)
  })

  it('saves the change with its history', async () => {
    const i = await updateIssue(engineer, 1, { status: 'done', priority: 'p1' }, NOW)
    expect(i).toMatchObject({ status: 'done', priority: 'p1', closed_at: NOW.toISOString(), updated_at: NOW.toISOString() })
    expect(i.activity.map((a) => a.kind)).toEqual(['created', 'status', 'priority'])
    expect(updates()[0].filters).toEqual(['id=id-1', `updated_at=${EARLIER}`])
  })

  it('writes nothing when nothing changes', async () => {
    expect((await updateIssue(engineer, 1, { status: 'new' }, NOW)).status).toBe('new')
    expect(updates()).toHaveLength(0)
  })

  it('says not found for a missing issue', async () => {
    await expect(updateIssue(engineer, 99, { status: 'done' }, NOW)).rejects.toThrow(IssueNotFoundError)
  })

  it('refuses when someone else changed the issue after it was read', async () => {
    beforeUpdate = () => {
      tables.shadow_issues[0].updated_at = '2026-12-08T09:59:00.000Z'
    }
    await expect(updateIssue(engineer, 1, { status: 'done' }, NOW)).rejects.toThrow(IssueConflictError)
    expect(tables.shadow_issues[0].status).toBe('new')
  })

  it('links a duplicate only to an existing issue that is not itself a duplicate', async () => {
    await expect(updateIssue(engineer, 2, { status: 'duplicate', duplicateOf: 99 }, NOW)).rejects.toThrow('SHD-99 does not exist.')
    await expect(updateIssue(engineer, 2, { status: 'duplicate', duplicateOf: 4 }, NOW)).rejects.toThrow('SHD-4 is itself a duplicate. Link it to SHD-1 instead.')
    expect(updates()).toHaveLength(0)
    await expect(updateIssue(engineer, 2, { status: 'duplicate', duplicateOf: 1 }, NOW)).resolves.toMatchObject({ status: 'duplicate', duplicate_of: 1 })
  })

  it('refuses to make an issue a duplicate while others are duplicates of it', async () => {
    // SHD-4 already points at SHD-1, so SHD-1 becoming a duplicate of SHD-3 would make a chain.
    await expect(updateIssue(engineer, 1, { status: 'duplicate', duplicateOf: 3 }, NOW)).rejects.toThrow(
      'Other issues are duplicates of SHD-1. Link them to SHD-3 first.',
    )
    expect(updates()).toHaveLength(0)
  })

  it('writes back the updated_at exactly as Postgres returned it', async () => {
    tables.shadow_issues[0].updated_at = '2026-12-08T09:00:00+00:00'
    await expect(updateIssue(engineer, 1, { status: 'triaged' }, NOW)).resolves.toMatchObject({ status: 'triaged' })
    expect(updates()[0].filters).toEqual(['id=id-1', 'updated_at=2026-12-08T09:00:00+00:00'])
  })

  it('assigns only to an Engineer', async () => {
    await expect(updateIssue(engineer, 1, { assigneeEmail: 'admin@example.com' }, NOW)).rejects.toThrow('Issues can only be assigned to an Engineer.')
    await expect(updateIssue(engineer, 1, { assigneeEmail: 'ENG@example.com' }, NOW)).resolves.toMatchObject({ assignee_email: 'eng@example.com' })
    // Clearing needs no lookup.
    state.usersError = { message: 'auth down' }
    await expect(updateIssue(engineer, 1, { assigneeEmail: null }, NOW)).resolves.toMatchObject({ assignee_email: null })
  })

  it('surfaces a database error', async () => {
    state.usersError = { message: 'auth down' }
    await expect(updateIssue(engineer, 1, { assigneeEmail: 'eng@example.com' }, NOW)).rejects.toThrow('issue assignees: auth down')
  })
})

describe('commentOnIssue', () => {
  it('lets the reporter and the Engineer comment', async () => {
    expect((await commentOnIssue(intern, 1, 'Still happening', NOW)).activity.at(-1)).toMatchObject({ kind: 'comment', by: 'intern@example.com', text: 'Still happening' })
    expect((await commentOnIssue(engineer, 2, 'Looking into it', NOW)).activity.at(-1)).toMatchObject({ kind: 'comment', by: 'eng@example.com' })
  })

  it("answers not found for someone else's issue, and refuses Admins on issues they did not raise", async () => {
    await expect(commentOnIssue(intern, 2, 'Me too', NOW)).rejects.toThrow(IssueNotFoundError)
    await expect(commentOnIssue(admin, 2, 'Me too', NOW)).rejects.toThrow(ForbiddenError)
    await expect(commentOnIssue(viewing, 3, 'Note', NOW)).rejects.toThrow(ViewAsReadOnlyError)
    expect(updates()).toHaveLength(0)
  })

  it('refuses when someone else changed the issue after it was read', async () => {
    beforeUpdate = () => {
      tables.shadow_issues[0].updated_at = '2026-12-08T09:59:00.000Z'
    }
    await expect(commentOnIssue(intern, 1, 'Still happening', NOW)).rejects.toThrow(IssueConflictError)
  })

  it('keeps exactly one of two comments sent at the same moment', async () => {
    const results = await Promise.allSettled([commentOnIssue(intern, 1, 'First', NOW), commentOnIssue(engineer, 1, 'Second', NOW)])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: expect.any(IssueConflictError) })
    expect((tables.shadow_issues[0].activity as unknown[]).length).toBe(2)
  })

  it('lets an Admin comment on an issue they raised', async () => {
    tables.shadow_issues.push(row(5, { reporter_email: 'admin@example.com', reporter_name: 'Ada', reporter_role: 'admin' }))
    expect((await commentOnIssue(admin, 5, 'Any update?', NOW)).activity.at(-1)).toMatchObject({ kind: 'comment', by: 'admin@example.com' })
  })
})

describe('issueEngineerNames', () => {
  it('gives every signed-in role the Engineer names by email', async () => {
    for (const u of [intern, senior, admin, viewing]) {
      expect(Object.fromEntries(await issueEngineerNames(u))).toEqual({ 'eng@example.com': 'Eng One' })
    }
  })
})

describe('listIssueAssignees', () => {
  it('lists Engineers for the Engineer only', async () => {
    expect(await listIssueAssignees(engineer)).toEqual([{ email: 'eng@example.com', name: 'Eng One' }])
    await expect(listIssueAssignees(admin)).rejects.toThrow(ForbiddenError)
    await expect(listIssueAssignees(viewing)).rejects.toThrow(ViewAsReadOnlyError)
  })

  it('leaves out Engineer accounts that would not be allowed to sign in', async () => {
    state.users.push(
      { email: 'unconfirmed@example.com', email_confirmed_at: null, app_metadata: { role: 'engineer', provider: 'azure' }, user_metadata: {} },
      { email: 'gmail@example.com', email_confirmed_at: EARLIER, app_metadata: { role: 'engineer', provider: 'google' }, user_metadata: {} },
      { email: 'linked@example.com', email_confirmed_at: EARLIER, app_metadata: { role: 'engineer', providers: ['azure', 'email'] }, user_metadata: {} },
    )
    expect((await listIssueAssignees(engineer)).map((a) => a.email)).toEqual(['eng@example.com'])
    await expect(updateIssue(engineer, 1, { assigneeEmail: 'gmail@example.com' }, NOW)).rejects.toThrow('Issues can only be assigned to an Engineer.')
  })
})
