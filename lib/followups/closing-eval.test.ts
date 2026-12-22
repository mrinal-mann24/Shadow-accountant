import { describe, expect, it, vi } from 'vitest'
import { CLOSING_CASES, DUPLICATE_CASES, NOTES_CASES, simulateClose } from './closing-cases'
import { CONFIRM_RESOLVED_BY, RULE_MAX_AGE_MS, planConfirmation } from './confirm'
import { normaliseItem, sameItem } from './dedupe'
import { isBareConfirmation, isClientConfirmation, isDeliveryConfirmation, isRuleConfirmation, looksLikeMeetingNotes } from './prefilter'
import { buildDeliveryPrompt, buildTeamPrompt, MEETING_NOTES_NOTE, TEAM_SENT_NOTE } from './prompt'

// Deterministic eval for closing follow-ups (specs/followups-closing.md): no model. The model is a spy that closes
// nothing, so what closes here is the rule alone; the live model is scored by scripts/followups-closing-eval.ts.

const never = () => vi.fn(async () => ({ delivered_ids: [] as string[] }))

describe('closing eval: routing and the rule (no model)', () => {
  it.each(CLOSING_CASES.map((c) => [c.id, c] as const))('%s', async (_id, c) => {
    const ai = { delivered: never() }
    const run = await simulateClose(c, ai)
    expect(run.path).toBe(c.path)
    if (c.path === 'rule') {
      expect(run.ruleIds).toEqual(c.closes)
      expect(ai.delivered).not.toHaveBeenCalled()
    } else {
      expect(run.ruleIds).toEqual([])
    }
    // Nothing closes without the model except by the rule.
    expect(run.closed).toEqual([...run.ruleIds].sort())
    // Every item that must close is shown to the model (or closed by the rule): the routing cannot lose it.
    const shown = new Set([...run.ruleIds, ...run.calls.flatMap((x) => x.open.map((o) => o.id))])
    for (const id of c.closes) expect(shown.has(id)).toBe(true)
    // A confirmation sent to the model carries the request it answers.
    if (c.path === 'ai') {
      expect(run.calls[0].evidence.context?.length).toBeGreaterThan(0)
      expect(run.calls[0].evidence.from).toBe('client')
    }
    if (c.path === 'none') expect(ai.delivered).not.toHaveBeenCalled()
  })

  it('summary: no still-open case is closed by the rule', async () => {
    let rule = 0
    let model = 0
    for (const c of CLOSING_CASES) {
      const run = await simulateClose(c, { delivered: never() })
      if (c.group === 'still_open') expect(run.ruleIds).toEqual([])
      if (run.path === 'rule') rule++
      if (run.path === 'ai') model++
    }
    expect(CLOSING_CASES.length).toBeGreaterThanOrEqual(31)
    expect(rule).toBe(3)
    expect(model).toBe(8)
  })

  it('the client file reply carries the request; an old request does not', async () => {
    const zip = await simulateClose(CLOSING_CASES.find((c) => c.id === 'c09-tally-zip-reply')!, { delivered: never() })
    expect(zip.calls[0].evidence).toMatchObject({ kind: 'file', context: [expect.objectContaining({ message_id: 't1' })] })
    const img = await simulateClose(CLOSING_CASES.find((c) => c.id === 'n10-generic-image-no-request')!, { delivered: never() })
    expect(img.calls[0].evidence.context).toBeUndefined()
  })

  it('our delivery carries the promise it follows; a bare photo only when an image was promised', async () => {
    const call = async (id: string) => (await simulateClose(CLOSING_CASES.find((c) => c.id === id)!, { delivered: never() })).calls[0]
    const zip = await call('c42-backup-numeric-zip')
    expect(zip.evidence).toMatchObject({ from: 'team_sent' })
    expect(zip.evidence.context?.[0].message_id).toBe('t1') // the latest promise before the file
    expect(buildDeliveryPrompt(zip.evidence, zip.open)).toContain(TEAM_SENT_NOTE)
    const photo = await call('n45-bare-image-is-not-work')
    expect(photo.evidence.context).toBeUndefined()
    expect(buildDeliveryPrompt(photo.evidence, photo.open)).not.toContain(TEAM_SENT_NOTE)
    const c = CLOSING_CASES.find((x) => x.id === 'n45-bare-image-is-not-work')!
    // File names with spaces are bare photos too, and an old image promise out of the recent chat does not open the gate.
    const named = await simulateClose({ ...c, evidence: { kind: 'file', from: 'team', name: 'WhatsApp Image 2026-12-22 at 10.30.jpeg', at: c.evidence.at } }, { delivered: never() })
    expect(named.calls[0].evidence.context).toBeUndefined()
    const old = { ...c.open[0], id: 'p-old', item: 'Share the screenshot', source: 'long-ago' }
    const mixed = await simulateClose({ ...c, open: [old, c.open[0]] }, { delivered: never() })
    expect(mixed.calls[0].evidence.context).toBeUndefined()
    const qr = await simulateClose({ ...c, open: [{ ...c.open[0], item: 'Share payment QR code' }] }, { delivered: never() })
    expect(qr.calls[0].evidence.from).toBe('team_sent')
  })

  it('a stale request (older than 7 days) goes to the model, not the rule', () => {
    const at = Date.parse('2026-12-20T10:00:00Z')
    const sourceMs = at - RULE_MAX_AGE_MS - 60_000
    const entry = { id: 'd1', kind: 'document' as const, conversationId: 'k', sourceMessageId: 't1', sourceMs }
    const context = [{ message_id: 't1', direction: 'outgoing' as const, message_timestamp: new Date(sourceMs).toISOString() }]
    const plan = planConfirmation({ body: 'Done', conversationId: 'k', atMs: at, entries: [entry], context })
    expect(plan).toMatchObject({ path: 'ai', ids: ['d1'], requestId: 't1' })
  })

  describe('same conversation: the rule needs the request in the context and as our last message', () => {
    const at = Date.parse('2026-12-09T10:00:00Z')
    const doc = { id: 'd1', kind: 'document' as const, conversationId: 'k', sourceMessageId: 't1', sourceMs: at - 5 * 86_400_000 }
    const team = (id: string, hoursBefore: number) => ({
      message_id: id,
      direction: 'outgoing' as const,
      message_timestamp: new Date(at - hoursBefore * 3_600_000).toISOString(),
    })
    const plan = (context: ReturnType<typeof team>[], body = 'Done') =>
      planConfirmation({ body, conversationId: 'k', atMs: at, entries: [doc], context })

    it('"Done" right after the request closes by the rule', () => {
      expect(plan([team('t1', 120)])).toMatchObject({ path: 'rule', ids: ['d1'] })
    })
    it('"Done" after a later team message in the same thread (a payment ask) goes to the model', () => {
      expect(plan([team('t1', 120), team('t2', 1)])).toMatchObject({ path: 'ai', ids: ['d1'], requestId: 't1' })
    })
    it('"Done" with the request out of the context goes to the model with what is there', () => {
      expect(plan([team('t9', 2)])).toMatchObject({ path: 'ai', ids: ['d1'], requestId: null })
    })
    it('with no context at all nothing is decided (no rule, no model call)', () => {
      expect(plan([])).toEqual({ path: 'none' })
    })
  })

  describe('receipt words never close a document request', () => {
    const at = Date.parse('2026-12-09T10:00:00Z')
    const context = [{ message_id: 't1', direction: 'outgoing' as const, message_timestamp: '2026-12-09T09:00:00Z' }]
    const doc = { id: 'd1', kind: 'document' as const, conversationId: 'k', sourceMessageId: 't1', sourceMs: at - 3_600_000 }
    const promise = { ...doc, id: 'p1', kind: 'promise' as const }

    it.each(['Got it', 'Received', 'Received sir', 'ok got it', 'Got it sir 👍', 'Recd', 'mil gaya'])('%j after a document request: nothing', (body) => {
      expect(planConfirmation({ body, conversationId: 'k', atMs: at, entries: [doc], context })).toEqual({ path: 'none' })
      expect(planConfirmation({ body, conversationId: null, atMs: at, entries: [{ ...doc, conversationId: null }], context })).toEqual({ path: 'none' })
    })
    it('"Received, thanks" after our promised file goes to the model for the promise only', () => {
      expect(planConfirmation({ body: 'Received, thanks', conversationId: 'k', atMs: at, entries: [doc, promise], context })).toMatchObject({
        path: 'ai',
        ids: ['p1'],
      })
    })
    it('"Got it, done" is a delivery, but mixed with a receipt word it goes to the model, not the rule', () => {
      expect(planConfirmation({ body: 'Got it, done', conversationId: 'k', atMs: at, entries: [doc], context })).toMatchObject({ path: 'ai', ids: ['d1'] })
    })
    it('soft delivery words ("Submitted", "Updated", "On drive") go to the model, never the rule', () => {
      for (const body of ['Submitted', 'Updated', 'On drive', 'Forwarded sir', 'Completed']) {
        expect(planConfirmation({ body, conversationId: 'k', atMs: at, entries: [doc], context })).toMatchObject({ path: 'ai', ids: ['d1'] })
      }
    })
  })

  it('via the last request, the rule needs it to be our last message before the confirmation', () => {
    const at = Date.parse('2026-12-04T10:00:00Z')
    const entry = { id: 'd1', kind: 'document' as const, conversationId: null, sourceMessageId: 't1', sourceMs: at - 3_600_000 }
    const context = [
      { message_id: 't1', direction: 'outgoing' as const, message_timestamp: '2026-12-04T09:00:00Z' },
      { message_id: 't2', direction: 'outgoing' as const, message_timestamp: '2026-12-04T09:30:00Z' },
    ]
    expect(planConfirmation({ body: 'Done', conversationId: null, atMs: at, entries: [entry], context })).toMatchObject({ path: 'ai' })
    expect(planConfirmation({ body: 'Done', conversationId: null, atMs: at, entries: [entry], context: context.slice(0, 1) })).toMatchObject({
      path: 'rule',
      ids: ['d1'],
    })
  })

  it('resolved_by marks closes on a client confirmation', () => {
    expect(CONFIRM_RESOLVED_BY).toBe('ai: client confirmed')
  })
})

describe('closing eval: confirmations (prefilter)', () => {
  it.each([
    'Done', 'done sir 👍', 'Sent', 'Shared already', 'Email sent', 'already on Drive', 'Recorded', 'Uploaded on drive',
    'Received, thanks', 'Got it', 'Received sir', 'bhej diya sir', 'ho gaya', 'Sent the HDFC statement on mail',
    'The invoices are already uploaded on the drive', '[File shared: Acct_Statement.pdf] sent',
  ])('%j is a confirmation', (s) => expect(isClientConfirmation(s)).toBe(true))

  it.each([
    'Done?', 'Will send tomorrow', 'Not yet sir', 'Which statement?', 'not done', 'Pending from my side', 'Not uploaded yet',
    "Haven't sent it", 'abhi nahi hua', 'Please check, is it done', 'Ok sir', 'Thanks', 'Noted', '[File shared: report.pdf]',
    '[File shared: Shared_drive_list.xlsx]', 'Can you confirm it is received', 'Kindly share the ledger',
    'havent sent', 'havent sent it sir', 'didnt upload', 'ho gaya kya', 'kaam ho gaya kya', 'Received nothing',
    'maybe sent', 'shayad bhej diya', 'not yet sent', 'abhi nahi bheja', 'dont have it, sent nothing',
  ])('%j is not', (s) => expect(isClientConfirmation(s)).toBe(false))

  it.each(['Done', 'Sent sir', 'Shared already', 'Already on drive sir', 'bhej diya', 'ho gaya', 'Recorded', 'de diya'])(
    '%j may close by the rule',
    (s) => expect(isRuleConfirmation(s)).toBe(true),
  )
  it.each(['Got it', 'Received', 'Received sir', 'ok got it', 'Got it sir 👍', 'Got it, done', 'Updated', 'Submitted', 'On drive', 'Sent the HDFC statement'])(
    '%j never closes by the rule',
    (s) => expect(isRuleConfirmation(s)).toBe(false),
  )
  it.each(['Got it', 'Received', 'Received sir', 'ok got it', 'Recd', 'mil gaya'])('%j is a receipt, not a delivery', (s) => {
    expect(isClientConfirmation(s)).toBe(true)
    expect(isDeliveryConfirmation(s)).toBe(false)
  })

  it.each(['Done', 'Sent sir', 'Email sent', 'Shared already', 'already on Drive', 'Recorded', 'bhej diya', 'Uploaded in the drive'])(
    '%j is bare',
    (s) => expect(isBareConfirmation(s)).toBe(true),
  )
  it.each(['Sent the HDFC statement', 'The invoices are already uploaded on the drive', 'Purchase invoices recorded', 'Done?'])(
    '%j is not bare',
    (s) => expect(isBareConfirmation(s)).toBe(false),
  )
})

describe('closing eval: duplicates', () => {
  it.each(DUPLICATE_CASES.map((c) => [c.id, c] as const))('%s', (_id, c) => {
    expect(sameItem(c.a, c.b, { sameConversation: c.sameConversation, subset: c.kind === 'document' })).toBe(c.same)
    expect(sameItem(c.b, c.a, { sameConversation: c.sameConversation, subset: c.kind === 'document' })).toBe(c.same)
  })

  it('normalises plurals, months, ordinals and short forms', () => {
    expect(normaliseItem('HDFC Statements 23rd-30th November')).toBe('hdfc statement 23 30 nov')
    expect(normaliseItem('Purchase bills uploaded to Drive')).toBe('purchase invoice')
    expect(normaliseItem('CC stmt Oct')).toBe('credit card statement oct')
    expect(normaliseItem('Salaries for September')).toBe('salary sep')
  })

  it('the lower threshold applies only inside one conversation', () => {
    // 4 of 7 words in common (0.57): same in one conversation, different across conversations.
    const a = 'Amount and quantity breakup for all invoices in lot'
    const b = 'Lot bifurcation of invoices by amount and quantity and rate'
    expect(sameItem(a, b, { sameConversation: true })).toBe(true)
    expect(sameItem(a, b)).toBe(false)
  })
})

describe('closing eval: meeting notes', () => {
  it.each(NOTES_CASES.map((c) => [c.id, c] as const))('%s', (_id, c) => expect(looksLikeMeetingNotes(c.body)).toBe(c.notes))

  it('the team prompt carries the meeting-notes note only when asked', () => {
    const msg = { message_id: 'm1', client_id: 'c', conversation_id: null, body: 'x', direction: 'outgoing' as const, sender_name: null, message_timestamp: '2026-12-04T05:00:00Z' }
    expect(buildTeamPrompt(msg, [], '2026-12-04', { meetingNotes: true })).toContain(MEETING_NOTES_NOTE)
    expect(buildTeamPrompt(msg, [], '2026-12-04')).not.toContain(MEETING_NOTES_NOTE)
  })
})

describe('closing eval: delivery prompt with context', () => {
  it('renders the request before the evidence, and nothing extra without it', () => {
    const open = [{ id: 'd1', kind: 'document' as const, item: 'Tally backup file', created_at: '2026-12-07T12:44:57Z', conversation_id: 'k' }]
    const ctx = [{ message_id: 't1', client_id: 'c', conversation_id: 'k', body: 'Can you share the tally backup?', direction: 'outgoing' as const, sender_name: 'Priya', message_timestamp: '2026-12-07T12:44:57Z' }]
    const withCtx = buildDeliveryPrompt({ kind: 'file', text: '4821 (2).zip', at: '2026-12-07T12:47:52Z', context: ctx }, open)
    expect(withCtx).toMatch(/CONTEXT[\s\S]*Can you share the tally backup\?[\s\S]*EVIDENCE/)
    expect(withCtx).not.toContain('conversation_id') // never shown to the model
    expect(buildDeliveryPrompt({ kind: 'file', text: 'x.zip', at: '2026-12-07T12:47:52Z' }, open)).not.toContain('CONTEXT')
  })
})
