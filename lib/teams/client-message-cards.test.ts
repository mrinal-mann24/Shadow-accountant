import { describe, expect, it, vi } from 'vitest'
import type { ClientMessageView } from '@/lib/client-messages/ledger'
import { clientMessageCard, formatSendAt, parseClientMessageAction } from './cards'
import { endNote, teamsTellPerson } from './client-message-cards'
import type { TeamsConnector } from './types'

const NOW = new Date('2026-12-30T10:30:00.000Z')
const base: ClientMessageView = {
  id: 'm1', clientId: 'c1', clientName: 'Nalin', groupId: 'g1', groupName: 'Ragnayor Foods <> Virtual Accounting',
  text: 'Hi *Sir*,\n\nKindly update [Dec] data_v1.', ownWords: true, sendAt: '2026-12-31T06:30:00.000Z',
  requestedBy: { email: 's@x.in', name: 'Smriti' }, createdAt: '2026-12-30T10:00:00.000Z', status: 'draft',
}
const approved = { ...base, status: 'approved' as const, approvedBy: { email: 's@x.in', name: 'Smriti' }, approvedAt: NOW.toISOString() }
const show = (m: ClientMessageView, now = NOW) => {
  const c = clientMessageCard(m, { siteUrl: 'https://shadow.example', now })
  return { json: JSON.stringify(c), buttons: (c.actions ?? []).filter((a) => (a as { type: string }).type === 'Action.Execute').map((a) => (a as { title: string }).title) }
}

describe('client message card', () => {
  it('shows the client, group, India time and the exact text line by line', () => {
    const { json, buttons } = show(base)
    expect(json).toContain('Send this to Nalin on WhatsApp?')
    expect(json).toContain('Ragnayor Foods')
    expect(json).toContain('Thu, 31 Dec 2026, 12:00 pm')
    const c = clientMessageCard(base, { siteUrl: 'https://shadow.example', now: NOW })
    const box = c.body.find((b) => (b as { type: string }).type === 'Container') as { items: { inlines: { text: string }[] }[] }
    expect(box.items.map((i) => i.inlines[0].text)).toEqual(['Hi *Sir*,', ' ', 'Kindly update [Dec] data_v1.'])
    expect(buttons).toEqual(['Approve', 'Cancel'])
    expect(json).not.toContain('Worded by Shadow')
    expect(show({ ...base, ownWords: false }).json).toContain('Worded by Shadow, please read it.')
  })

  it('has Cancel until it goes, and no button afterwards', () => {
    expect(show(approved)).toMatchObject({ buttons: ['Cancel message'], json: expect.stringContaining('Scheduled for Thu, 31 Dec 2026, 12:00 pm, approved by Smriti.') })
    expect(show({ ...approved, sendAt: null }).json).toContain('Going out in about a minute')
    for (const [m, line] of [
      [{ ...approved, status: 'sending' }, 'Sending'],
      [{ ...approved, status: 'sent' }, 'Sent'],
      [{ ...approved, status: 'unconfirmed' }, 'could not confirm'],
      [{ ...approved, status: 'not_sent', reason: 'late' }, 'Not sent'],
      [{ ...base, status: 'cancelled' }, 'Cancelled. Nothing was sent.'],
      [{ ...base, status: 'expired' }, 'Nothing was sent.'],
    ] as [ClientMessageView, string][]) {
      expect(show(m).json).toContain(line)
      expect(show(m).buttons).toEqual([])
    }
  })

  it('an unanswered card past its time shows as closed even before the job closed it', () => {
    expect(show(base, new Date('2026-12-31T06:30:00.000Z')).buttons).toEqual([])
  })

  it('reads only its own clicks', () => {
    const click = (data: unknown, verb = 'client_message') => ({ action: { type: 'Action.Execute', verb, data } })
    expect(parseClientMessageAction(click({ action: 'approve', id: 'm1' }))).toEqual({ action: 'approve', id: 'm1' })
    expect(parseClientMessageAction(click({ action: 'send', id: 'm1' }))).toBeNull()
    expect(parseClientMessageAction(click({ action: 'approve', id: 'm1' }, 'save'))).toBeNull()
    expect(formatSendAt('2027-01-02T05:30:00.000Z')).toBe('Sat, 2 Jan 2027, 11:00 am')
  })
})

describe('telling the person', () => {
  const chat = { serviceUrl: 'https://teams.example', conversationId: 'conv', activityId: 'card' }
  const fake = () => ({ send: vi.fn(async () => ({ id: 'n' })), update: vi.fn(async () => {}), member: vi.fn() })
  const tell = (c: ReturnType<typeof fake>) => teamsTellPerson({ connector: c as unknown as TeamsConnector, siteUrl: 'https://shadow.example', now: () => NOW })

  it('updates the card and sends a note in the same chat', async () => {
    const c = fake()
    await tell(c)({ ...approved, status: 'sent', chat })
    expect(c.update).toHaveBeenCalledWith('https://teams.example', 'conv', 'card', expect.anything())
    expect(c.send).toHaveBeenCalledWith('https://teams.example', 'conv', { type: 'message', text: expect.stringContaining('Sent to Nalin on WhatsApp'), textFormat: 'plain' })
  })

  it('the note still goes when the card cannot be updated; a failed note is an error, so it is tried again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const c = fake()
    c.update.mockRejectedValue(new Error('gone'))
    await tell(c)({ ...approved, status: 'not_sent', reason: 'late', chat })
    expect(c.send).toHaveBeenCalledTimes(1)
    c.send.mockRejectedValue(new Error('down'))
    await expect(tell(c)({ ...approved, status: 'sent', chat })).rejects.toThrow('down')
    vi.restoreAllMocks()
  })

  it('says what happened for each ending', () => {
    expect(endNote({ ...approved, status: 'unconfirmed' })).toContain('check the WhatsApp group')
    expect(endNote({ ...approved, status: 'not_sent', reason: 'group_changed' })).toContain('has changed')
    expect(endNote({ ...base, status: 'expired' })).toContain('not approved before Thu, 31 Dec 2026, 12:00 pm')
    expect(endNote({ ...base, status: 'expired', sendAt: null })).toBeNull()
  })
})
