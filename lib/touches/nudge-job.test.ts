import { describe, expect, it } from 'vitest'
import { approveNudge, latestApproval, removeReceived, startApprovedNudge } from './nudge-approval'
import { escalationText, nudgesMode, runNudgesJob, type ApprovalCards, type ApprovalView, type NudgesJobDeps } from './nudge-job'
import { parseNudgeLedger, serialiseNudgeLedger } from './nudge-ledger'
import { emptyNudgeLedger, type NudgeItem, type NudgeLedger } from './nudge-plan'
import type { NudgeStore, StoredNudgeLedger } from './nudge-store'
import { isAutoTouchText } from './templates'
import type { TouchSend, TouchSender } from './sender'
import type { TouchClient, TouchesStore } from './store'
import type { TouchMessage } from './types'

const A = '11111111-1111-4111-8111-111111111111'
const ist = (ymd: string, hm: string) => new Date(`${ymd}T${hm}:00+05:30`)
const isoIst = (ymd: string, hm: string) => ist(ymd, hm).toISOString()
const NOW = ist('2026-12-03', '11:30') // Thursday, office hours
const FROM = isoIst('2026-12-01', '00:00')

const client: TouchClient = { clientId: A, clientName: 'Nalin', vaId: 'va1', whatsappGroupId: '120363000000000001' }
const item = (id: string, askedAt: string, text = 'Bank statement November 2026'): NudgeItem => ({ followUpId: id, clientId: A, item: text, askedAt })
const msg = (id: string, at: string, from: TouchMessage['from'], body = 'ok'): TouchMessage => ({ id, clientId: A, at, body, messageType: 'chat', from })

function fakes(init: { items: NudgeItem[]; messages?: TouchMessage[]; ledger?: NudgeLedger | string; nudgesFrom?: string | null; nudgesClientIds?: string[]; truncate?: boolean; clients?: TouchClient[] }) {
  const clients = init.clients ?? [client]
  const state = { messages: init.messages ?? [], saves: 0, row: null as { value: string; rev: string } | null }
  if (init.ledger !== undefined) state.row = { value: typeof init.ledger === 'string' ? init.ledger : serialiseNudgeLedger(init.ledger), rev: 'r0' }
  let n = 0
  const touches: TouchesStore = {
    enabled: async () => ({ clientIds: clients.map((c) => c.clientId), enabledAt: FROM, ...(init.nudgesFrom === null ? {} : { nudgesFrom: init.nudgesFrom ?? FROM }), ...(init.nudgesClientIds ? { nudgesClientIds: init.nudgesClientIds } : {}) }),
    clients: async (ids) => clients.filter((c) => ids.includes(c.clientId)),
    messages: async (ids, since, o) => {
      if (init.truncate) o?.warn?.('too many')
      return state.messages.filter((m) => ids.includes(m.clientId) && m.at >= since)
    },
    ledger: async () => {
      throw new Error('not used')
    },
    saveLedger: async () => {
      throw new Error('not used')
    },
    officeNumber: async () => '919800000000',
  }
  const store: NudgeStore = {
    items: async () => init.items,
    ledger: async (): Promise<StoredNudgeLedger> => {
      if (!state.row) return { ledger: emptyNudgeLedger(), rev: null, exists: false, readable: true }
      const { ledger, readable } = parseNudgeLedger(state.row.value)
      return { ledger, rev: state.row.rev, exists: true, readable }
    },
    saveLedger: async (next, prev) => {
      if ((state.row?.rev ?? null) !== prev.rev || Boolean(state.row) !== prev.exists) return null
      state.row = { value: serialiseNudgeLedger(next), rev: `r${++n}` }
      state.saves++
      return { ledger: next, rev: state.row.rev, exists: true, readable: true }
    },
  }
  const current = () => parseNudgeLedger(state.row?.value ?? null).ledger
  return { touches, store, state, current, items: init.items }
}

function recorder(status: 'sent' | 'shadow' = 'shadow'): TouchSender & { calls: TouchSend[] } {
  const calls: TouchSend[] = []
  return { calls, check: () => null, send: async (t) => (calls.push(t), { status }) }
}

/** Approval cards posted to two people. */
function cardDesk(o: { reachable?: boolean; onPost?: () => void } = {}): ApprovalCards & { posts: ApprovalView[]; updates: ApprovalView[] } {
  const posts: ApprovalView[] = []
  const updates: ApprovalView[] = []
  return {
    posts,
    updates,
    check: () => null,
    post: async (v) => {
      posts.push(v)
      o.onPost?.()
      const card = (activityId: string) => ({ serviceUrl: 'https://teams.example', conversationId: `c-${activityId}`, activityId })
      return { cards: o.reachable === false ? [] : [card('m1'), card('m2')], errors: [] }
    },
    update: async (v) => (updates.push(v), []),
  }
}

const SENIOR = { email: 'senior@example.com', name: 'Senior' }
type Fakes = ReturnType<typeof fakes>
/** A person's click, saved the way the Teams and web buttons will save it. */
async function click(f: Fakes, mode: 'live' | 'shadow', now: Date, received?: string, clientId = A) {
  const stored = await f.store.ledger()
  const open = latestApproval(stored.ledger, clientId, mode)!
  const r = received ? removeReceived(stored.ledger, open.id, received, SENIOR, now) : approveNudge(stored.ledger, open.id, open.approval.rev, SENIOR, now)
  if (!r.ok) throw new Error(r.refusal)
  await f.store.saveLedger(r.ledger, stored)
}
const approvalOf = (f: Fakes, mode: 'live' | 'shadow' = 'live') => latestApproval(f.current(), A, mode)?.approval
const after = (min: number) => new Date(NOW.getTime() + min * 60_000)

const phraser: NudgesJobDeps['phraser'] = async (items) => items.map((x) => ({ key: x.key, phrase: 'the November 2026 bank statement' }))

describe('nudgesMode', () => {
  it('is off unless shadow or live', () => {
    expect(nudgesMode(undefined)).toBe('off')
    expect(nudgesMode(' Shadow ')).toBe('shadow')
    expect(nudgesMode('live')).toBe('live')
    expect(nudgesMode('yes')).toBe('off')
  })
})

describe('runNudgesJob', () => {
  it('does nothing while touches_enabled has no nudgesFrom', async () => {
    const f = fakes({ items: [item('f1', isoIst('2026-12-02', '10:00'))], nudgesFrom: null })
    const r = await runNudgesJob({ write: true, now: NOW, mode: 'shadow' }, { touches: f.touches, store: f.store })
    expect(r.details).toMatchObject({ notes: ['touches_enabled has no nudgesFrom: nudges are off'] })
    expect(f.state.saves).toBe(0)
  })

  it('a dry run plans in the items own wording and writes nothing', async () => {
    const f = fakes({ items: [item('f1', isoIst('2026-12-02', '10:00'))] })
    const shadow = recorder()
    const r = await runNudgesJob({ write: false, now: NOW, mode: 'shadow' }, { touches: f.touches, store: f.store, senders: { shadow }, phraser })
    expect(r.dryRun).toBe(true)
    expect(JSON.stringify(r.details)).toContain('Hi, reminder for the bank statement November 2026. Please share.')
    expect(shadow.calls).toHaveLength(0)
    expect(f.state.saves).toBe(0)
  })

  it('a client message since the plan stops the nudge', async () => {
    const f = fakes({ items: [item('f1', isoIst('2026-12-02', '10:00'))] })
    const shadow = recorder()
    const cards = cardDesk()
    const slowPhraser: NudgesJobDeps['phraser'] = async (items) => {
      f.state.messages.push(msg('m1', isoIst('2026-12-03', '11:29'), 'client'))
      return phraser!(items)
    }
    const r = await runNudgesJob({ write: true, now: NOW, mode: 'shadow' }, { touches: f.touches, store: f.store, senders: { shadow }, cards, phraser: slowPhraser })
    expect(shadow.calls).toHaveLength(0)
    expect(cards.posts).toHaveLength(0)
    expect(f.state.saves).toBe(0)
    expect(JSON.stringify(r.details)).toContain('client replied just now')
  })

  it('after 2 nudges with no response, alerts the team once', async () => {
    const two: NudgeLedger = {
      version: 1,
      items: {
        f1: {
          clientId: A,
          nudges: [
            { at: isoIst('2026-12-01', '11:00'), n: 1, mode: 'shadow', status: 'shadow', text: 'x' },
            { at: isoIst('2026-12-02', '11:00'), n: 2, mode: 'shadow', status: 'shadow', text: 'x' },
          ],
        },
      },
    }
    const f = fakes({ items: [item('f1', isoIst('2026-12-01', '10:00'))], ledger: two })
    const shadow = recorder()
    const deps = { touches: f.touches, store: f.store, senders: { shadow }, phraser }
    const r = await runNudgesJob({ write: true, now: NOW, mode: 'shadow' }, deps)
    expect(r.errors).toEqual([])
    expect(shadow.calls).toHaveLength(1)
    expect(shadow.calls[0].shadowText).toBe(escalationText('Nalin', 'the November 2026 bank statement', 'shadow'))
    expect(f.current().items.f1.escalation).toMatchObject({ n: 0, status: 'sent' })

    await runNudgesJob({ write: true, now: new Date(NOW.getTime() + 5 * 60_000), mode: 'shadow' }, deps)
    expect(shadow.calls).toHaveLength(1)
  })

  it('sends nothing when the ledger cannot be read whole or messages were cut off', async () => {
    const bad = fakes({ items: [item('f1', isoIst('2026-12-02', '10:00'))], ledger: 'not json' })
    const shadow = recorder()
    const r = await runNudgesJob({ write: true, now: NOW, mode: 'shadow' }, { touches: bad.touches, store: bad.store, senders: { shadow }, phraser })
    expect(r.fatal).toBe(true)
    expect(shadow.calls).toHaveLength(0)

    const cut = fakes({ items: [item('f1', isoIst('2026-12-02', '10:00'))], truncate: true })
    const r2 = await runNudgesJob({ write: true, now: NOW, mode: 'shadow' }, { touches: cut.touches, store: cut.store, senders: { shadow }, phraser })
    expect(r2.details).toMatchObject({ planned: 0 })
    expect(shadow.calls).toHaveLength(0)
  })
})

describe('approval before every reminder', () => {
  const setup = (o: { items?: NudgeItem[]; ledger?: NudgeLedger; mode?: 'live' | 'shadow'; desk?: Parameters<typeof cardDesk>[0]; sender?: TouchSender & { calls: TouchSend[] } } = {}) => {
    const f = fakes({ items: o.items ?? [item('f1', isoIst('2026-12-02', '10:00'))], ledger: o.ledger })
    const cards = cardDesk(o.desk)
    const mode = o.mode ?? 'live'
    const out = o.sender ?? recorder(mode === 'live' ? 'sent' : 'shadow')
    const alerts = recorder()
    const run = (now: Date) =>
      runNudgesJob({ write: true, now, mode, sendPhone: '98000 11111' }, { touches: f.touches, store: f.store, senders: { [mode]: out }, alerter: alerts, cards, phraser })
    return { f, cards, out, run, mode }
  }

  it('live: with no approval WhatsApp is never called, all day and the next days', async () => {
    const t = setup()
    for (let min = 0; min < 7 * 24 * 60; min += 30) expect((await t.run(after(min))).errors).toEqual([])
    expect(t.out.calls).toHaveLength(0)
    // Asked once each office day (3 to 9 Dec), then left to the team 7 days after the ask.
    expect(t.cards.posts.map((p) => p.approval.askedAt.slice(0, 10))).toEqual(['2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08', '2026-12-09'])
    expect(t.f.current().items).toEqual({})
    // Each question ended when its day did, and its cards say so.
    expect(t.cards.updates.map((u) => u.approval.reason)).toEqual(Array(5).fill('expired'))
  })

  it('live: asks with the exact text, then sends that text once after the approval', async () => {
    const trial: NudgeLedger = {
      version: 1,
      items: { f1: { clientId: A, nudges: [{ at: isoIst('2026-12-02', '11:00'), n: 1, mode: 'shadow', status: 'shadow', text: 'x' }] } },
    }
    const t = setup({ ledger: trial })
    const asked = await t.run(NOW)
    expect(asked).toMatchObject({ errors: [], written: 1 })
    expect(t.out.calls).toHaveLength(0)
    expect(t.cards.posts).toHaveLength(1)
    expect(t.cards.posts[0]).toMatchObject({ clientName: 'Nalin', vaId: 'va1', approval: { status: 'waiting', text: 'Hi, reminder for the November 2026 bank statement. Please share.' } })
    expect(approvalOf(t.f)?.cards.map((c) => c.activityId)).toEqual(['m1', 'm2'])

    await click(t.f, 'live', after(3))
    const sent = await t.run(after(5))
    expect(sent.errors).toEqual([])
    expect(t.out.calls).toHaveLength(1)
    expect(t.out.calls[0]).toMatchObject({ text: t.cards.posts[0].approval.text, officeNumber: '919800011111' })
    expect(isAutoTouchText(t.out.calls[0].text)).toBe(true)
    expect(t.f.current().items.f1.nudges).toMatchObject([{ n: 1, mode: 'live', status: 'sent' }])
    expect(approvalOf(t.f)).toMatchObject({ status: 'sent', approvedBy: SENIOR })
    expect(t.cards.updates.at(-1)?.approval.status).toBe('sent')

    for (const min of [10, 60, 300]) await t.run(after(min))
    expect(t.out.calls).toHaveLength(1)
    expect(t.cards.posts).toHaveLength(1)
  })

  it('shadow: the same steps end in a Teams trial note', async () => {
    const t = setup({ mode: 'shadow' })
    await t.run(NOW)
    expect(t.out.calls).toHaveLength(0)
    await click(t.f, 'shadow', after(3))
    await t.run(after(5))
    expect(t.out.calls[0].shadowText).toMatch(/^Trial \(not sent to the client\)\. Shadow would send Nalin reminder 1 of 2:/)
    expect(t.f.current().items.f1.nudges).toMatchObject([{ n: 1, mode: 'shadow', status: 'shadow' }])
  })

  it('a trial approval sends nothing in live mode', async () => {
    const t = setup({ mode: 'shadow' })
    await t.run(NOW)
    await click(t.f, 'shadow', after(3))
    const live = recorder('sent')
    await runNudgesJob({ write: true, now: after(5), mode: 'live' }, { touches: t.f.touches, store: t.f.store, senders: { live }, alerter: recorder(), cards: t.cards, phraser })
    expect(live.calls).toHaveLength(0)
  })

  it.each([
    ['client replied', 'client_replied', (f: Fakes) => f.state.messages.push(msg('m1', after(4).toISOString(), 'client'))],
    ['team chased it', 'team_chased', (f: Fakes) => f.state.messages.push(msg('m1', after(4).toISOString(), 'team', 'Please share the bank statement for November'))],
    ['follow-up closed', 'follow_up_closed', (f: Fakes) => void f.items.splice(0)],
    ['date moved to tomorrow', 'no_longer_due', (f: Fakes) => void (f.items[0].holdUntil = isoIst('2026-12-04', '19:00'))],
  ])('approved, then %s: not sent, and the cards say why', async (_name, reason, change) => {
    const t = setup()
    await t.run(NOW)
    await click(t.f, 'live', after(3))
    change(t.f)
    const r = await t.run(after(5))
    expect(r.errors).toEqual([])
    expect(t.out.calls).toHaveLength(0)
    expect(approvalOf(t.f)).toMatchObject({ status: 'not_sent', reason })
    expect(t.cards.updates.at(-1)?.approval.reason).toBe(reason)
    await t.run(after(10))
    expect(t.cards.posts).toHaveLength(1)
  })

  it('a reply that arrives during the run still stops an approved reminder', async () => {
    const t = setup()
    await t.run(NOW)
    await click(t.f, 'live', after(3))
    const read = t.f.touches.messages
    let reads = 0
    t.f.touches.messages = async (...a) => {
      if (++reads === 2) t.f.state.messages.push(msg('m1', after(5).toISOString(), 'client'))
      return read(...a)
    }
    await t.run(after(5))
    expect(t.out.calls).toHaveLength(0)
    expect(approvalOf(t.f)?.reason).toBe('client_replied')
  })

  it('an ordinary message on the agreed day does not undo a question already asked, or its approval', async () => {
    const t = setup({ items: [{ ...item('f1', isoIst('2026-12-01', '10:00')), holdUntil: isoIst('2026-12-03', '19:00') }] })
    await t.run(ist('2026-12-03', '09:30'))
    expect(t.cards.posts).toHaveLength(1)
    t.f.state.messages.push(msg('m1', isoIst('2026-12-03', '10:00'), 'team', 'Good morning, the GST return is filed'))
    await t.run(ist('2026-12-03', '10:01'))
    await click(t.f, 'live', ist('2026-12-03', '10:03'))
    await t.run(ist('2026-12-03', '10:05'))
    expect(t.out.calls).toHaveLength(1)
  })

  it('a second document promised for today after the question is not sent', async () => {
    const asked = isoIst('2026-12-01', '10:00')
    const t = setup({ items: [{ ...item('f1', asked), holdUntil: isoIst('2026-12-03', '19:00') }, item('f2', asked, 'Sales invoices')] })
    await t.run(ist('2026-12-03', '09:35'))
    expect(approvalOf(t.f)?.items).toHaveLength(2)
    await click(t.f, 'live', ist('2026-12-03', '09:50'))
    t.f.state.messages.push(msg('m1', isoIst('2026-12-03', '10:00'), 'team', 'Spoke to them, they will send it today'))
    t.f.items[1].holdUntil = isoIst('2026-12-03', '19:00')
    await t.run(ist('2026-12-03', '10:05'))
    expect(t.out.calls).toHaveLength(0)
    expect(approvalOf(t.f)).toMatchObject({ status: 'not_sent', reason: 'no_longer_due' })
  })

  it.each([
    ['closed', 'follow_up_closed', (it: NudgeItem) => (void it, [])],
    ['moved to another date', 'no_longer_due', (it: NudgeItem) => [{ ...it, holdUntil: isoIst('2026-12-07', '11:00') }]],
  ] as const)('a document %s while the job runs stops the send', async (_name, reason, change) => {
    const t = setup()
    await t.run(NOW)
    await click(t.f, 'live', after(3))
    const read = t.f.store.items
    let reads = 0
    t.f.store.items = async (ids) => {
      const list = await read(ids)
      return ++reads === 1 ? list : change(list[0])
    }
    await t.run(after(5))
    expect(t.out.calls).toHaveLength(0)
    expect(approvalOf(t.f)).toMatchObject({ status: 'not_sent', reason })
  })

  it('messages that could not be read in full: the approved reminder is not sent', async () => {
    const t = setup()
    await t.run(NOW)
    await click(t.f, 'live', after(3))
    const read = t.f.touches.messages
    t.f.touches.messages = async (ids, since, o) => (o?.warn?.('too many'), read(ids, since))
    await t.run(after(5))
    expect(t.out.calls).toHaveLength(0)
    expect(approvalOf(t.f)?.status).toBe('approved')
  })

  it('a run that died while sending: never sent again, reported and closed as unconfirmed', async () => {
    const t = setup()
    await t.run(NOW)
    await click(t.f, 'live', after(3))
    const stored = await t.f.store.ledger()
    const open = latestApproval(stored.ledger, A, 'live')!
    await t.f.store.saveLedger(startApprovedNudge(stored.ledger, open.id, open.approval.rev, 'live', after(5)), stored)
    await t.run(after(10))
    const r = await t.run(ist('2026-12-03', '18:45'))
    expect(t.out.calls).toHaveLength(0)
    expect(approvalOf(t.f)).toMatchObject({ status: 'not_sent', reason: 'unconfirmed' })
    expect(JSON.stringify(r.details)).toContain('nobody knows if the approved reminder went out')
  })

  it('two runs at the same time: one question, and one message', async () => {
    const t = setup()
    await Promise.all([t.run(NOW), t.run(NOW)])
    expect(t.cards.posts).toHaveLength(1)
    await click(t.f, 'live', after(3))
    await Promise.all([t.run(after(5)), t.run(after(5))])
    expect(t.out.calls).toHaveLength(1)
  })

  it('approved on the last day before it gets too old: still sent', async () => {
    const t = setup()
    await t.run(ist('2026-12-09', '09:30'))
    await click(t.f, 'live', ist('2026-12-09', '10:01'))
    await t.run(ist('2026-12-09', '10:05'))
    expect(t.out.calls).toHaveLength(1)
  })

  describe('several clients', () => {
    const id = (n: number) => `${n}1111111-1111-4111-8111-111111111111`
    const many = async (count: number, itemsOf: (c: string, n: number) => NudgeItem[]) => {
      const clients = Array.from({ length: count }, (_, i) => ({ ...client, clientId: id(i + 1), clientName: `Client ${i + 1}`, whatsappGroupId: `12036300000000000${i + 1}` }))
      const f = fakes({ clients, items: clients.flatMap((c, i) => itemsOf(c.clientId, i + 1)) })
      const cards = cardDesk()
      const live = recorder('sent')
      const wording: NudgesJobDeps['phraser'] = async () => [] // the items' own wording
      const run = (now: Date) => runNudgesJob({ write: true, now, mode: 'live', sendPhone: '98000 11111' }, { touches: f.touches, store: f.store, senders: { live }, alerter: recorder(), cards, phraser: wording })
      await run(NOW)
      expect(cards.posts).toHaveLength(count)
      return { f, live, run }
    }
    const doc = (clientId: string, fid: string, text: string): NudgeItem => ({ followUpId: fid, clientId, item: text, askedAt: isoIst('2026-12-02', '10:00') })

    it('a text changed and approved again during another send is never sent in its old version', async () => {
      const t = await many(2, (c, n) => (n === 1 ? [doc(c, 'a1', 'Bank statement')] : [doc(c, 'b1', 'Sales invoices'), doc(c, 'b2', 'Purchase invoices')]))
      await click(t.f, 'live', after(1), undefined, id(1))
      await click(t.f, 'live', after(2), undefined, id(2))
      const send = t.live.send
      t.live.send = async (x) => {
        if (x.clientId === id(1)) {
          await click(t.f, 'live', after(5), 'b1', id(2))
          await click(t.f, 'live', after(5), undefined, id(2))
        }
        return send(x)
      }
      expect((await t.run(after(5))).errors).toEqual([])
      expect(t.live.calls.map((c) => c.clientId)).toEqual([id(1)])
      await t.run(after(10))
      expect(t.live.calls).toHaveLength(2)
      expect(t.live.calls[1].text).toBe('Hi, reminder for the purchase invoices. Please share.')
      expect(t.f.current().items.b2.nudges[0].text).toBe(t.live.calls[1].text)
      expect(t.f.current().items.b1).toBeUndefined()
    })

    it('one client whose check fails does not stop the others', async () => {
      const t = await many(2, (c, n) => [doc(c, `f${n}`, 'Bank statement')])
      await click(t.f, 'live', after(1), undefined, id(1))
      await click(t.f, 'live', after(2), undefined, id(2))
      const read = t.f.touches.messages
      let reads = 0
      t.f.touches.messages = async (ids, ...rest) => {
        if (++reads > 2 && ids[0] === id(1)) throw new Error('read failed')
        return read(ids, ...rest)
      }
      expect((await t.run(after(5))).errors.join()).toContain('read failed')
      expect(t.live.calls.map((c) => c.clientId)).toEqual([id(2)])
      t.f.touches.messages = read
      await t.run(after(10))
      expect(t.live.calls.map((c) => c.clientId)).toEqual([id(2), id(1)])
    })
  })

  it('a team chase that arrives during the run stops an approved reminder', async () => {
    const t = setup()
    await t.run(NOW)
    await click(t.f, 'live', after(3))
    const read = t.f.touches.messages
    let reads = 0
    t.f.touches.messages = async (...a) => {
      if (++reads === 2) t.f.state.messages.push(msg('m1', after(5).toISOString(), 'team', 'Please share the bank statement for November'))
      return read(...a)
    }
    await t.run(after(5))
    expect(t.out.calls).toHaveLength(0)
    expect(approvalOf(t.f)?.reason).toBe('team_chased')
  })

  it('approved at 18:29, job at 18:31: not sent, asked again the next office day', async () => {
    const t = setup()
    await t.run(NOW)
    await click(t.f, 'live', ist('2026-12-03', '18:29'))
    await t.run(ist('2026-12-03', '18:31'))
    expect(approvalOf(t.f)).toMatchObject({ status: 'not_sent', reason: 'expired' })
    await t.run(ist('2026-12-04', '09:30'))
    expect(t.out.calls).toHaveLength(0)
    expect(t.cards.posts).toHaveLength(2)
  })

  it('one of two documents received: only the rest is sent, after a new approval', async () => {
    const t = setup({ items: [item('f1', isoIst('2026-12-02', '10:00')), item('f2', isoIst('2026-12-02', '10:05'), 'Purchase invoices')] })
    await t.run(NOW)
    await click(t.f, 'live', after(2))
    await click(t.f, 'live', after(3), 'f1')
    t.f.items.splice(0, 1)
    await t.run(after(5))
    expect(t.out.calls).toHaveLength(0)
    await click(t.f, 'live', after(6))
    await t.run(after(10))
    expect(t.out.calls).toHaveLength(1)
    expect(Object.keys(t.f.current().items)).toEqual(['f2'])
  })

  it('a document marked received while the job is about to send stops the send', async () => {
    const t = setup()
    await t.run(NOW)
    await click(t.f, 'live', after(3))
    const read = t.f.touches.messages
    let reads = 0
    t.f.touches.messages = async (...a) => {
      if (++reads === 2) await click(t.f, 'live', after(5), 'f1')
      return read(...a)
    }
    await t.run(after(5))
    expect(t.out.calls).toHaveLength(0)
    expect(approvalOf(t.f)).toMatchObject({ status: 'not_sent', reason: 'all_received' })
  })

  it('a failed send is not tried again and the cards say so', async () => {
    const broken: TouchSender & { calls: TouchSend[] } = {
      calls: [],
      send: async (t) => {
        broken.calls.push(t)
        throw new Error('periskope: network error')
      },
    }
    const t = setup({ sender: broken })
    await t.run(NOW)
    await click(t.f, 'live', after(3))
    expect((await t.run(after(5))).errors.join()).toContain('network error')
    await t.run(after(10))
    expect(broken.calls).toHaveLength(1)
    expect(t.cards.updates.at(-1)?.approval).toMatchObject({ status: 'not_sent', reason: 'send_failed' })
  })

  it('nobody reachable in Teams: the question still waits, and the run says so', async () => {
    const t = setup({ desk: { reachable: false } })
    const r = await t.run(NOW)
    expect(JSON.stringify(r.details)).toContain('waits on the client page')
    expect(approvalOf(t.f)).toMatchObject({ status: 'waiting', cards: [] })
    await t.run(after(5))
    expect(t.cards.posts).toHaveLength(1)
  })

  it('answered before the card ids were saved: the answer is kept and the other copies are updated', async () => {
    const t = setup()
    const post = t.cards.post
    t.cards.post = async (v) => {
      await click(t.f, 'live', after(0))
      return post(v)
    }
    expect((await t.run(NOW)).errors).toEqual([])
    expect(approvalOf(t.f)).toMatchObject({ status: 'approved', cards: [{ activityId: 'm1' }, { activityId: 'm2' }] })
    expect(t.cards.updates.at(-1)?.approval.status).toBe('approved')
  })

  it('without approval cards nobody is asked and nothing is sent', async () => {
    const f = fakes({ items: [item('f1', isoIst('2026-12-02', '10:00'))] })
    const live = recorder('sent')
    const r = await runNudgesJob({ write: true, now: NOW, mode: 'live' }, { touches: f.touches, store: f.store, senders: { live }, alerter: recorder(), phraser })
    expect(r.errors).toEqual(['approvals: approval cards are not set up; nobody was asked'])
    expect(live.calls).toHaveLength(0)
    expect(f.state.saves).toBe(0)
  })

  it('nudgesClientIds limits who is asked about', async () => {
    const f = fakes({ items: [item('f1', isoIst('2026-12-02', '10:00'))], nudgesClientIds: [] })
    const cards = cardDesk()
    await runNudgesJob({ write: true, now: NOW, mode: 'live' }, { touches: f.touches, store: f.store, senders: { live: recorder('sent') }, cards, phraser })
    expect(cards.posts).toHaveLength(0)
  })
})
