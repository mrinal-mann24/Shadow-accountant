import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ForbiddenError, ViewAsReadOnlyError } from '@/lib/auth/roles'
import { APPROVAL_NOT_SAVED, RECEIVED_NOT_DONE } from '@/lib/touches/nudge-approval'
import { REMINDERS_OFF } from '@/lib/touches/reminder-check'

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  assertNotViewingAs: vi.fn(),
  approveReminder: vi.fn(),
  markReminderReceived: vi.fn(),
  revalidatePath: vi.fn(),
  show: vi.fn(),
  tasks: [] as (() => Promise<void>)[],
}))

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('next/server', () => ({ after: (t: () => Promise<void>) => void mocks.tasks.push(t) }))
vi.mock('@/lib/auth/session', async () => {
  const roles = await import('@/lib/auth/roles')
  return {
    requireUser: mocks.requireUser,
    assertNotViewingAs: mocks.assertNotViewingAs,
    ForbiddenError: roles.ForbiddenError,
    ViewAsReadOnlyError: roles.ViewAsReadOnlyError,
  }
})
vi.mock('@/lib/data', () => ({ approveReminder: mocks.approveReminder, markReminderReceived: mocks.markReminderReceived }))
vi.mock('@/lib/teams/approval-cards', () => ({ showOnTeamsCards: mocks.show }))

import { reminderApprovalAction } from './reminder-approval-actions'

const asha = { id: 'u1', email: 'asha@example.com', name: 'Asha', role: 'senior_accountant', vaId: 'va1' }
const ID = '3f6c2a8e-1b2d-4c5e-9f00-112233445566'
const DOC = '4f6c2a8e-1b2d-4c5e-9f00-112233445566'
const prev = { ok: true, error: null }
const form = (o: Record<string, string>) => {
  const f = new FormData()
  for (const [k, v] of Object.entries(o)) f.set(k, v)
  return f
}
const press = (answer: string) => reminderApprovalAction(prev, form({ id: ID, rev: '2', answer }))
const view = (id: string, status = 'waiting', items: string[] = []) => ({ id, approval: { status, items: items.map((followUpId) => ({ followUpId })) } })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.tasks.length = 0
  vi.spyOn(console, 'error').mockImplementation(() => {})
  mocks.requireUser.mockResolvedValue(asha)
})

describe('reminderApprovalAction', () => {
  it('approve: the version on the page, then the Teams copies are updated', async () => {
    mocks.approveReminder.mockResolvedValue({ ok: true, view: view(ID) })
    expect(await press('approve')).toEqual({ ok: true, error: null, note: 'Approved.' })
    expect(mocks.approveReminder.mock.calls).toEqual([[asha, ID, 2]])
    expect(mocks.markReminderReceived).not.toHaveBeenCalled()
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/clients/[id]', 'page')
    expect(mocks.show).not.toHaveBeenCalled() // after the answer
    for (const t of mocks.tasks) await t()
    expect(mocks.show.mock.calls).toEqual([[[view(ID)]]])
  })

  it("already received: also updates today's cards, and says when the message had already gone", async () => {
    mocks.markReminderReceived.mockResolvedValue({ ok: true, view: view(ID), also: view('ap2') })
    expect(await press(DOC)).toEqual({ ok: true, error: null, note: 'Marked as received.' })
    expect(mocks.markReminderReceived.mock.calls).toEqual([[asha, ID, DOC]])
    await mocks.tasks[0]()
    expect(mocks.show.mock.calls).toEqual([[[view(ID), view('ap2')]]])

    for (const status of ['sending', 'sent']) {
      mocks.markReminderReceived.mockResolvedValue({ ok: true, view: view(ID, status, [DOC]) })
      expect((await press(DOC)).note).toBe('Marked as received, but this reminder was already sent or is being sent.')
    }
  })

  it('recorded, but the follow-up is not closed: says so, and the page and Teams still show the changed reminder', async () => {
    mocks.markReminderReceived.mockResolvedValue({ ok: true, view: view(ID), notDone: true })
    expect(await press(DOC)).toEqual({ ok: false, error: RECEIVED_NOT_DONE })
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/clients/[id]', 'page')
    await mocks.tasks[0]()
    expect(mocks.show).toHaveBeenCalledTimes(1)
  })

  it('a refusal says why and reloads the page, so the current message shows', async () => {
    mocks.approveReminder.mockResolvedValue({ ok: false, refusal: 'text_changed', view: view(ID) })
    expect(await press('approve')).toEqual({ ok: false, error: 'The message has changed. Please read it again before you approve.' })
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/clients/[id]', 'page')
    expect(mocks.tasks).toHaveLength(0)
  })

  it('rejects bad input without calling the data layer', async () => {
    for (const bad of [{}, { id: ID, rev: '2' }, { id: ID, rev: '2', answer: 'send' }, { id: 'x', rev: '2', answer: 'approve' }, { id: ID, answer: 'approve' }, { id: ID, rev: '1.5', answer: 'approve' }]) {
      expect(await reminderApprovalAction(prev, form(bad as Record<string, string>))).toEqual({ ok: false, error: 'That change is not valid.' })
    }
    expect(mocks.approveReminder).not.toHaveBeenCalled()
  })

  it('view as is stopped before the data layer', async () => {
    mocks.assertNotViewingAs.mockImplementationOnce(() => {
      throw new ViewAsReadOnlyError()
    })
    expect((await press('approve')).error).toBe('Read only while viewing as another accountant.')
    expect(mocks.approveReminder).not.toHaveBeenCalled()
  })

  it.each([
    [new ForbiddenError(), 'You cannot answer for this client.'],
    [new Error(APPROVAL_NOT_SAVED), APPROVAL_NOT_SAVED],
    [new Error(REMINDERS_OFF), REMINDERS_OFF],
    [new Error('relation "settings" at 10.0.0.1'), 'Could not save your answer. Please try again.'],
  ])('maps an error to friendly text (%s)', async (e, text) => {
    mocks.approveReminder.mockRejectedValue(e)
    expect(await press('approve')).toEqual({ ok: false, error: text })
    expect(mocks.tasks).toHaveLength(0)
  })
})
