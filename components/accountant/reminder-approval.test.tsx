import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { OpenReminderApproval } from '@/lib/data/reminder-approvals'
import type { FollowUpActionState } from './follow-ups'

// A static render has no clicks: this stands in for the state after an answer.
const answered = vi.hoisted(() => ({ state: null as FollowUpActionState | null, pending: false }))
vi.mock('react', async (load) => {
  const react = await load<typeof import('react')>()
  return { ...react, useActionState: (_a: unknown, first: FollowUpActionState) => [answered.state ?? first, () => {}, answered.pending] }
})

import { ReminderApproval } from './reminder-approval'

const approval: OpenReminderApproval = {
  id: 'ap1',
  rev: 2,
  text: 'Hi, reminder for the bank statement. Please share.',
  status: 'waiting',
  trial: false,
  approvedBy: null,
  items: [
    { followUpId: 'f1', name: 'the bank statement' },
    { followUpId: 'f2', name: 'the bank statement' },
  ],
}
const html = (over: Partial<OpenReminderApproval> | null = {}, user = { role: 'intern', viewingAs: false }) =>
  renderToStaticMarkup(
    <ReminderApproval
      approval={over && { ...approval, ...over }}
      documents={{ f1: { item: 'Bank statement', askedAt: '2026-12-01T05:00:00Z' }, f2: { item: 'Bank statement', askedAt: '2026-12-21T05:00:00Z' } }}
      action={async (s) => s}
      user={user}
    />,
  )
const buttons = (h: string) => [...h.matchAll(/<button[^>]*>/g)].map((m) => m[0])

describe('ReminderApproval', () => {
  it('waiting: the exact message, Approve, and each document by its full name and date', () => {
    const h = html()
    expect(h).toContain('Hi, reminder for the bank statement. Please share.')
    expect(h).toContain('name="rev" value="2"')
    expect(h).toContain('name="id" value="ap1"')
    for (const b of buttons(h)) expect(b).toContain('name="answer"')
    expect(buttons(h).map((b) => /value="([^"]*)"/.exec(b)?.[1])).toEqual(['f1', 'f2', 'approve'])
    expect(h).toContain('Already received: Bank statement, asked 1 Dec 2026')
    expect(h).toContain('Already received: Bank statement, asked 21 Dec 2026')
    expect(h).not.toContain('Trial')
    expect(buttons(h).join()).not.toContain('disabled=""')
  })

  it('approved: who approved it, no second Approve, documents can still be marked received', () => {
    const h = html({ status: 'approved', approvedBy: 'Isha' })
    expect(h).toContain('Approved by Isha. Shadow checks once more, then sends it in about 5 minutes.')
    expect(h).not.toContain('Approve and send')
    expect(buttons(h)).toHaveLength(2)
  })

  it('trial: says that nothing goes to the client', () => {
    expect(html({ trial: true })).toContain('Trial: nothing goes to the client.')
    expect(html({ trial: true, status: 'approved' })).toContain('posts a trial note in Teams')
  })

  it('engineers and view as can read but not press', () => {
    for (const user of [{ role: 'engineer', viewingAs: false }, { role: 'senior_accountant', viewingAs: true }]) {
      const h = html({}, user)
      expect(h).toContain('Read only')
      for (const b of buttons(h)) expect(b).toContain('disabled=""')
    }
  })

  it('the message of an answer stays when the reminder itself is gone', () => {
    expect(html(null)).toContain('role="status"')
    expect(html(null)).not.toContain('<form')
    answered.state = { ok: false, error: 'This reminder was already answered or closed.' }
    expect(html(null)).toContain('This reminder was already answered or closed.')
    answered.state = { ok: true, error: null, note: 'Marked as received.' }
    expect(html(null)).toContain('Marked as received.')
    answered.pending = true
    const h = html()
    expect(h).toContain('Saving...')
    for (const b of buttons(h)) expect(b).toContain('disabled=""')
    Object.assign(answered, { state: null, pending: false })
  })
})
