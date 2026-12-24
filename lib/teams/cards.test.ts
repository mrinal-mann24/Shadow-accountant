import { describe, expect, it } from 'vitest'
import {
  issueUpdateCard,
  issueUrl,
  newIssueCard,
  cardAttachment,
  escalationCard,
  followUpCard,
  followUpGroupCard,
  MAX_GROUP_ITEMS,
  followUpRefParts,
  formatIst,
  formatRemindAt,
  formatWaiting,
  helpCard,
  MAX_SUMMARY,
  MAX_TITLE,
  parseCardAction,
  parseFollowUpAction,
  parseRemindAction,
  plainText,
  remindCard,
  reminderCard,
  ticketCard,
  closeTicketCard,
} from './cards'
import { followUpRef, type FollowUpView } from '@/lib/followups/types'
import type { AdaptiveCard, TicketForCard } from './types'

const SITE = 'https://shadow.example.com/'
const ticket: TicketForCard = {
  id: 't-1',
  clientId: 'c-9',
  clientName: 'Acme Traders',
  title: 'GST filing query',
  summary: 'Client asks about GSTR-3B for October.',
  tag: 'complaint',
  status: 'open',
  openedAt: '2026-11-18T10:15:00Z', // 3:45 pm IST
  lastMessageAt: '2026-11-18T10:15:00Z',
  lastMessageDirection: 'incoming',
  vaId: 'va-2',
  vaName: 'Harshit Jain',
  slaBreached: false,
}

type Action = { type: string; title: string; verb?: string; data?: Record<string, unknown>; url?: string }
const actions = (c: AdaptiveCard) => (c.actions ?? []) as Action[]
const executes = (c: AdaptiveCard) => actions(c).filter((a) => a.type === 'Action.Execute')
const openUrls = (c: AdaptiveCard) => actions(c).filter((a) => a.type === 'Action.OpenUrl')
const json = (c: AdaptiveCard) => JSON.stringify(c)
const textsOf = (c: AdaptiveCard) =>
  (c.body as { type: string; text?: string }[]).filter((b) => b.type === 'TextBlock').map((b) => b.text!)
const TICKET_LINK = 'https://shadow.example.com/clients/c-9#ticket-t-1'

describe('format helpers', () => {
  it('shows IST time like 18 Nov, 3:45 pm', () => {
    expect(formatIst('2026-11-18T10:15:00Z')).toBe('18 Nov, 3:45 pm')
    expect(formatIst('not a date')).toBe('')
  })
  it('formats waiting time', () => {
    expect(formatWaiting(45)).toBe('45 min')
    expect(formatWaiting(120)).toBe('2 h')
    expect(formatWaiting(135)).toBe('2 h 15 min')
  })
})

describe('ticketCard', () => {
  const c = ticketCard(ticket, { siteUrl: SITE })

  it('is an Adaptive Card 1.5, full width', () => {
    expect(c.type).toBe('AdaptiveCard')
    expect(c.version).toBe('1.5')
    expect(c.$schema).toBe('http://adaptivecards.io/schemas/adaptive-card.json')
    expect(c.msteams).toEqual({ width: 'Full' })
  })

  it('has the heading, tag label, opened time and accountant', () => {
    const s = json(c)
    expect(s).toContain('New ticket: Acme Traders')
    expect(s).toContain('Complaint')
    expect(s).toContain('18 Nov, 3:45 pm')
    expect(s).toContain('Harshit Jain')
  })

  it('has Start, Close, Not a ticket with correct data and an Open in Shadow link', () => {
    const ex = executes(c)
    expect(ex.map((a) => a.title)).toEqual(['Start', 'Close', 'Not a ticket'])
    expect(ex.map((a) => a.data)).toEqual([
      { action: 'start', ticketId: 't-1', kind: 'ticket', ref: 't-1' },
      { action: 'close', ticketId: 't-1', kind: 'ticket', ref: 't-1' },
      { action: 'not_ticket', ticketId: 't-1', kind: 'ticket', ref: 't-1' },
    ])
    for (const a of ex) expect(a.verb).toBe('ticket')
    expect(openUrls(c)).toEqual([{ type: 'Action.OpenUrl', title: 'Open in Shadow', url: TICKET_LINK }])
  })

  it('masks credentials in title and summary', () => {
    const s = json(
      ticketCard(
        { ...ticket, title: 'GST portal password: abc123', summary: 'Client shared password: abc123 and OTP is 445566' },
        { siteUrl: SITE },
      ),
    )
    expect(s).not.toContain('abc123')
    expect(s).not.toContain('445566')
    // [hidden] is escaped like any other bracket, so it can never be part of a link.
    expect(s).toContain('hidden')
  })

  it('clips title to 120 and summary to 600 characters', () => {
    const c2 = ticketCard({ ...ticket, title: 'T'.repeat(500), summary: 'S'.repeat(2000) }, { siteUrl: SITE })
    const texts = (c2.body as { type: string; text?: string }[]).filter((b) => b.type === 'TextBlock').map((b) => b.text!)
    const title = texts.find((t) => t.startsWith('T'))!
    const summary = texts.find((t) => t.startsWith('S'))!
    expect(title.length).toBe(MAX_TITLE)
    expect(summary.length).toBe(MAX_SUMMARY)
    expect(summary.endsWith('…')).toBe(true)
  })

  it('handled state replaces the buttons with who did what and keeps the link', () => {
    const h = ticketCard(ticket, {
      siteUrl: SITE,
      handled: { action: 'closed', by: 'Harshit Jain', at: '2026-11-18T10:15:00Z', note: 'password: abc123' },
    })
    expect(executes(h)).toHaveLength(0)
    expect(openUrls(h).map((a) => a.url)).toEqual([TICKET_LINK])
    const s = json(h)
    expect(s).toContain('Closed by Harshit Jain, 18 Nov, 3:45 pm')
    expect(s).not.toContain('abc123')
    expect(s).toContain('Ticket: Acme Traders')
    expect(s).not.toContain('New ticket')
  })
})

describe('closeTicketCard', () => {
  const c = closeTicketCard(ticket, { siteUrl: SITE })

  it('asks to confirm, shows the ticket, and has only Close plus the Open in Shadow link', () => {
    const s = json(c)
    expect(s).toContain('Close this ticket? Acme Traders')
    expect(s).toContain('Nothing changes until you press Close.')
    expect(s).toContain('Harshit Jain')
    const ex = executes(c)
    expect(ex.map((a) => a.title)).toEqual(['Close'])
    expect(ex.map((a) => a.data)).toEqual([{ action: 'close', ticketId: 't-1', kind: 'ticket', ref: 't-1' }])
    expect(ex[0].verb).toBe('ticket')
    expect(openUrls(c)).toEqual([{ type: 'Action.OpenUrl', title: 'Open in Shadow', url: TICKET_LINK }])
  })

  it('masks credentials in the ticket text', () => {
    const s = json(closeTicketCard({ ...ticket, summary: 'password: abc123' }, { siteUrl: SITE }))
    expect(s).not.toContain('abc123')
  })
})

describe('remindCard (typed "remind client" command)', () => {
  const view = { followUpId: 'f-1', clientId: 'c-9', clientName: 'Acme Traders', item: 'November bank statement', date: '2026-11-19', time: '11:00' }
  const FOLLOW_UPS_LINK = 'https://shadow.example.com/clients/c-9#follow-ups'

  it('formats the IST date and time, and falls back to the raw text', () => {
    expect(formatRemindAt('2026-11-19', '11:00')).toBe('Thu, 19 Nov 2026, 11:00 am')
    expect(formatRemindAt('2026-12-08', '15:05')).toBe('Tue, 8 Dec 2026, 3:05 pm')
    expect(formatRemindAt('bad', 'x')).toBe('bad x')
  })

  it('asks to confirm, shows the document and time, and has Set reminder, Cancel and Open in Shadow', () => {
    const c = remindCard(view, { siteUrl: SITE })
    const s = json(c)
    expect(s).toContain('Remind Acme Traders?')
    expect(s).toContain('November bank statement')
    expect(s).toContain('Thu, 19 Nov 2026, 11:00 am')
    expect(s).toContain('Nothing is set until you press Set reminder.')
    const ex = executes(c)
    expect(ex.map((a) => a.title)).toEqual(['Set reminder', 'Cancel'])
    for (const a of ex) expect(a.verb).toBe('remind')
    expect(ex.map((a) => a.data)).toEqual([
      { action: 'set', followUpId: 'f-1', clientId: 'c-9', date: '2026-11-19', time: '11:00' },
      { action: 'cancel', followUpId: 'f-1', clientId: 'c-9', date: '2026-11-19', time: '11:00' },
    ])
    expect(openUrls(c)).toEqual([{ type: 'Action.OpenUrl', title: 'Open in Shadow', url: FOLLOW_UPS_LINK }])
  })

  it('masks credentials and keeps client text plain', () => {
    const s = json(remindCard({ ...view, item: 'password: abc123 see https://evil.test/x' }, { siteUrl: SITE }))
    expect(s).not.toContain('abc123')
    expect(s).not.toContain('https://evil.test')
  })

  it('handled state shows who set or cancelled it, with no buttons', () => {
    const set = remindCard(view, { siteUrl: SITE, handled: { action: 'set', by: 'Harshit Jain', at: '2026-11-18T10:15:00Z' } })
    expect(executes(set)).toHaveLength(0)
    expect(json(set)).toContain('Reminder set for Thu, 19 Nov 2026, 11:00 am by Harshit Jain, 18 Nov, 3:45 pm')
    const cancelled = remindCard(view, { siteUrl: SITE, handled: { action: 'cancelled', by: 'Harshit Jain', at: '2026-11-18T10:15:00Z' } })
    expect(json(cancelled)).toContain('Cancelled by Harshit Jain')
    expect(openUrls(cancelled).map((a) => a.url)).toEqual([FOLLOW_UPS_LINK])
  })

  it('parses only a well formed Set reminder or Cancel click', () => {
    const click = (data: Record<string, unknown>, verb = 'remind') => ({ action: { type: 'Action.Execute', verb, data } })
    const data = { action: 'set', followUpId: 'f-1', clientId: 'c-9', date: '2026-11-19', time: '11:00' }
    expect(parseRemindAction(click(data))).toEqual(data)
    expect(parseRemindAction(click({ ...data, action: 'cancel' }))?.action).toBe('cancel')
    expect(parseRemindAction(click(data, 'ticket'))).toBeNull()
    expect(parseRemindAction(click({ ...data, action: 'delete' }))).toBeNull()
    expect(parseRemindAction(click({ ...data, date: '19/11/2026' }))).toBeNull()
    expect(parseRemindAction(click({ ...data, time: '11 am' }))).toBeNull()
    expect(parseRemindAction(click({ ...data, followUpId: '' }))).toBeNull()
    expect(parseRemindAction(null)).toBeNull()
  })
})

describe('reminderCard', () => {
  it('shows waiting time and carries kind reminder and the ref', () => {
    const c = reminderCard(ticket, { siteUrl: SITE, waitingMinutes: 135, ref: 'r-77' })
    expect(json(c)).toContain('Client waiting 2 h 15 min (business hours)')
    expect(executes(c).map((a) => a.data)).toEqual([
      { action: 'start', ticketId: 't-1', kind: 'reminder', ref: 'r-77' },
      { action: 'close', ticketId: 't-1', kind: 'reminder', ref: 'r-77' },
    ])
    expect(openUrls(c)[0].url).toBe(TICKET_LINK)
  })
})

describe('a client asking for a call (specs/call-requests.md)', () => {
  const HEADING = 'URGENT: Acme Traders is asking for a call'
  const first = (c: AdaptiveCard) => (c.body as { text?: string; color?: string }[])[0]

  it('ticket and reminder cards get a red urgent heading and keep their buttons', () => {
    const t = ticketCard(ticket, { siteUrl: SITE, team: true, urgent: true })
    const r = reminderCard(ticket, { siteUrl: SITE, waitingMinutes: 5, ref: 'r', team: true, urgent: true })
    const e = escalationCard(ticket, { siteUrl: SITE, waitingMinutes: 5, ref: 'r', accountants: [], team: true, urgent: true })
    for (const c of [t, r, e]) expect(first(c)).toMatchObject({ text: HEADING, color: 'Attention' })
    expect(executes(t).map((a) => a.title)).toEqual(['Close', 'Not a ticket'])
    expect(executes(r).map((a) => a.title)).toEqual(['Close'])
  })

  it('an ordinary or handled card is not urgent', () => {
    const handled = { action: 'closed' as const, by: 'Asha', at: '2026-11-18T10:30:00Z' }
    for (const c of [ticketCard(ticket, { siteUrl: SITE }), ticketCard(ticket, { siteUrl: SITE, urgent: true, handled })]) {
      expect(first(c).text).not.toContain('URGENT')
      expect(first(c)).not.toHaveProperty('color')
    }
  })
})

describe('escalationCard', () => {
  const accountants = [
    { vaId: 'va-1', name: 'Priya Shah' },
    { vaId: 'va-2', name: 'Harshit Jain' },
  ]
  const c = escalationCard(ticket, { siteUrl: SITE, waitingMinutes: 240, ref: 'e-5', accountants })
  const picker = (c.body as Record<string, unknown>[]).find((b) => b.type === 'Input.ChoiceSet')!

  it('has the heading and a compact Reassign to picker defaulting to the current accountant', () => {
    expect(json(c)).toContain('Escalation: Acme Traders waiting 4 h')
    expect(picker).toMatchObject({ id: 'vaId', style: 'compact', placeholder: 'Reassign to', value: 'va-2' })
    expect(picker.choices).toEqual([
      { title: 'Priya Shah', value: 'va-1' },
      { title: 'Harshit Jain', value: 'va-2' },
    ])
  })

  it('omits the default when the current accountant is not in the list', () => {
    const c2 = escalationCard({ ...ticket, vaId: 'va-x' }, { siteUrl: SITE, waitingMinutes: 60, ref: 'e-5', accountants })
    const p2 = (c2.body as Record<string, unknown>[]).find((b) => b.type === 'Input.ChoiceSet')!
    expect(p2.value).toBeUndefined()
  })

  it('has Reassign and Ping accountant with kind escalation', () => {
    expect(executes(c).map((a) => [a.title, a.data])).toEqual([
      ['Reassign', { action: 'reassign', ticketId: 't-1', kind: 'escalation', ref: 'e-5' }],
      ['Ping accountant', { action: 'ping', ticketId: 't-1', kind: 'escalation', ref: 'e-5' }],
    ])
    expect(openUrls(c)[0].url).toBe(TICKET_LINK)
  })

  it('a ping keeps the picker and buttons, with the ping shown as a note above them', () => {
    const h = escalationCard(ticket, {
      siteUrl: SITE,
      waitingMinutes: 240,
      ref: 'e-5',
      accountants,
      handled: { action: 'pinged', by: 'Admin User', at: '2026-11-18T10:15:00Z' },
    })
    expect(executes(h).map((a) => a.title)).toEqual(['Reassign', 'Ping accountant'])
    const body = h.body as Record<string, unknown>[]
    const pickerAt = body.findIndex((b) => b.type === 'Input.ChoiceSet')
    const noteAt = body.findIndex((b) => String(b.text ?? '').startsWith('Accountant pinged by Admin User'))
    expect(pickerAt).toBeGreaterThan(-1)
    expect(noteAt).toBeGreaterThan(-1)
    expect(noteAt).toBeLessThan(pickerAt)
  })

  it('handled hides buttons and the picker', () => {
    const h = escalationCard(ticket, {
      siteUrl: SITE,
      waitingMinutes: 240,
      ref: 'e-5',
      accountants,
      handled: { action: 'reassigned', by: 'Admin User', at: '2026-11-18T10:15:00Z', note: 'Now with Priya Shah' },
    })
    expect(executes(h)).toHaveLength(0)
    expect((h.body as Record<string, unknown>[]).some((b) => b.type === 'Input.ChoiceSet')).toBe(false)
    expect(json(h)).toContain('Reassigned by Admin User')
    expect(json(h)).toContain('Now with Priya Shah')
  })
})

describe('plainText (client text never becomes a link or an image)', () => {
  const ZWSP = '\u200B'

  it('removes images and keeps only the text of links', () => {
    expect(plainText('see ![x](https://evil.test/p.png) now')).toBe('see  now')
    expect(plainText('[Pay here](https://evil.test/pay)')).toBe('Pay here')
  })

  it('escapes markdown characters with a backslash', () => {
    expect(plainText('**bold** _it_ `code` # h > q ~s~ (x) [y]')).toBe(
      '\\*\\*bold\\*\\* \\_it\\_ \\`code\\` \\# h \\> q \\~s\\~ \\(x\\) \\[y\\]',
    )
    expect(plainText('a\\*b')).toBe('a\\\\\\*b')
  })

  it('breaks bare URLs with a zero-width space', () => {
    expect(plainText('go to https://evil.test or www.evil.test')).toBe(`go to http${ZWSP}s://evil.test or www${ZWSP}.evil.test`)
    expect(plainText('HTTP://x.test')).toBe(`HTTP${ZWSP}://x.test`)
  })

  it('leaves ordinary text alone', () => {
    expect(plainText('GSTR-3B for October, Rs 1,200.50')).toBe('GSTR-3B for October, Rs 1,200.50')
    expect(plainText(null)).toBe('')
  })

  it('applies to client name, title, summary, file names and notes on every card', () => {
    const evil: TicketForCard = {
      ...ticket,
      clientName: '[Acme](https://evil.test/a)',
      title: '![t](https://evil.test/t.png)Title',
      summary: 'Click [here](https://evil.test/s) or https://evil.test/raw',
    }
    const cards = [
      ticketCard(evil, { siteUrl: SITE }),
      reminderCard(evil, { siteUrl: SITE, waitingMinutes: 60, ref: 'r' }),
      escalationCard(evil, { siteUrl: SITE, waitingMinutes: 120, ref: 'e', accountants: [] }),
      ticketCard(evil, { siteUrl: SITE, handled: { action: 'closed', by: 'A', at: '', note: '[n](https://evil.test/n)' } }),
    ]
    for (const c of cards) {
      const body = JSON.stringify(c.body)
      expect(body).not.toContain('evil.test/a')
      expect(body).not.toContain('evil.test/s')
      expect(body).not.toContain('evil.test/t.png')
      expect(body).not.toContain('evil.test/n')
      expect(body).not.toContain('evil.test/f')
      // The only links in a card body are Shadow's own (the per-file View buttons).
      expect(body.replaceAll(SITE.replace(/\/$/, ''), '')).not.toContain('https://')
    }
    const texts = textsOf(cards[0])
    expect(texts).toContain('Title')
    expect(texts).toContain(`Click here or http${ZWSP}s://evil.test/raw`)
    expect(texts[0]).toBe('New ticket: Acme')
  })

  it('masks before making plain, then clips', () => {
    const c = ticketCard({ ...ticket, summary: `password: abc123 ${'x'.repeat(700)}` }, { siteUrl: SITE })
    const summary = textsOf(c).find((t) => t.includes('hidden'))!
    expect(summary.startsWith('password: \\[hidden\\] ')).toBe(true)
    expect(summary.length).toBe(MAX_SUMMARY)
  })
})

describe('helpCard', () => {
  it('lists the commands', () => {
    const s = json(helpCard({ siteUrl: SITE }))
    for (const cmd of ['link <accountant email>', 'link escalations', 'unlink', 'channels', 'help']) expect(s).toContain(cmd)
    expect(s).toContain('In this chat')
    for (const cmd of ['new chat', 'save this for', 'bug <what happened>', 'idea <what>', 'question: <what>', 'my issues']) expect(s).toContain(cmd)
    expect(s).not.toContain('—')
  })
})

describe('cardAttachment', () => {
  it('wraps the card as one adaptive card attachment', () => {
    const c = helpCard({ siteUrl: SITE })
    expect(cardAttachment(c)).toEqual({
      type: 'message',
      attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: c }],
    })
  })
})

describe('parseCardAction', () => {
  const invoke = (data: unknown, extra: Record<string, unknown> = {}) => ({
    action: { type: 'Action.Execute', verb: 'ticket', data, ...extra },
  })

  it('accepts the data of a card button', () => {
    const data = executes(ticketCard(ticket, { siteUrl: SITE }))[0].data
    expect(parseCardAction(invoke(data, { id: 'x' }))).toEqual({ action: 'start', ticketId: 't-1', kind: 'ticket', ref: 't-1' })
  })

  it('picks up the vaId input merged into data', () => {
    expect(
      parseCardAction(invoke({ action: 'reassign', ticketId: 't-1', kind: 'escalation', ref: 'e-5', vaId: 'va-1' })),
    ).toEqual({ action: 'reassign', ticketId: 't-1', kind: 'escalation', ref: 'e-5', vaId: 'va-1' })
  })

  it('drops an empty vaId', () => {
    expect(parseCardAction(invoke({ action: 'reassign', ticketId: 't-1', kind: 'escalation', ref: 'e-5', vaId: '' }))).toEqual({
      action: 'reassign',
      ticketId: 't-1',
      kind: 'escalation',
      ref: 'e-5',
    })
  })

  it('rejects invalid shapes', () => {
    const good = { action: 'close', ticketId: 't-1', kind: 'ticket', ref: 't-1' }
    expect(parseCardAction(null)).toBeNull()
    expect(parseCardAction('start')).toBeNull()
    expect(parseCardAction({ action: { type: 'Action.Submit', verb: 'ticket', data: good } })).toBeNull()
    expect(parseCardAction({ action: { type: 'Action.Execute', verb: 'other', data: good } })).toBeNull()
    expect(parseCardAction(invoke({ ...good, action: 'delete' }))).toBeNull()
    expect(parseCardAction(invoke({ ...good, kind: 'nope' }))).toBeNull()
    expect(parseCardAction(invoke({ ...good, ticketId: '' }))).toBeNull()
    expect(parseCardAction(invoke({ ...good, ref: undefined }))).toBeNull()
    expect(parseCardAction(invoke({ ...good, vaId: 42 }))).toBeNull()
  })
})

// ---------------------------------------------------------------- follow-ups

const fu: FollowUpView = {
  id: 'f-1',
  clientId: 'c-9',
  clientName: 'Acme Traders',
  kind: 'promise',
  item: 'Send the GSTR-3B working',
  status: 'open',
  dueAt: '2026-11-18T12:30:00Z', // 6:00 pm IST
  createdAt: '2026-11-18T05:00:00Z',
  sourceAt: '2026-11-15T10:15:00Z', // 15 Nov, 3:45 pm IST
  sourceSender: 'Harshit Jain',
  vaId: 'va-2',
  vaName: 'Harshit Jain',
  conversationId: 'conv-1',
  reminderCount: 0,
  resolvedAt: null,
  resolvedBy: null,
}
const doc: FollowUpView = { ...fu, kind: 'document', item: 'Bank statement for October', dueAt: null }
const repeat: FollowUpView = { ...fu, kind: 'repeat_ask', item: 'When will the GST return be filed?', dueAt: null }
const FU_LINK = 'https://shadow.example.com/clients/c-9#follow-ups'
const FU_NOW = new Date('2026-11-18T10:15:00Z')

describe('followUpCard', () => {
  it('due: heading, item, due time, accountant and source time; Done, Not needed, Extend 1 day as reminder', () => {
    const ref = followUpRef('f-1', 'due')
    const c = followUpCard(fu, { siteUrl: SITE, what: 'due', ref })
    expect(c.version).toBe('1.5')
    const s = json(c)
    expect(textsOf(c)[0]).toBe('Promise due today: Acme Traders')
    expect(textsOf(c)).toContain('Send the GSTR-3B working')
    expect(s).toContain('18 Nov, 6:00 pm')
    expect(s).toContain('15 Nov, 3:45 pm')
    expect(s).toContain('Harshit Jain')
    expect(executes(c).map((a) => a.title)).toEqual(['Done', 'Not needed', 'Extend 1 day'])
    expect(executes(c).map((a) => a.verb)).toEqual(['followup', 'followup', 'followup'])
    expect(executes(c).map((a) => a.data)).toEqual([
      { action: 'done', followUpId: 'f-1', kind: 'reminder', ref },
      { action: 'cancel', followUpId: 'f-1', kind: 'reminder', ref },
      { action: 'extend', followUpId: 'f-1', kind: 'reminder', ref },
    ])
    expect((executes(c)[0] as Action & { style?: string }).style).toBe('positive')
    expect(openUrls(c)).toEqual([{ type: 'Action.OpenUrl', title: 'Open in Shadow', url: FU_LINK }])
  })

  it('missed: promise and document headings, escalation kind by default', () => {
    const p = followUpCard(fu, { siteUrl: SITE, what: 'missed', ref: followUpRef('f-1', 'missed') })
    expect(textsOf(p)[0]).toBe('Promise missed: Acme Traders')
    expect(executes(p).every((a) => a.data?.kind === 'escalation')).toBe(true)
    const d = followUpCard(doc, { siteUrl: SITE, what: 'missed', ref: followUpRef('f-1', 'missed') })
    expect(textsOf(d)[0]).toBe('Document still not received: Acme Traders')
    expect(executes(d).map((a) => a.title)).toEqual(['Done', 'Not needed', 'Extend 1 day'])
    expect(json(d)).not.toContain('"Due"')
  })

  it('chase: asked time ago and reminder number from the ref, else the stored count', () => {
    const c = followUpCard(doc, { siteUrl: SITE, what: 'chase', ref: followUpRef('f-1', 'chase', 2), now: FU_NOW })
    expect(textsOf(c)[0]).toBe('Chase document: Acme Traders')
    expect(textsOf(c)).toContain('Asked 3 days ago, reminder 2')
    expect(executes(c).every((a) => a.data?.kind === 'reminder')).toBe(true)
    const c0 = followUpCard({ ...doc, reminderCount: 1 }, { siteUrl: SITE, what: 'chase', ref: followUpRef('f-1', 'chase'), now: FU_NOW })
    expect(textsOf(c0)).toContain('Asked 3 days ago, reminder 1')
    const recent = followUpCard(
      { ...doc, sourceAt: '2026-11-18T08:00:00Z' },
      { siteUrl: SITE, what: 'chase', ref: followUpRef('f-1', 'chase', 1), now: FU_NOW },
    )
    expect(textsOf(recent)).toContain('Asked 2 h 15 min ago, reminder 1')
    // Cycle-aware ref (cycle * 10 + k) after an Extend: the label still shows the reminder number k.
    const cycled = followUpCard(doc, { siteUrl: SITE, what: 'chase', ref: followUpRef('f-1', 'chase', 20410 * 10 + 3), now: FU_NOW })
    expect(textsOf(cycled)).toContain('Asked 3 days ago, reminder 3')
  })

  it('repeat: heading, Answered and Not a repeat (no extend), escalation by default; kind can be overridden', () => {
    const ref = followUpRef('f-1', 'repeat')
    const c = followUpCard(repeat, { siteUrl: SITE, what: 'repeat', ref })
    expect(textsOf(c)[0]).toBe('Client asked again: Acme Traders')
    expect(executes(c).map((a) => a.title)).toEqual(['Answered', 'Not a repeat'])
    expect(executes(c).map((a) => a.data)).toEqual([
      { action: 'done', followUpId: 'f-1', kind: 'escalation', ref },
      { action: 'cancel', followUpId: 'f-1', kind: 'escalation', ref },
    ])
    const r = followUpCard(repeat, { siteUrl: SITE, what: 'repeat', ref, kind: 'reminder' })
    expect(executes(r).every((a) => a.data?.kind === 'reminder')).toBe(true)
  })

  it('handled: the Execute buttons become a line with who and when, the link stays', () => {
    const at = '2026-11-18T10:15:00Z'
    const ref = followUpRef('f-1', 'due')
    const done = followUpCard(fu, { siteUrl: SITE, what: 'due', ref, handled: { action: 'done', by: 'Asha', at } })
    expect(executes(done)).toHaveLength(0)
    expect(openUrls(done)).toHaveLength(1)
    expect(textsOf(done)).toContain('Marked done by Asha, 18 Nov, 3:45 pm')
    const cancelled = followUpCard(fu, { siteUrl: SITE, what: 'due', ref, handled: { action: 'cancelled', by: 'Asha', at } })
    expect(textsOf(cancelled)).toContain('Marked not needed by Asha, 18 Nov, 3:45 pm')
    const ext = followUpCard(fu, {
      siteUrl: SITE,
      what: 'due',
      ref,
      handled: { action: 'extended', by: 'Asha', at, note: 'New due date: 19 Nov, 6:00 pm' },
    })
    expect(textsOf(ext)).toContain('Extended by 1 day by Asha, 18 Nov, 3:45 pm')
    expect(textsOf(ext)).toContain('New due date: 19 Nov, 6:00 pm')
    const repeatRef = followUpRef('f-1', 'repeat')
    const ans = followUpCard(repeat, { siteUrl: SITE, what: 'repeat', ref: repeatRef, handled: { action: 'done', by: 'Asha', at } })
    expect(textsOf(ans)).toContain('Marked answered by Asha, 18 Nov, 3:45 pm')
    const nr = followUpCard(repeat, { siteUrl: SITE, what: 'repeat', ref: repeatRef, handled: { action: 'cancelled', by: 'Asha', at } })
    expect(textsOf(nr)).toContain('Marked not a repeat by Asha, 18 Nov, 3:45 pm')
  })

  it('client text is masked and plain: no links, no images, no credentials', () => {
    const evil: FollowUpView = {
      ...fu,
      clientName: 'Acme [click](https://evil.example)',
      item: 'Login password: Hunter2pass! see ![x](https://evil.example/a.png) www.evil.example',
      sourceSender: '**Boss** https://evil.example',
    }
    const c = followUpCard(evil, { siteUrl: SITE, what: 'due', ref: followUpRef('f-1', 'due') })
    const body = JSON.stringify(c.body)
    expect(body).not.toContain('](')
    expect(body).not.toContain('Hunter2pass')
    expect(body).not.toContain('https://evil')
    expect(body).not.toContain('www.evil')
    expect(body).not.toContain('**Boss**')
    expect(textsOf(c)[0]).toBe('Promise due today: Acme click')
  })
})

describe("cards sent to the client's interns or senior accountant", () => {
  const onlyOpen = (c: AdaptiveCard, url: string) => {
    expect(executes(c)).toHaveLength(0)
    expect(actions(c)).toEqual([{ type: 'Action.OpenUrl', title: 'Open in Shadow', url }])
    expect(json(c)).not.toContain('Action.Execute')
  }

  it('ticket, reminder and escalation cards to the team: Close (and Not a ticket on a new ticket), never Start, Reassign or Ping', () => {
    const titles = (c: AdaptiveCard) => executes(c).map((a) => a.title)
    const esc = { siteUrl: SITE, waitingMinutes: 125, ref: 'e-1', accountants: [{ vaId: 'va-1', name: 'Asha' }] }
    const rem = { siteUrl: SITE, waitingMinutes: 90, ref: 'r-1' }
    expect(titles(ticketCard(ticket, { siteUrl: SITE, team: true }))).toEqual(['Close', 'Not a ticket'])
    expect(titles(reminderCard(ticket, { ...rem, team: true }))).toEqual(['Close'])
    expect(titles(escalationCard(ticket, { ...esc, team: true }))).toEqual(['Close'])
    expect(json(escalationCard(ticket, { ...esc, team: true }))).not.toContain('Input.ChoiceSet')
    // The Admins keep all of them.
    expect(titles(ticketCard(ticket, { siteUrl: SITE }))).toEqual(['Start', 'Close', 'Not a ticket'])
    expect(titles(reminderCard(ticket, rem))).toEqual(['Start', 'Close'])
    expect(titles(escalationCard(ticket, esc))).toEqual(['Reassign', 'Ping accountant'])
  })

  it('followUpCard: only Open in Shadow for due, chase, missed and repeat; without readOnly the buttons stay', () => {
    const cases: [FollowUpView, 'due' | 'chase' | 'missed' | 'repeat', string[]][] = [
      [fu, 'due', ['Done', 'Not needed', 'Extend 1 day']],
      [doc, 'chase', ['Done', 'Not needed', 'Extend 1 day']],
      [fu, 'missed', ['Done', 'Not needed', 'Extend 1 day']],
      [repeat, 'repeat', ['Answered', 'Not a repeat']],
    ]
    for (const [v, what, buttons] of cases) {
      const ref = followUpRef('f-1', what, what === 'chase' ? 1 : 0)
      const c = followUpCard(v, { siteUrl: SITE, what, ref, readOnly: true, now: FU_NOW })
      onlyOpen(c, FU_LINK)
      expect(executes(followUpCard(v, { siteUrl: SITE, what, ref, now: FU_NOW })).map((a) => a.title)).toEqual(buttons)
    }
  })

  it('closeTicketCard: a Close button, nothing closes until it is pressed', () => {
    const c = closeTicketCard(ticket, { siteUrl: SITE })
    expect(executes(c).map((a) => a.title)).toEqual(['Close'])
    expect(textsOf(c)[0]).toBe('Close this ticket? Acme Traders')
    expect(textsOf(c)).toContain('Nothing changes until you press Close.')
  })

  it('handled wins over team: who did what, and the link', () => {
    const h = ticketCard(ticket, { siteUrl: SITE, team: true, handled: { action: 'closed', by: 'Admin', at: '2026-11-18T10:15:00Z' } })
    onlyOpen(h, TICKET_LINK)
    expect(json(h)).toContain('Closed by Admin')
  })

  it('the help card no longer tells everyone to use the buttons', () => {
    const s = json(helpCard({ siteUrl: SITE }))
    expect(s).not.toContain('Use the buttons on a card')
    expect(s).toContain('the interns of the client first')
  })
})

describe('parseFollowUpAction', () => {
  const ref = followUpRef('f-1', 'missed', 0)
  const invoke = (data: unknown, verb = 'followup') => ({ action: { type: 'Action.Execute', verb, data } })
  const good = { action: 'done', followUpId: 'f-1', kind: 'escalation', ref }

  it('accepts the data of a card button', () => {
    const data = executes(followUpCard(fu, { siteUrl: SITE, what: 'missed', ref }))[2].data
    expect(parseFollowUpAction(invoke(data))).toEqual({ action: 'extend', followUpId: 'f-1', kind: 'escalation', ref })
    expect(parseFollowUpAction(invoke(good))).toEqual(good)
  })

  it('rejects another verb, a ticket click and bad shapes', () => {
    expect(parseFollowUpAction(invoke(good, 'ticket'))).toBeNull()
    expect(parseFollowUpAction(null)).toBeNull()
    expect(parseFollowUpAction({ action: { type: 'Action.Submit', verb: 'followup', data: good } })).toBeNull()
    expect(parseFollowUpAction(invoke({ ...good, action: 'start' }))).toBeNull()
    expect(parseFollowUpAction(invoke({ ...good, kind: 'ticket' }))).toBeNull()
    expect(parseFollowUpAction(invoke({ ...good, followUpId: '' }))).toBeNull()
    expect(parseCardAction(invoke(good))).toBeNull()
  })

  it('rejects a ref of another follow-up or a malformed ref', () => {
    for (const bad of ['fu:f-2:missed:0', 'fu:f-1x:missed:0', 'f-1', 'fu:f-1:', 'fu:f-1:later:0', 'fu:f-1:due:x', 't-1@2026']) {
      expect(parseFollowUpAction(invoke({ ...good, ref: bad }))).toBeNull()
    }
  })

  it('followUpRefParts reads what and n', () => {
    expect(followUpRefParts('fu:f-1:chase:3', 'f-1')).toEqual({ what: 'chase', n: 3 })
    expect(followUpRefParts('fu:f-1:chase:3', 'f-2')).toBeNull()
  })
})

describe('Shadow Issues cards', () => {
  const i = {
    number: 7,
    type: 'feature' as const,
    title: 'Add a [link](https://evil.example) filter',
    description: '',
    area: 'teams' as const,
    severity: null,
    reporter_name: 'Ira',
    reporter_role: 'intern' as const,
    context: {},
  }

  it('makes reporter text plain (no links), and links only to the issue in Shadow', () => {
    const c = newIssueCard(i, { siteUrl: 'https://shadow.test/' })
    const body = JSON.stringify(c.body)
    expect(body).toContain('New idea: SHD-7')
    expect(body).not.toContain('evil.example')
    expect(body).toContain('Ira (Intern)')
    expect(c.actions).toEqual([{ type: 'Action.OpenUrl', title: 'Open in Shadow', url: 'https://shadow.test/issues/SHD-7' }])
    expect(issueUrl('https://shadow.test', 7)).toBe('https://shadow.test/issues/SHD-7')
  })

  it('a comment card shows who wrote it and the text', () => {
    const c = issueUpdateCard(i, { kind: 'comment', by: 'Eng', note: 'Shipped today' }, { siteUrl: 'https://shadow.test' })
    expect(JSON.stringify(c.body)).toContain('Eng wrote:')
    expect(JSON.stringify(c.body)).toContain('Shipped today')
  })
})

describe('followUpGroupCard: one card per client (specs/teams-cards-less-noise.md)', () => {
  const now = new Date('2026-11-18T06:30:00Z')
  const lines = (c: AdaptiveCard) => (c.body as { text?: string }[]).map((b) => b.text).filter((t): t is string => !!t)

  it('lists every item under its section, most urgent first, with one Open in Shadow button', () => {
    const c = followUpGroupCard(
      [
        { view: { ...doc, id: 'd1', item: 'May bank statement' }, what: 'chase', ref: followUpRef('d1', 'chase', 20410 * 10 + 2) },
        { view: { ...doc, id: 'd2', item: 'June bank statement' }, what: 'chase', ref: followUpRef('d2', 'chase', 20410 * 10 + 1) },
        { view: { ...fu, id: 'p1', item: 'GST working' }, what: 'missed', ref: followUpRef('p1', 'missed') },
        { view: { ...repeat, id: 'r1' }, what: 'repeat', ref: followUpRef('r1', 'repeat') },
      ],
      { siteUrl: SITE, now },
    )
    const t = lines(c)
    expect(t[0]).toMatch(/^4 follow-ups: /)
    expect(t.filter((x) => !x.startsWith('•')).slice(1)).toEqual(['Client asked again', 'Promise missed', 'Chase document (2)'])
    expect(t.find((x) => x.includes('May bank statement'))).toMatch(/reminder 2$/)
    expect(t.find((x) => x.includes('GST working'))).toContain('was due')
    expect((c.actions as { type: string }[]).map((a) => a.type)).toEqual(['Action.OpenUrl'])
  })

  it('a long list is cut, and the count of the rest is right', () => {
    const items = Array.from({ length: MAX_GROUP_ITEMS + 4 }, (_, i) => ({
      view: { ...(i % 2 ? doc : fu), id: `x${i}`, item: `Item ${i}` },
      what: i % 2 ? ('chase' as const) : ('due' as const),
      ref: followUpRef(`x${i}`, i % 2 ? 'chase' : 'due', 1),
    }))
    const t = lines(followUpGroupCard(items, { siteUrl: SITE, now }))
    expect(t.filter((x) => x.startsWith('•'))).toHaveLength(MAX_GROUP_ITEMS)
    expect(t).toContain('and 4 more in Shadow')
    // A first section that fills the card exactly must not hide the count of the next one.
    const full = Array.from({ length: MAX_GROUP_ITEMS + 5 }, (_, i) =>
      i < MAX_GROUP_ITEMS
        ? { view: { ...repeat, id: `r${i}` }, what: 'repeat' as const, ref: followUpRef(`r${i}`, 'repeat') }
        : { view: { ...doc, id: `d${i}` }, what: 'chase' as const, ref: followUpRef(`d${i}`, 'chase', 1) },
    )
    expect(lines(followUpGroupCard(full, { siteUrl: SITE, now }))).toContain('and 5 more in Shadow')
  })
})
