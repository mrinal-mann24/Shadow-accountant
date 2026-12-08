import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ForbiddenError, ViewAsReadOnlyError } from '@/lib/auth/roles'
import { IssueRuleError } from '@/lib/issues/rules'
import { newIssueInputSchema } from '@/lib/issues/types'
import { issueInputMessage } from '@/lib/issues/messages'

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  createIssue: vi.fn(),
  updateIssue: vi.fn(),
  commentOnIssue: vi.fn(),
  revalidatePath: vi.fn(),
  notifyIssue: vi.fn(),
  afterQueue: [] as (() => unknown)[],
  userAgent: 'Mozilla/5.0 (Test)' as string | null,
}))

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('next/headers', () => ({ headers: async () => new Headers(mocks.userAgent ? { 'user-agent': mocks.userAgent } : {}) }))
vi.mock('@/lib/auth/session', () => ({ requireUser: mocks.requireUser }))
vi.mock('@/lib/data', async () => {
  // The real error classes (lib/data/issues.ts needs no database to construct them).
  const { IssueConflictError, IssueNotFoundError } = await vi.importActual<typeof import('@/lib/data/issues')>('@/lib/data/issues')
  return { createIssue: mocks.createIssue, updateIssue: mocks.updateIssue, commentOnIssue: mocks.commentOnIssue, IssueConflictError, IssueNotFoundError }
})
vi.mock('server-only', () => ({}))
vi.mock('next/server', () => ({ after: (fn: () => unknown) => mocks.afterQueue.push(fn) }))
vi.mock('@/lib/issues/notify', async () => {
  const real = await vi.importActual<typeof import('@/lib/issues/notify')>('@/lib/issues/notify')
  return { entriesAt: real.entriesAt, notifyIssue: mocks.notifyIssue }
})

import { commentIssueAction, reportIssueAction, updateIssueAction } from './actions'
import { IssueConflictError, IssueNotFoundError } from '@/lib/data/issues'
import { commentInputSchema } from '@/lib/issues/types'

const intern = { id: 'u1', email: 'intern@example.com', name: 'Ira', role: 'intern', vaId: null, clientIds: [] }
const form = { type: 'bug', title: 'Tickets page is blank', description: '', area: 'web', severity: 'major' }

beforeEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  mocks.userAgent = 'Mozilla/5.0 (Test)'
  mocks.requireUser.mockResolvedValue(intern)
  mocks.createIssue.mockResolvedValue({ number: 12, activity: [] })
  mocks.updateIssue.mockResolvedValue({ number: 12, activity: [] })
  mocks.commentOnIssue.mockResolvedValue({ number: 12, activity: [] })
  mocks.afterQueue.length = 0
})

/** Runs what the action queued with after(), like Next does once the response is sent. */
async function runAfter() {
  for (const fn of mocks.afterQueue.splice(0)) await fn()
}

/** An issue whose activity has one entry from this write (stamped with the write's time) and one from earlier. */
function written(kind: string) {
  return (_u: unknown, _n: unknown, _i: unknown, now: Date) => {
    const at = now.toISOString()
    const activity = [
      { at: '2026-12-01T00:00:00.000Z', by: 'intern@example.com', byName: 'Ira', kind: 'created' },
      { at, by: 'eng@example.com', byName: 'Eng', kind },
    ]
    return Promise.resolve({ number: 12, activity })
  }
}

describe('Teams cards after a write', () => {
  it('sends after the response, with only the entries this write added', async () => {
    mocks.updateIssue.mockImplementationOnce(written('status'))
    await expect(updateIssueAction(12, { status: 'done' })).resolves.toEqual({ ok: true })
    expect(mocks.notifyIssue).not.toHaveBeenCalled()
    await runAfter()
    expect(mocks.notifyIssue).toHaveBeenCalledTimes(1)
    const [, added] = mocks.notifyIssue.mock.calls[0]
    expect(added.map((e: { kind: string }) => e.kind)).toEqual(['status'])

    mocks.commentOnIssue.mockImplementationOnce(written('comment'))
    await commentIssueAction(12, 'Fixed')
    await runAfter()
    expect(mocks.notifyIssue.mock.calls[1][1].map((e: { kind: string }) => e.kind)).toEqual(['comment'])
  })

  it('a new issue queues its card; a failed write queues nothing', async () => {
    mocks.createIssue.mockImplementationOnce((_u: unknown, _i: unknown, o: { now: Date }) =>
      Promise.resolve({ number: 12, activity: [{ at: o.now.toISOString(), by: 'intern@example.com', byName: 'Ira', kind: 'created' }] }),
    )
    await reportIssueAction(form, '/tickets')
    await runAfter()
    expect(mocks.notifyIssue.mock.calls[0][1].map((e: { kind: string }) => e.kind)).toEqual(['created'])

    mocks.updateIssue.mockRejectedValueOnce(new IssueConflictError())
    await updateIssueAction(12, { status: 'done' })
    expect(mocks.afterQueue).toEqual([])
  })
})

describe('reportIssueAction', () => {
  it('raises the issue for the signed-in user with the page, browser and version, and returns its key', async () => {
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', 'abc1234def5678')
    await expect(reportIssueAction(form, '/tickets')).resolves.toEqual({ ok: true, key: 'SHD-12' })
    expect(mocks.requireUser).toHaveBeenCalledWith()
    expect(mocks.createIssue).toHaveBeenCalledWith(intern, form, {
      source: 'web',
      context: { page: '/tickets', userAgent: 'Mozilla/5.0 (Test)', appVersion: 'abc1234def5678' },
      now: expect.any(Date),
    })
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/issues')
  })

  it('sends no browser or version when there is none', async () => {
    mocks.userAgent = null
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', undefined)
    await reportIssueAction(form, '/home')
    expect(mocks.createIssue.mock.calls[0][2].context).toEqual({ page: '/home', userAgent: undefined, appVersion: undefined })
  })

  it('lets requireUser redirects through (not caught)', async () => {
    const redirect = new Error('NEXT_REDIRECT')
    mocks.requireUser.mockRejectedValue(redirect)
    await expect(reportIssueAction(form, '/home')).rejects.toBe(redirect)
    expect(mocks.createIssue).not.toHaveBeenCalled()
  })

  it('shows invalid input as one plain sentence', async () => {
    const parsed = newIssueInputSchema.safeParse({ type: 'bug', title: 'ab' })
    if (parsed.success) throw new Error('expected a failed parse')
    mocks.createIssue.mockRejectedValueOnce(parsed.error)
    await expect(reportIssueAction({ type: 'bug', title: 'ab' }, '/home')).resolves.toEqual({ ok: false, error: issueInputMessage(parsed.error) })
    expect(mocks.revalidatePath).not.toHaveBeenCalled()
  })

  it('shows view-as, access and daily-limit messages as they are', async () => {
    mocks.createIssue.mockRejectedValueOnce(new ViewAsReadOnlyError())
    await expect(reportIssueAction(form, '/home')).resolves.toEqual({ ok: false, error: new ViewAsReadOnlyError().message })
    mocks.createIssue.mockRejectedValueOnce(new ForbiddenError('No access.'))
    await expect(reportIssueAction(form, '/home')).resolves.toEqual({ ok: false, error: 'No access.' })
    mocks.createIssue.mockRejectedValueOnce(new IssueRuleError('You have raised 20 issues today.'))
    await expect(reportIssueAction(form, '/home')).resolves.toEqual({ ok: false, error: 'You have raised 20 issues today.' })
  })

  it('hides database errors behind a generic message and logs them', async () => {
    mocks.createIssue.mockRejectedValueOnce(new Error('issue insert: duplicate key value violates unique constraint'))
    await expect(reportIssueAction(form, '/home')).resolves.toEqual({ ok: false, error: 'Could not send the issue. Please try again.' })
    expect(console.error).toHaveBeenCalled()
    expect(mocks.revalidatePath).not.toHaveBeenCalled()
  })
})

describe('updateIssueAction', () => {
  it('saves through the data layer and refreshes the list and the issue page', async () => {
    await expect(updateIssueAction(12, { status: 'done' })).resolves.toEqual({ ok: true })
    expect(mocks.updateIssue).toHaveBeenCalledWith(intern, 12, { status: 'done' }, expect.any(Date))
    expect(mocks.revalidatePath.mock.calls.map((c) => c[0])).toEqual(['/issues', '/issues/SHD-12'])
  })

  it('shows messages written for users and hides the rest', async () => {
    for (const e of [new ForbiddenError('Only the Engineer can change issues.'), new IssueRuleError('SHD-9 does not exist.'), new IssueNotFoundError(), new IssueConflictError()]) {
      mocks.updateIssue.mockRejectedValueOnce(e)
      await expect(updateIssueAction(12, { status: 'done' })).resolves.toEqual({ ok: false, error: e.message })
    }
    const parsed = newIssueInputSchema.safeParse(null)
    if (parsed.success) throw new Error('expected a failed parse')
    mocks.updateIssue.mockRejectedValueOnce(parsed.error)
    await expect(updateIssueAction(12, { status: 'nope' })).resolves.toEqual({ ok: false, error: 'That change is not valid. Reload the page and try again.' })
    mocks.updateIssue.mockRejectedValueOnce(new Error('issue update: connection reset'))
    await expect(updateIssueAction(12, { status: 'done' })).resolves.toEqual({ ok: false, error: 'Could not save the change. Please try again.' })
    expect(mocks.revalidatePath).not.toHaveBeenCalled()
  })

  it('lets requireUser redirects through', async () => {
    const redirect = new Error('NEXT_REDIRECT')
    mocks.requireUser.mockRejectedValue(redirect)
    await expect(updateIssueAction(12, {})).rejects.toBe(redirect)
    await expect(commentIssueAction(12, 'x')).rejects.toBe(redirect)
  })
})

describe('crafted issue numbers', () => {
  it('turns away anything but a positive whole number before touching data', async () => {
    for (const bad of [0, -1, 1.5, Number.NaN, '12', null] as unknown[]) {
      const error = 'That issue was not found. Reload the page and try again.'
      await expect(updateIssueAction(bad as number, { status: 'done' })).resolves.toEqual({ ok: false, error })
      await expect(commentIssueAction(bad as number, 'hi')).resolves.toEqual({ ok: false, error })
    }
    expect(mocks.updateIssue).not.toHaveBeenCalled()
    expect(mocks.commentOnIssue).not.toHaveBeenCalled()
  })
})

describe('commentIssueAction', () => {
  it('adds the comment and refreshes', async () => {
    await expect(commentIssueAction(12, 'Still happening')).resolves.toEqual({ ok: true })
    expect(mocks.commentOnIssue).toHaveBeenCalledWith(intern, 12, 'Still happening', expect.any(Date))
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/issues/SHD-12')
  })

  it('says what is wrong with the comment', async () => {
    for (const [text, error] of [['   ', 'Write a comment first.'], ['x'.repeat(2001), 'Keep the comment to 2,000 characters or fewer.']] as const) {
      const parsed = commentInputSchema.safeParse(text)
      if (parsed.success) throw new Error('expected a failed parse')
      mocks.commentOnIssue.mockRejectedValueOnce(parsed.error)
      await expect(commentIssueAction(12, text)).resolves.toEqual({ ok: false, error })
    }
    mocks.commentOnIssue.mockRejectedValueOnce(new ForbiddenError('You can only comment on issues you raised.'))
    await expect(commentIssueAction(12, 'Me too')).resolves.toEqual({ ok: false, error: 'You can only comment on issues you raised.' })
    mocks.commentOnIssue.mockRejectedValueOnce(new Error('issue update: timeout'))
    await expect(commentIssueAction(12, 'Me too')).resolves.toEqual({ ok: false, error: 'Could not add the comment. Please try again.' })
  })
})
