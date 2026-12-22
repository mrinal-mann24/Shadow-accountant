import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ForbiddenError } from '@/lib/auth/roles'
import type { AppUser } from '@/lib/auth/types'
import type { ApprovalAnswer } from '@/lib/data/reminder-approvals'
import {
  APPROVAL_NOT_SAVED,
  approveNudge,
  askApproval,
  closeApproval,
  finishApprovedNudge,
  removeReceived,
  setApprovalCards,
  startApprovedNudge,
  type ApprovalResult,
} from '@/lib/touches/nudge-approval'
import type { ApprovalView } from '@/lib/touches/nudge-job'
import { emptyNudgeLedger, type NudgeLedger } from '@/lib/touches/nudge-plan'
import { REMINDERS_OFF } from '@/lib/touches/reminder-check'
import type { TouchMode } from '@/lib/touches/types'
import { showOnTeamsCards, teamsApprovalCards } from './approval-cards'
import { handleActivity, INVALID_CARD, NOT_SET_UP, REFUSAL, resetBotState, type BotDeps } from './bot'
import { approvalCard, parseApprovalAction } from './cards'
import type { Activity, AdaptiveCard, OutgoingActivity } from './types'

const real = vi.hoisted(() => ({ update: vi.fn() }))
vi.mock('./connector', () => ({ defaultConnector: () => ({ update: real.update }) }))

const SVC = 'https://smba.trafficmanager.net/in/'
const SITE = 'https://shadow.example'
// Wednesday 18 Nov 2026, 11:00, 12:00 and 19:00 IST.
const ASKED = new Date('2026-11-18T05:30:00.000Z')
const NOW = new Date('2026-11-18T06:30:00.000Z')
const EVENING = new Date('2026-11-18T13:30:00.000Z')
const TEXT = 'Hi, reminder for the bank statement and the sales invoices. Please share.'

const users: Record<string, AppUser> = {
  'asha@x.in': { id: 'u1', email: 'asha@x.in', name: 'Asha', role: 'senior_accountant', vaId: 'va-1' },
  'ravi@x.in': { id: 'u2', email: 'ravi@x.in', name: 'Ravi', role: 'senior_accountant', vaId: 'va-2' },
  'isha@x.in': { id: 'u3', email: 'isha@x.in', name: 'Isha', role: 'intern', vaId: null, clientIds: ['c1'] },
  'omar@x.in': { id: 'u4', email: 'omar@x.in', name: 'Omar', role: 'intern', vaId: null, clientIds: ['c2'] },
}
const by = { email: 'isha@x.in', name: 'Isha' }
const copies = ['asha', 'isha'].map((n) => ({ serviceUrl: SVC, conversationId: `chat-${n}`, activityId: `act-${n}` }))

function asked(mode: TouchMode = 'live', id = 'ap1', from: NudgeLedger = emptyNudgeLedger(), at = ASKED): NudgeLedger {
  const items = [
    { followUpId: 'f1', n: 1, phrase: 'the bank statement' },
    { followUpId: 'f2', n: 1, phrase: 'the sales invoices' },
  ]
  return setApprovalCards(askApproval(from, id, { clientId: 'c1', mode, items, since: ASKED.toISOString() }, at), id, copies)
}
function must(r: ApprovalResult): NudgeLedger {
  if (!r.ok) throw new Error(r.refusal)
  return r.ledger
}
const approvedLedger = (mode: TouchMode = 'live') => must(approveNudge(asked(mode), 'ap1', 1, by, NOW))
const view = (l: NudgeLedger, id = 'ap1'): ApprovalView => ({ id, clientName: 'Acme *Traders*', vaId: 'va-1', approval: l.approvals![id] })
const show = (l: NudgeLedger, now = NOW) => approvalCard(view(l), { siteUrl: SITE, now })
type Button = { type: string; title: string; verb?: string; data?: Record<string, unknown> }
const buttons = (c: AdaptiveCard) => c.actions as Button[]
const titles = (c: AdaptiveCard) => buttons(c).map((b) => b.title)
const words = (c: AdaptiveCard) => (c.body as { text?: string; inlines?: { text: string }[] }[]).map((b) => b.text ?? b.inlines?.map((i) => i.text).join('')).join('\n')

describe('approvalCard', () => {
  it('waiting: the exact message, one Approve and one Already received for each document', () => {
    const c = show(asked())
    expect(words(c)).toContain('Send this reminder to Acme \\*Traders\\*?')
    expect(words(c)).toContain(TEXT)
    expect(words(c)).not.toContain('Trial')
    expect(words(c)).toContain('1. the bank statement\n2. the sales invoices')
    expect(titles(c)).toEqual(['Approve and send', 'Received: 1', 'Received: 2', 'Open in Shadow'])
    expect(buttons(c)[2].data).toEqual({ action: 'received', id: 'ap1', followUpId: 'f2' })
    for (const b of buttons(c).slice(0, 3)) expect(parseApprovalAction({ action: b })).toEqual(b.data)
    expect(buttons(c)[0].data).toEqual({ action: 'approve', id: 'ap1', rev: 1 })
    expect(buttons(c)[3]).toMatchObject({ type: 'Action.OpenUrl', url: `${SITE}/clients/c1#follow-ups` })
  })

  it('one document left: the new text and version, and who marked the other one', () => {
    const c = show(must(removeReceived(asked(), 'ap1', 'f1', by, NOW)))
    expect(words(c)).toContain('Hi, reminder for the sales invoices. Please share.')
    expect(words(c)).toContain('Already received: 1 document, marked by Isha.')
    expect(titles(c)).toEqual(['Approve and send', 'Already received', 'Open in Shadow'])
    expect(buttons(c)[0].data).toMatchObject({ rev: 2 })
  })

  it('approved: who and when, no second Approve, a document can still be marked received', () => {
    const c = show(approvedLedger())
    expect(words(c)).toContain('Approved by Isha, 18 Nov, 12:00 pm.')
    expect(titles(c)).toEqual(['Received: 1', 'Received: 2', 'Open in Shadow'])
  })

  it('over: says what happened and has no buttons left', () => {
    const sending = startApprovedNudge(approvedLedger(), 'ap1', 1, 'live', NOW)
    const trial = startApprovedNudge(approvedLedger('shadow'), 'ap1', 1, 'shadow', NOW)
    const received = must(removeReceived(must(removeReceived(asked(), 'ap1', 'f1', by, NOW)), 'ap1', 'f2', by, NOW))
    const cases: [NudgeLedger, Date, string][] = [
      [sending, NOW, 'Sending. Approved by Isha'],
      [finishApprovedNudge(sending, 'ap1', { status: 'sent' }), NOW, 'Sent to the client. Approved by Isha'],
      [finishApprovedNudge(trial, 'ap1', { status: 'shadow' }), NOW, 'Trial done: Shadow would have sent this.'],
      [finishApprovedNudge(sending, 'ap1', { status: 'failed', error: 'x' }), NOW, 'Not sent: WhatsApp did not accept it.'],
      [closeApproval(asked(), 'ap1', 'client_replied'), NOW, 'Not sent: the client replied.'],
      [received, NOW, 'Not sent: everything was already received.'],
      [asked(), EVENING, 'Not sent: nobody approved it before 6:30 pm'],
      [approvedLedger(), EVENING, 'Not sent: nobody approved it before 6:30 pm, or it was too late to send.'],
    ]
    for (const [l, now, expected] of cases) {
      expect(words(show(l, now))).toContain(expected)
      expect(titles(show(l, now))).toEqual(['Open in Shadow'])
    }
    expect(words(show(received))).not.toContain('Please share')
    expect(words(show(asked('shadow')))).toContain('Trial: nothing goes to the client.')
  })

  it('trial: never says that something goes to the client or was tried on WhatsApp', () => {
    expect(words(show(approvedLedger('shadow')))).toContain('then posts a trial note here in about 5 minutes')
    expect(words(show(approvedLedger()))).toContain('then sends it in about 5 minutes')
    const sending = startApprovedNudge(approvedLedger('shadow'), 'ap1', 1, 'shadow', NOW)
    for (const l of [finishApprovedNudge(sending, 'ap1', { status: 'failed', error: 'x' }), closeApproval(sending, 'ap1', 'unconfirmed')]) {
      expect(words(show(l))).toContain('Nothing went to the client.')
      expect(words(show(l))).not.toContain('WhatsApp')
    }
  })

  it('documents with the same wording get no Received button; the message shows exactly as it is sent', () => {
    const odd = 'the customer ID document (HDFC_1)'
    const items = [odd, 'the documents we asked for', 'the documents we asked for'].map((phrase, i) => ({ followUpId: `f${i}`, n: 1, phrase }))
    const l = askApproval(emptyNudgeLedger(), 'ap1', { clientId: 'c1', mode: 'live', items, since: ASKED.toISOString() }, ASKED)
    const c = show(l)
    expect(titles(c)).toEqual(['Approve and send', 'Received: 1', 'Open in Shadow'])
    expect(words(c)).toContain('To mark one of them received, open Shadow.')
    expect(words(c)).toContain(`Hi, reminder for ${odd} and the documents we asked for. Please share.`)
  })

  it('never cuts the longest message', () => {
    const phrase = (c: string) => `the ${c.repeat(76)}`
    const items = ['a', 'b', 'c'].map((c, i) => ({ followUpId: `f${i}`, n: 2, phrase: phrase(c) }))
    const l = askApproval(emptyNudgeLedger(), 'ap1', { clientId: 'c1', mode: 'live', items, since: ASKED.toISOString() }, ASKED)
    expect(words(show(l))).toContain(l.approvals!.ap1.text)
  })
})

describe('teamsApprovalCards', () => {
  const setup = (o: { fail?: string; noId?: string; emails?: string[]; lookupFails?: string } = {}) => {
    const sent: { chat: string; activity: OutgoingActivity }[] = []
    const updated: string[] = []
    const chats = Object.fromEntries(
      (o.emails ?? Object.keys(users)).map((e) => [e, { conversationId: `chat-${e.split('@')[0]}`, serviceUrl: SVC, name: null, at: '' }]),
    )
    const cards = teamsApprovalCards({
      siteUrl: SITE,
      now: () => NOW,
      store: { channels: async () => null, personalChats: async () => chats, accountants: async () => [{ vaId: 'va-1', name: 'Asha', email: 'asha@x.in', teamsUserId: null }] },
      resolveUser: async (e) => {
        if (e === o.lookupFails) throw new Error('auth down')
        return users[e] ?? null
      },
      connector: {
        send: async (_s, chat, activity) => {
          if (chat === o.fail) throw new Error('Teams POST failed with 403')
          sent.push({ chat, activity })
          return { id: chat === o.noId ? '' : `act-${chat}` }
        },
        update: async (_s, chat, id) => {
          if (chat === o.fail) throw new Error('Teams PUT failed with 404')
          updated.push(`${chat}/${id}`)
        },
        member: async () => ({ email: null, name: null, aadObjectId: null }),
      },
    })
    return { cards, sent, updated }
  }

  it("posts to the client's senior and interns only, and keeps every copy's id", async () => {
    const s = setup()
    const r = await s.cards.post(view(asked()))
    expect(s.sent.map((x) => x.chat)).toEqual(['chat-asha', 'chat-isha'])
    expect(r).toEqual({ errors: [], cards: ['asha', 'isha'].map((n) => ({ serviceUrl: SVC, conversationId: `chat-${n}`, activityId: `act-chat-${n}` })) })
    expect(JSON.stringify(s.sent[0].activity)).toContain('Approve and send')
  })

  it('one failed copy does not lose the other; a copy without an id is reported; nobody reachable gives no cards', async () => {
    const failed = await setup({ fail: 'chat-asha' }).cards.post(view(asked()))
    expect(failed.cards.map((c) => c.conversationId)).toEqual(['chat-isha'])
    expect(failed.errors).toEqual(['Teams POST failed with 403'])
    const noId = await setup({ noId: 'chat-isha' }).cards.post(view(asked()))
    expect(noId.cards).toHaveLength(1)
    expect(noId.errors).toHaveLength(1)
    expect(await setup({ emails: ['ravi@x.in'] }).cards.post(view(asked()))).toEqual({ cards: [], errors: [] })
    expect((await setup({ lookupFails: 'isha@x.in' }).cards.post(view(asked()))).errors).toHaveLength(1)
  })

  it('updates every copy and reports the ones that failed', async () => {
    const s = setup({ fail: 'chat-asha' })
    expect(await s.cards.update(view(asked()))).toEqual(['Teams PUT failed with 404'])
    expect(s.updated).toEqual(['chat-isha/act-isha'])
  })

  it('reports a missing bot setup before anyone is asked', () => {
    expect(teamsApprovalCards({ connector: null }).check()).toContain('not configured')
    expect(setup().cards.check()).toBeNull()
  })
})

describe('approval card clicks', () => {
  beforeEach(() => resetBotState())

  function bot(email: string, start: NudgeLedger, now = NOW) {
    let ledger = start
    const updated: { chat: string; id: string; card: AdaptiveCard }[] = []
    const tasks: (() => Promise<void>)[] = []
    // The access check of lib/data, then the real rules on an in-memory ledger.
    const answer = (user: AppUser, id: string, change: (l: NudgeLedger) => ApprovalResult): ApprovalAnswer => {
      if (user.vaId !== 'va-1' && !user.clientIds?.includes('c1')) throw new ForbiddenError()
      const r = change(ledger)
      if (r.ok) ledger = r.ledger
      return r.ok ? { ok: true, view: view(ledger, id) } : { ok: false, refusal: r.refusal, view: view(ledger, id) }
    }
    const approvals = {
      approve: vi.fn(async (u: AppUser, id: string, rev: number, at?: Date) => answer(u, id, (l) => approveNudge(l, id, rev, u, at!))),
      received: vi.fn(async (u: AppUser, id: string, f: string, at?: Date) => answer(u, id, (l) => removeReceived(l, id, f, u, at!))),
    }
    const deps = {
      connector: {
        send: vi.fn(),
        update: async (_s: string, chat: string, id: string, a: OutgoingActivity) => {
          updated.push({ chat, id, card: a.attachments![0].content })
        },
        member: async () => ({ email, name: null, aadObjectId: null }),
      },
      resolveUser: async (e: string) => users[e] ?? null,
      approvals,
      siteUrl: SITE,
      tenantId: 't',
      now: () => now,
      defer: (t: () => Promise<void>) => void tasks.push(t),
    } as unknown as BotDeps
    const click = async (data: Record<string, unknown>) => {
      const activity: Activity = {
        type: 'invoke',
        name: 'adaptiveCard/action',
        serviceUrl: SVC,
        channelId: 'msteams',
        from: { id: `29:${email}` },
        conversation: { id: `chat-${email}`, tenantId: 't', conversationType: 'personal' },
        value: { action: { type: 'Action.Execute', verb: 'nudge_approval', data } },
      }
      const r = (await handleActivity(activity, deps)).body as { value: unknown }
      expect(updated).toEqual([]) // Teams gets its answer before the copies are updated.
      for (const t of tasks.splice(0)) await t()
      return r.value
    }
    return { click, approvals, updated, ledger: () => ledger }
  }
  const approve = { action: 'approve', id: 'ap1', rev: 1 }

  it.each(['asha@x.in', 'isha@x.in'])('%s approves: recorded, and every copy shows it', async (email) => {
    const b = bot(email, asked())
    const name = users[email].name
    expect(words((await b.click(approve)) as AdaptiveCard)).toContain(`Approved by ${name}`)
    expect(b.ledger().approvals!.ap1).toMatchObject({ status: 'approved', approvedBy: { name } })
    expect(b.updated.map((u) => `${u.chat}/${u.id}`)).toEqual(['chat-asha/act-asha', 'chat-isha/act-isha'])
    for (const u of b.updated) expect(words(u.card)).toContain(`Approved by ${name}`)
  })

  it('already received: the card shows the shorter message with a new Approve', async () => {
    const b = bot('asha@x.in', asked())
    const c = (await b.click({ action: 'received', id: 'ap1', followUpId: 'f1' })) as AdaptiveCard
    expect(words(c)).toContain('Hi, reminder for the sales invoices. Please share.')
    expect(buttons(c)[0].data).toEqual({ action: 'approve', id: 'ap1', rev: 2 })
  })

  it('a second click, an old text and a closed day change nothing and show the current state', async () => {
    const second = bot('asha@x.in', approvedLedger())
    const c = words((await second.click(approve)) as AdaptiveCard)
    expect(c).toContain('Approved by Isha')
    expect(c).toContain('This reminder was already answered or closed.')
    expect(second.updated).toEqual([])

    const old = (await bot('asha@x.in', must(removeReceived(asked(), 'ap1', 'f1', by, NOW))).click(approve)) as AdaptiveCard
    expect(words(old)).toContain('The message has changed. Please read it again before you approve.')
    expect(buttons(old)[0].data).toMatchObject({ rev: 2 })

    const late = (await bot('asha@x.in', asked(), EVENING).click(approve)) as AdaptiveCard
    expect(words(late)).toContain('This question has closed for the day.')
    expect(titles(late)).toEqual(['Open in Shadow'])
  })

  it('received after the send: says it was recorded', async () => {
    const sent = finishApprovedNudge(startApprovedNudge(approvedLedger(), 'ap1', 1, 'live', NOW), 'ap1', { status: 'sent' })
    const b = bot('asha@x.in', sent)
    b.approvals.received.mockResolvedValueOnce({ ok: true, view: view(sent) })
    const c = words((await b.click({ action: 'received', id: 'ap1', followUpId: 'f1' })) as AdaptiveCard)
    expect(c).toContain('Sent to the client.')
    expect(c).toContain('Marked as received by Asha: the bank statement')
  })

  it("received on yesterday's card: today's cards are updated too, each with its own content", async () => {
    const next = new Date(ASKED.getTime() + 24 * 60 * 60_000)
    const both = asked('live', 'ap2', asked(), next)
    const newer = must(removeReceived(both, 'ap2', 'f1', by, next))
    const b = bot('asha@x.in', both, next)
    b.approvals.received.mockResolvedValueOnce({ ok: true, view: view(both), also: view(newer, 'ap2') })
    await b.click({ action: 'received', id: 'ap1', followUpId: 'f1' })
    expect(b.updated).toHaveLength(4)
    expect(words(b.updated[0].card)).toContain('Marked as received by Asha')
    expect(words(b.updated[3].card)).toContain('Hi, reminder for the sales invoices. Please share.')
    expect(words(b.updated[3].card)).not.toContain('Marked as received by Asha')
  })

  it('refuses people of other clients and people who are not set up', async () => {
    for (const email of ['ravi@x.in', 'omar@x.in']) {
      const b = bot(email, asked())
      expect(await b.click(approve)).toBe(REFUSAL)
      expect(b.ledger().approvals!.ap1.status).toBe('waiting')
    }
    const unknown = bot('nobody@x.in', asked())
    expect(await unknown.click(approve)).toBe(NOT_SET_UP)
    expect(unknown.approvals.approve).not.toHaveBeenCalled()
  })

  it('shows safe errors as they are, and never a raw one', async () => {
    const b = bot('asha@x.in', asked())
    for (const m of [APPROVAL_NOT_SAVED, REMINDERS_OFF]) {
      b.approvals.approve.mockRejectedValueOnce(new Error(m))
      expect(await b.click(approve)).toBe(m)
    }
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    b.approvals.approve.mockRejectedValueOnce(new Error('relation settings at db.internal'))
    expect(await b.click(approve)).not.toContain('db.internal')
    log.mockRestore()
  })

  it('refuses a malformed card', async () => {
    const b = bot('asha@x.in', asked())
    for (const bad of [{}, { action: 'approve', id: 'ap1' }, { action: 'approve', id: 'ap1', rev: '1' }, { action: 'received', id: 'ap1' }, { action: 'send', id: 'ap1', rev: 1 }]) {
      expect(await b.click(bad)).toEqual({ code: 'BadRequest', message: INVALID_CARD })
    }
    expect(b.approvals.approve).not.toHaveBeenCalled()
  })
})

describe('showOnTeamsCards (after an answer on the client page)', () => {
  it('updates every posted copy, skips a reminder without cards, and never throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', SITE)
    real.update.mockReset().mockRejectedValueOnce(new Error('502')).mockResolvedValue(undefined)
    const silent = view(asked())
    await showOnTeamsCards([{ ...silent, approval: { ...silent.approval, cards: [] } }, view(asked())])
    expect(real.update.mock.calls.map((c) => c[2])).toEqual(['act-asha', 'act-isha'])
    vi.unstubAllEnvs()
  })
})
