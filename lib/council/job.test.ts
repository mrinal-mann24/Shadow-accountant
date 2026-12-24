import { describe, expect, it, vi } from 'vitest'
import type { Insert, Update } from '@/lib/db/types'
import { CANDIDATE_PAGE, MAX_CANDIDATE_PAGES, parseCouncilLimit, parseCouncilStartDate, runCouncilJob } from './job'
import type { CouncilStore, DirectionFields, LogRow, PendingMessage, SlaCandidate, StoredConversation, StoredVerdict } from './store'
import type { Vote } from './types'
import type { VoteFn } from './vote'
import { FIRST_TOUCH_OFFICE } from '@/lib/touches/templates'

const NOW = new Date('2026-11-16T12:00:00Z')
const TEAM = new Set(['9876543210'])

function msg(id: string, at: string, body: string, extra: Partial<PendingMessage> = {}): PendingMessage {
  return {
    message_id: id,
    client_id: 'c1',
    body,
    direction: 'incoming',
    sender_phone: '+91 99999 00000',
    sender_name: 'Ravi',
    message_timestamp: at,
    whatsapp_group_id: 'g1',
    ...extra,
  }
}

function conv(id: string, extra: Partial<StoredConversation> & { status?: string } = {}): StoredConversation & { status: string } {
  return {
    id,
    title: 'GST return',
    summary: 'Pending',
    last_message_at: '2026-11-14T10:00:00Z',
    last_message_direction: 'outgoing',
    message_count: 3,
    closed_at: null,
    status: 'open',
    ...extra,
  }
}

function vote(decision: Vote['decision'], target: string | null = null, extra: Partial<Vote> = {}): Vote {
  return {
    decision,
    target_conversation_id: target,
    title: 'TDS challan',
    summary: 'Client asked for TDS challan.',
    tag: 'neutral',
    fault: 'neither',
    client_tone: 'calm',
    va_tone: 'calm',
    reasoning: 'r',
    ...extra,
  }
}

type FailOnce = 'createConversation' | 'updateConversation' | 'markMessage'

/** In-memory CouncilStore that records every write and keeps state across runs. */
function fakeStore(init: {
  messages: PendingMessage[]
  conversations?: (StoredConversation & { status: string })[]
  verdicts?: Map<string, StoredVerdict>
  logs?: Map<string, LogRow>
  sla?: SlaCandidate[]
  between?: (clientId: string, after: string, until: string) => DirectionFields[]
  orphan?: string
  councilEnabled?: boolean
  failOnce?: FailOnce[]
}) {
  const writes = {
    verdicts: [] as Insert<'council_verdicts'>[],
    created: [] as Insert<'conversations'>[],
    updated: [] as [string, Update<'conversations'>][],
    marked: [] as [string, string | null][],
    logs: [] as Insert<'message_processing_log'>[],
    slaMarked: [] as string[],
    slaBefore: undefined as string | undefined,
    pageCalls: 0,
  }
  const convs = [...(init.conversations ?? [])]
  const verdicts = new Map(init.verdicts ?? [])
  const logs = new Map(init.logs ?? [])
  const processed = new Set<string>()
  const failOnce = new Set(init.failOnce ?? [])
  const maybeFail = (op: FailOnce) => {
    if (failOnce.delete(op)) throw new Error(`${op} timed out`)
  }
  let seq = 0
  const store: CouncilStore = {
    async councilClients() {
      return init.councilEnabled === false ? [] : [{ client_id: 'c1', client_name: 'Acme', va_id: 'va-1', whatsapp_group_id: 'g1' }]
    },
    async pendingMessages(_ids, limit, offset, since) {
      writes.pageCalls++
      return init.messages
        .filter((m) => !processed.has(m.message_id) && (!since || Date.parse(m.message_timestamp) >= Date.parse(since)))
        .slice(offset, offset + limit)
    },
    async existingVerdicts(ids) {
      return new Map([...verdicts].filter(([id]) => ids.includes(id)))
    },
    async processingLog(ids) {
      return new Map([...logs].filter(([id]) => ids.includes(id)))
    },
    async recentMessages(m) {
      return init.messages.filter((x) => x.message_timestamp < m.message_timestamp)
    },
    async ticketMessagesAfter(clientId, conversationId, after) {
      return init.messages.filter((x) => x.client_id === clientId && x.conversation_id === conversationId && x.message_timestamp > after)
    },
    async followingMessages(m, withinMs, n) {
      const at = Date.parse(m.message_timestamp)
      return init.messages
        .filter((x) => {
          const t = Date.parse(x.message_timestamp)
          return x.message_id !== m.message_id && !!m.sender_phone && x.sender_phone === m.sender_phone && t > at && t <= at + withinMs
        })
        .slice(0, n)
    },
    async conversations() {
      return {
        open: convs.filter((c) => c.status === 'open'),
        recentlyClosed: convs.filter((c) => c.status === 'closed'),
      }
    },
    async slaMinutes() {
      return 120
    },
    async insertVerdict(row) {
      writes.verdicts.push(row)
      verdicts.set(row.message_id, { final_decision: row.final_decision, final_conv_id: row.final_conv_id ?? null })
      return `verdict-${writes.verdicts.length}`
    },
    async getConversation(id) {
      return convs.find((c) => c.id === id) ?? null
    },
    async findCouncilTicket() {
      return init.orphan ?? null
    },
    async createConversation(row) {
      const id = `new-${++seq}`
      convs.push(
        conv(id, {
          title: row.title ?? null,
          summary: row.summary ?? '',
          message_count: 1,
          last_message_at: row.last_message_at!,
          last_message_direction: row.last_message_direction ?? null,
        }),
      )
      writes.created.push(row)
      maybeFail('createConversation')
      return id
    },
    async updateConversation(id, patch) {
      maybeFail('updateConversation')
      writes.updated.push([id, patch])
      const c = convs.find((x) => x.id === id)
      if (c) {
        if (patch.status) c.status = patch.status
        if (patch.last_message_at) c.last_message_at = patch.last_message_at
        if (patch.message_count !== undefined) c.message_count = patch.message_count
        if (patch.last_message_direction !== undefined) c.last_message_direction = patch.last_message_direction
      }
    },
    async markMessage(id, convId) {
      maybeFail('markMessage')
      writes.marked.push([id, convId])
      processed.add(id)
    },
    async upsertLog(row) {
      writes.logs.push(row)
      logs.set(row.message_id, { attempts: row.attempts ?? 0, max_attempts: row.max_attempts ?? 3, status: row.status ?? 'pending' })
    },
    async slaCandidates(_ids, before) {
      writes.slaBefore = before
      return init.sla ?? []
    },
    async messagesBetween(clientId, after, until) {
      return init.between?.(clientId, after, until) ?? []
    },
    async markSlaBreached(ids) {
      writes.slaMarked.push(...ids)
    },
  }
  return { store, writes, convs }
}

function voter(a: Vote | Error, b: Vote | Error): VoteFn & { calls: string[] } {
  const calls: string[] = []
  const fn: VoteFn = async (which) => {
    calls.push(which)
    const v = which === 'A' ? a : b
    if (v instanceof Error) throw v
    return { vote: v, model: which === 'A' ? 'anthropic/claude-sonnet-5' : 'openai/gpt-5.6-luna', latencyMs: 10 }
  }
  return Object.assign(fn, { calls })
}

const deps = (store: CouncilStore, vote: VoteFn, now: () => Date = () => NOW) => ({ store, vote, teamNumbers: TEAM, now })

const deadLog: LogRow = { attempts: 3, max_attempts: 3, status: 'failed' }
const sla = (id: string, last = '2026-11-16T08:00:00Z', sla_breached = false): SlaCandidate => ({ id, client_id: 'c1', last_message_at: last, sla_breached })

describe('parseCouncilLimit', () => {
  it('defaults to 25 and clamps to 100', () => {
    expect(parseCouncilLimit(null)).toBe(25)
    expect(parseCouncilLimit('abc')).toBe(25)
    expect(parseCouncilLimit('0')).toBe(25)
    expect(parseCouncilLimit('10')).toBe(10)
    expect(parseCouncilLimit('500')).toBe(100)
  })
})

describe('COUNCIL_START_DATE', () => {
  it('parses an IST date to 00:00 IST; blank means no start date; anything else throws', () => {
    expect(parseCouncilStartDate('2026-10-19')).toBe('2026-10-18T18:30:00.000Z')
    expect(parseCouncilStartDate(' 2026-12-01 ')).toBe('2026-11-30T18:30:00.000Z')
    expect(parseCouncilStartDate(undefined)).toBeNull()
    expect(parseCouncilStartDate('  ')).toBeNull()
    for (const bad of ['19-10-2026', '2026-13-01', '2026-02-30', '2026-10-19T00:00', 'yes']) {
      expect(() => parseCouncilStartDate(bad)).toThrow(/COUNCIL_START_DATE/)
    }
  })
  it('only votes on messages from the start date; older unprocessed messages are left alone', async () => {
    const { store } = fakeStore({
      messages: [
        msg('old', '2026-10-18T18:29:59Z', 'Old question before the pilot'),
        msg('new', '2026-10-18T18:30:00Z', 'Please send TDS challan'),
      ],
    })
    const since = parseCouncilStartDate('2026-10-19')
    const res = await runCouncilJob({ write: false, limit: 25, since }, deps(store, voter(vote('new'), vote('new'))))
    const d = res.details as { since: string; wouldVote: { message_id: string }[] }
    expect(d.since).toBe(since)
    expect(d.wouldVote.map((m) => m.message_id)).toEqual(['new'])
    const all = await runCouncilJob({ write: false, limit: 25 }, deps(store, voter(vote('new'), vote('new'))))
    expect((all.details as { wouldVote: { message_id: string }[] }).wouldVote.map((m) => m.message_id)).toEqual(['old', 'new'])
  })
})

describe('runCouncilJob dry run', () => {
  it('without vote: lists candidates and makes no model calls (scheduled dry run costs nothing)', async () => {
    const { store, writes } = fakeStore({ messages: [msg('m1', '2026-11-16T09:00:00Z', 'Please send TDS challan')] })
    const v = voter(vote('new'), vote('new'))
    const res = await runCouncilJob({ write: false, limit: 25 }, deps(store, v))
    expect(v.calls).toHaveLength(0)
    expect(res).toMatchObject({ dryRun: true, processed: 0, written: 0, errors: [] })
    expect((res.details as { wouldVote: { message_id: string }[] }).wouldVote).toEqual([
      { message_id: 'm1', client_id: 'c1', at: '2026-11-16T09:00:00Z' },
    ])
    expect(writes.verdicts).toHaveLength(0)
  })

  it('with vote: returns decisions and writes nothing', async () => {
    const { store, writes } = fakeStore({
      messages: [msg('m1', '2026-11-16T09:00:00Z', 'Please send TDS challan')],
      sla: [sla('old-conv')],
    })
    const res = await runCouncilJob({ write: false, limit: 25, vote: true }, deps(store, voter(vote('new'), vote('new'))))
    expect(res).toMatchObject({ job: 'council', dryRun: true, processed: 1, written: 0, errors: [] })
    const details = res.details as { outcomes: { final: { decision: string } }[]; sla: { breached: string[]; slaMinutes: number } }
    expect(details.outcomes[0].final.decision).toBe('new')
    expect(details.sla).toMatchObject({ slaMinutes: 120, breached: ['old-conv'] })
    expect(writes.verdicts).toHaveLength(0)
    expect(writes.created).toHaveLength(0)
    expect(writes.marked).toHaveLength(0)
    expect(writes.logs).toHaveLength(0)
    expect(writes.slaMarked).toHaveLength(0)
    expect(writes.slaBefore).toBe('2026-11-16T10:00:00.000Z')
  })

  it('does nothing when no client has the council enabled', async () => {
    const { store } = fakeStore({ messages: [msg('m1', '2026-11-16T09:00:00Z', 'hi')], councilEnabled: false })
    const v = voter(vote('new'), vote('new'))
    const res = await runCouncilJob({ write: false, limit: 25, vote: true }, deps(store, v))
    expect(res.processed).toBe(0)
    expect(v.calls).toHaveLength(0)
  })
})

describe('runCouncilJob write mode', () => {
  it('new: opens the ticket, then inserts the verdict linked to it, then marks the message', async () => {
    const { store, writes } = fakeStore({ messages: [msg('m1', '2026-11-16T09:00:00Z', 'Please send TDS challan')] })
    const res = await runCouncilJob(
      { write: true, limit: 25 },
      deps(store, voter(vote('new', null, { tag: 'complaint', fault: 'us' }), vote('new'))),
    )
    expect(res).toMatchObject({ dryRun: false, processed: 1, written: 1, errors: [] })
    expect(writes.verdicts[0]).toMatchObject({
      message_id: 'm1',
      claude_model: 'anthropic/claude-sonnet-5',
      gpt_model: 'openai/gpt-5.6-luna',
      claude_decision: 'new',
      gpt_decision: 'new',
      final_decision: 'new',
      final_conv_id: 'new-1',
    })
    // agreed is a generated column in the database: never sent on insert.
    expect(writes.verdicts[0]).not.toHaveProperty('agreed')
    expect(writes.created[0]).toMatchObject({
      client_id: 'c1',
      opened_by: 'incoming',
      va_id: 'va-1',
      tag: 'complaint',
      fault: 'us',
      status: 'open',
      title: 'TDS challan',
      message_count: 1,
      last_message_direction: 'incoming',
    })
    expect(writes.marked).toEqual([['m1', 'new-1']])
    expect(writes.logs[0]).toMatchObject({ message_id: 'm1', attempts: 1, status: 'done', error: null })
  })

  it('continue: bumps count, last message and summary, using the effective direction', async () => {
    const { store, writes } = fakeStore({
      messages: [msg('m1', '2026-11-16T09:00:00Z', 'Filed, sharing ack', { sender_phone: '+919876543210' })],
      conversations: [conv('conv-1')],
    })
    await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(vote('continue', 'conv-1'), vote('new'))))
    expect(writes.verdicts[0]).toMatchObject({ final_decision: 'continue', final_conv_id: 'conv-1' })
    expect(writes.updated[0]).toEqual([
      'conv-1',
      expect.objectContaining({
        last_message_at: '2026-11-16T09:00:00Z',
        last_message_direction: 'outgoing',
        message_count: 4,
        summary: 'Client asked for TDS challan.',
      }),
    ])
    expect(writes.marked).toEqual([['m1', 'conv-1']])
  })

  it('close: sets status closed and closed_at only when both agree', async () => {
    const { store, writes } = fakeStore({
      messages: [msg('m1', '2026-11-16T09:00:00Z', 'Got it, all sorted')],
      conversations: [conv('conv-1')],
    })
    await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(vote('close', 'conv-1'), vote('close', 'conv-1'))))
    expect(writes.updated[0][1]).toMatchObject({ status: 'closed', closed_at: '2026-11-16T09:00:00Z' })
  })

  it('reopen: sets status open and clears closed_at', async () => {
    const { store, writes } = fakeStore({
      messages: [msg('m1', '2026-11-16T09:00:00Z', 'This is still not filed')],
      conversations: [conv('conv-9', { status: 'closed', closed_at: '2026-11-12T10:00:00Z' })],
    })
    await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(vote('reopen', 'conv-9'), vote('reopen', 'conv-9'))))
    expect(writes.updated[0][1]).toMatchObject({ status: 'open', closed_at: null })
  })

  it('treats an invented target id as no_action and still marks the message processed', async () => {
    const { store, writes } = fakeStore({ messages: [msg('m1', '2026-11-16T09:00:00Z', 'ok')], conversations: [conv('conv-1')] })
    await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(vote('close', 'fake'), vote('close', 'fake'))))
    expect(writes.verdicts[0]).toMatchObject({ claude_decision: 'no_action', final_decision: 'no_action' })
    expect(writes.updated).toHaveLength(0)
    expect(writes.marked).toEqual([['m1', null]])
  })

  it('a second message in the same batch can continue the ticket the first one opened', async () => {
    const { store, writes } = fakeStore({
      messages: [msg('m1', '2026-11-16T09:00:00Z', 'Need GST help'), msg('m2', '2026-11-16T09:05:00Z', 'Also attaching the bills')],
    })
    let n = 0
    const v: VoteFn = async (which) => {
      n++
      const d = n <= 2 ? vote('new') : vote('continue', 'new-1')
      return { vote: d, model: which, latencyMs: 1 }
    }
    const res = await runCouncilJob({ write: true, limit: 25 }, deps(store, v))
    expect(res.written).toBe(2)
    expect(writes.created).toHaveLength(1)
    expect(writes.marked).toEqual([
      ['m1', 'new-1'],
      ['m2', 'new-1'],
    ])
  })

  it('retries a failing model once, then logs the failure without marking the message', async () => {
    const { store, writes } = fakeStore({
      messages: [msg('m1', '2026-11-16T09:00:00Z', 'hello')],
      logs: new Map([['m1', { attempts: 1, max_attempts: 3, status: 'failed' }]]),
    })
    const v = voter(vote('new'), new Error('timeout'))
    const res = await runCouncilJob({ write: true, limit: 25 }, deps(store, v))
    expect(v.calls.filter((c) => c === 'B')).toHaveLength(2)
    expect(res.written).toBe(0)
    expect(res.errors[0]).toMatch(/m1: timeout/)
    expect(writes.verdicts).toHaveLength(0)
    expect(writes.marked).toHaveLength(0)
    expect(writes.logs[0]).toMatchObject({ message_id: 'm1', attempts: 2, status: 'failed', error: 'timeout' })
  })

  it('skips messages that already have a no_action verdict and marks them processed', async () => {
    const { store, writes } = fakeStore({
      messages: [msg('m1', '2026-11-16T09:00:00Z', 'hello')],
      verdicts: new Map([['m1', { final_decision: 'no_action', final_conv_id: null }]]),
    })
    const v = voter(vote('new'), vote('new'))
    const res = await runCouncilJob({ write: true, limit: 25 }, deps(store, v))
    expect(v.calls).toHaveLength(0)
    expect(res.processed).toBe(0)
    expect(writes.verdicts).toHaveLength(0)
    expect(writes.marked).toEqual([['m1', null]])
  })

  it('skips messages that have used up their attempts', async () => {
    const { store } = fakeStore({
      messages: [msg('m1', '2026-11-16T09:00:00Z', 'hello'), msg('m2', '2026-11-16T09:01:00Z', 'next')],
      logs: new Map([['m1', deadLog]]),
    })
    const res = await runCouncilJob({ write: false, limit: 1, vote: true }, deps(store, voter(vote('new'), vote('new'))))
    expect(res.processed).toBe(1)
    expect((res.details as { outcomes: { message_id: string }[] }).outcomes[0].message_id).toBe('m2')
  })

  it('marks SLA breaches in write mode', async () => {
    const { store, writes } = fakeStore({ messages: [], sla: [sla('conv-a'), sla('conv-b')] })
    await runCouncilJob({ write: true, limit: 25 }, deps(store, vi.fn()))
    expect(writes.slaMarked).toEqual(['conv-a', 'conv-b'])
  })
})

describe('runCouncilJob queue with dead messages', () => {
  it('pages past more than limit x 3 dead messages at the head and still votes on newer ones', async () => {
    const deadCount = 400
    const messages = [
      ...Array.from({ length: deadCount }, (_, i) => msg(`d${i}`, new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(), 'x')),
      msg('live-1', '2026-11-16T09:00:00Z', 'new question'),
      msg('live-2', '2026-11-16T09:01:00Z', 'another'),
    ]
    const logs = new Map(messages.slice(0, deadCount).map((m) => [m.message_id, deadLog]))
    const { store, writes } = fakeStore({ messages, logs })
    const res = await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(vote('no_action'), vote('no_action'))))
    expect(res.processed).toBe(2)
    expect(res.written).toBe(2)
    expect(res.errors).toEqual([])
    expect(writes.marked.map(([id]) => id)).toEqual(['live-1', 'live-2'])
    expect(writes.pageCalls).toBe(2)
  })

  it('reports an error when the page cap is reached with only dead messages', async () => {
    const total = CANDIDATE_PAGE * MAX_CANDIDATE_PAGES + 5
    const messages = Array.from({ length: total }, (_, i) => msg(`d${i}`, new Date(Date.UTC(2026, 9, 1) + i * 60_000).toISOString(), 'x'))
    const { store } = fakeStore({ messages, logs: new Map(messages.map((m) => [m.message_id, deadLog])) })
    const v = voter(vote('new'), vote('new'))
    const res = await runCouncilJob({ write: true, limit: 25 }, deps(store, v))
    expect(v.calls).toHaveLength(0)
    expect(res.processed).toBe(0)
    expect(res.errors[0]).toMatch(/used up their retries/)
  })
})

describe('runCouncilJob partial failures', () => {
  it('updateConversation fails once: the next run re-applies the stored close before marking the message', async () => {
    const { store, writes, convs } = fakeStore({
      messages: [msg('m1', '2026-11-16T09:00:00Z', 'All sorted, thanks'), msg('m2', '2026-11-16T09:10:00Z', 'One more thing')],
      conversations: [conv('conv-1')],
      failOnce: ['updateConversation'],
    })
    const v = voter(vote('close', 'conv-1'), vote('close', 'conv-1'))
    const first = await runCouncilJob({ write: true, limit: 25 }, deps(store, v))
    expect(first.errors[0]).toMatch(/m1: updateConversation timed out/)
    expect(writes.verdicts).toHaveLength(1)
    expect(writes.marked).toHaveLength(0)
    // m2 waits so the next run sees m1 first and decisions stay in order
    expect((first.details as { skipped: { message_id: string; reason: string }[] }).skipped).toContainEqual({
      message_id: 'm2',
      reason: 'an earlier message of this client failed in this run',
    })

    const second = await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(vote('no_action'), vote('no_action'))))
    expect(second.errors).toEqual([])
    expect(writes.updated[0]).toEqual(['conv-1', expect.objectContaining({ status: 'closed', closed_at: '2026-11-16T09:00:00Z', message_count: 4 })])
    expect(convs.find((c) => c.id === 'conv-1')?.status).toBe('closed')
    expect(writes.marked).toEqual([
      ['m1', 'conv-1'],
      ['m2', null],
    ])
    expect(writes.verdicts).toHaveLength(2) // m1 once, m2 once
  })

  it('does not apply a stored decision twice when only marking the message failed', async () => {
    const { store, writes } = fakeStore({
      messages: [msg('m1', '2026-11-16T09:00:00Z', 'Sharing the bills')],
      conversations: [conv('conv-1')],
      failOnce: ['markMessage'],
    })
    await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(vote('continue', 'conv-1'), vote('continue', 'conv-1'))))
    expect(writes.updated).toHaveLength(1)
    await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(vote('new'), vote('new'))))
    expect(writes.updated).toHaveLength(1)
    expect(writes.marked).toEqual([['m1', 'conv-1']])
  })

  it('createConversation fails after the insert: no verdict, and the re-vote reuses that ticket', async () => {
    const { store, writes } = fakeStore({
      messages: [msg('m1', '2026-11-16T09:00:00Z', 'Need a GST registration')],
      failOnce: ['createConversation'],
    })
    const first = await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(vote('new'), vote('new'))))
    expect(first.errors[0]).toMatch(/createConversation timed out/)
    expect(writes.verdicts).toHaveLength(0)
    expect(writes.marked).toHaveLength(0)

    // The orphan ticket is found by client + opened_at and reused, so there is still one ticket.
    const { store: store2, writes: writes2 } = fakeStore({
      messages: [msg('m1', '2026-11-16T09:00:00Z', 'Need a GST registration')],
      orphan: 'new-1',
    })
    await runCouncilJob({ write: true, limit: 25 }, deps(store2, voter(vote('new'), vote('new'))))
    expect(writes2.created).toHaveLength(0)
    expect(writes2.verdicts[0]).toMatchObject({ final_decision: 'new', final_conv_id: 'new-1' })
    expect(writes2.marked).toEqual([['m1', 'new-1']])
  })
})

describe('runCouncilJob time budget', () => {
  it('stops taking new messages after the budget and still runs SLA marking', async () => {
    let t = NOW.getTime()
    const now = () => new Date(t)
    const v: VoteFn = async (which) => {
      t += 60_000 // each model call takes a minute of fake time
      return { vote: vote('no_action'), model: which, latencyMs: 60_000 }
    }
    const { store, writes } = fakeStore({
      messages: [1, 2, 3, 4, 5].map((i) => msg(`m${i}`, `2026-11-16T09:0${i}:00Z`, 'x')),
      sla: [sla('conv-a')],
    })
    const res = await runCouncilJob({ write: true, limit: 25, budgetMs: 150_000 }, deps(store, v, now))
    expect(res.processed).toBe(2)
    expect((res.details as { stoppedEarly: { remaining: number } }).stoppedEarly).toEqual({ remaining: 3 })
    expect(writes.slaMarked).toEqual(['conv-a'])
  })
})

describe('runCouncilJob SLA', () => {
  it('does not flag a ticket the team replied to in time, even when the reply is not on the ticket', async () => {
    const { store, writes } = fakeStore({
      messages: [],
      sla: [sla('answered', '2026-11-16T08:00:00Z'), sla('late', '2026-11-16T07:00:00Z'), sla('silent', '2026-11-16T06:00:00Z')],
      between: (_c, after) =>
        after === '2026-11-16T08:00:00Z'
          ? [{ direction: 'incoming', sender_phone: '+91 98765 43210' }] // stored incoming, but a team number
          : after === '2026-11-16T07:00:00Z'
            ? [{ direction: 'incoming', sender_phone: '+91 99999 00000' }] // the client again, no reply
            : [],
    })
    const res = await runCouncilJob({ write: true, limit: 25 }, deps(store, vi.fn()))
    expect(writes.slaMarked).toEqual(['late', 'silent'])
    expect((res.details as { sla: { answeredInTime: string[] } }).sla.answeredInTime).toEqual(['answered'])
  })

  it('clears an old flag once the team has answered the last client message in time', async () => {
    const init = {
      messages: [],
      sla: [sla('stale', '2026-11-16T08:00:00Z', true), sla('still-late', '2026-11-16T07:00:00Z', true)],
      between: (_c: string, after: string) => (after === '2026-11-16T08:00:00Z' ? [{ direction: 'outgoing', sender_phone: null }] : []),
    }
    const { store, writes } = fakeStore(init)
    const res = await runCouncilJob({ write: true, limit: 25 }, deps(store, vi.fn()))
    expect(writes.updated).toEqual([['stale', { sla_breached: false, updated_at: NOW.toISOString() }]])
    expect(writes.slaMarked).toEqual([]) // already flagged: not written again
    expect((res.details as { sla: object }).sla).toMatchObject({ breached: [], cleared: ['stale'] })

    const dry = fakeStore(init)
    await runCouncilJob({ write: false, limit: 25 }, deps(dry.store, vi.fn()))
    expect(dry.writes.updated).toEqual([])
  })

  it('a holding reply does not clear an old flag', async () => {
    const { store, writes } = fakeStore({
      messages: [],
      sla: [sla('held', '2026-11-16T08:00:00Z', true)],
      between: () => [{ direction: 'outgoing', sender_phone: null, body: 'Will check and revert' }],
    })
    await runCouncilJob({ write: true, limit: 25 }, deps(store, vi.fn()))
    expect(writes.updated).toEqual([])
  })

  it('looks for a reply only within sla_minutes after the last client message', async () => {
    const calls: [string, string][] = []
    const { store } = fakeStore({
      messages: [],
      sla: [sla('t', '2026-11-16T08:00:00Z')],
      between: (_c, after, until) => {
        calls.push([after, until])
        return []
      },
    })
    await runCouncilJob({ write: false, limit: 25 }, deps(store, vi.fn()))
    expect(calls).toEqual([['2026-11-16T08:00:00Z', '2026-11-16T10:00:00.000Z']])
  })
})

describe('following messages', () => {
  it("shows the same sender's next lines within 2 minutes with the message, and nobody else's", async () => {
    const { store } = fakeStore({
      messages: [
        msg('m1', '2026-11-16T09:00:00Z', 'https://drive.google.com/drive/folders/abc'),
        msg('m2', '2026-11-16T09:00:47Z', 'for bank statements seperate folders'),
        msg('m3', '2026-11-16T09:00:50Z', 'unrelated line from someone else', { sender_phone: '+91 88888 00000' }),
        msg('m4', '2026-11-16T09:05:00Z', 'much later line'),
      ],
    })
    const prompts: string[] = []
    const v: VoteFn = async (which, prompt) => {
      prompts.push(prompt)
      return { vote: vote('no_action'), model: which === 'A' ? 'a' : 'b', latencyMs: 1 }
    }
    await runCouncilJob({ write: false, vote: true, limit: 25 }, deps(store, v))
    const first = prompts[0]
    expect(first).toContain('FOLLOWING MESSAGES FROM THE SAME PERSON')
    expect(first).toContain('for bank statements seperate folders')
    expect(first).not.toContain('unrelated line from someone else')
    expect(first).not.toContain('much later line')
    // The last message has nothing after it from the same person within 2 minutes: no section.
    expect(prompts[prompts.length - 1]).not.toContain('FOLLOWING MESSAGES')
  })
})

describe('automatic touches (specs/touches-v1.md)', () => {
  const TOUCH = FIRST_TOUCH_OFFICE.question
  // Our touch comes back through va-bot from the senior's office number: a team number, stored outgoing.
  const touchMsg = (id: string, at: string) =>
    msg(id, at, TOUCH, { direction: 'outgoing', sender_phone: '+91 98765 43210', sender_name: 'Office' })

  it('never votes on an automatic touch: marks it processed with no verdict and no ticket change', async () => {
    const { store, writes } = fakeStore({
      messages: [msg('q', '2026-11-16T09:00:00Z', 'Can you share the GST working?'), touchMsg('t', '2026-11-16T09:05:00Z')],
    })
    const prompts: string[] = []
    const v: VoteFn & { calls: string[] } = Object.assign(
      async (which: 'A' | 'B', prompt: string) => {
        v.calls.push(which)
        prompts.push(prompt)
        return { vote: vote('new'), model: which, latencyMs: 1 }
      },
      { calls: [] as string[] },
    )
    const res = await runCouncilJob({ write: true, limit: 25 }, deps(store, v))
    expect(res.errors).toEqual([])
    expect(v.calls).toEqual(['A', 'B']) // the client message only
    expect(prompts.every((p) => !p.includes('We are checking this'))).toBe(true)
    expect(writes.verdicts.map((x) => x.message_id)).toEqual(['q'])
    expect(writes.created).toHaveLength(1)
    expect(writes.created[0]).toMatchObject({ opened_by: 'incoming', last_message_direction: 'incoming' })
    expect(writes.updated).toEqual([])
    expect(writes.marked).toContainEqual(['t', null])
    expect(res.processed).toBe(1)
    expect((res.details as { autoTouches: string[] }).autoTouches).toEqual(['t'])
  })

  it('a dry run lists the touch apart and would not vote on it', async () => {
    const { store, writes } = fakeStore({
      messages: [msg('q', '2026-11-16T09:00:00Z', 'Please send TDS challan'), touchMsg('t', '2026-11-16T09:05:00Z')],
    })
    const res = await runCouncilJob({ write: false, limit: 25 }, deps(store, voter(vote('new'), vote('new'))))
    const d = res.details as { wouldVote: { message_id: string }[]; autoTouches: string[] }
    expect(d.wouldVote.map((m) => m.message_id)).toEqual(['q'])
    expect(d.autoTouches).toEqual(['t'])
    expect(writes.marked).toEqual([])
  })

  it('leaves automatic touches out of the context of the next client message', async () => {
    const { store, writes } = fakeStore({
      messages: [touchMsg('t', '2026-11-16T09:05:00Z'), msg('q2', '2026-11-16T09:10:00Z', 'Also the TDS challan please')],
    })
    const prompts: string[] = []
    const v: VoteFn = async (which, prompt) => {
      prompts.push(prompt)
      return { vote: vote('no_action'), model: which, latencyMs: 1 }
    }
    await runCouncilJob({ write: true, limit: 25 }, deps(store, v))
    expect(prompts).toHaveLength(2)
    expect(prompts.every((p) => !p.includes('We are checking this'))).toBe(true)
    expect(writes.verdicts.map((x) => x.message_id)).toEqual(['q2'])
  })

  it('an automatic touch is not a team reply for SLA: the ticket is still flagged', async () => {
    const { store, writes } = fakeStore({
      messages: [],
      sla: [sla('touched', '2026-11-16T08:00:00Z'), sla('answered', '2026-11-16T07:00:00Z')],
      between: (_c, after) =>
        after === '2026-11-16T08:00:00Z'
          ? [{ direction: 'outgoing', sender_phone: '+91 98765 43210', body: TOUCH }]
          : [
              { direction: 'outgoing', sender_phone: '+91 98765 43210', body: TOUCH },
              { direction: 'outgoing', sender_phone: '+91 98765 43210', body: 'Filed, ARN shared above' },
            ],
    })
    await runCouncilJob({ write: true, limit: 25 }, deps(store, vi.fn()))
    expect(writes.slaMarked).toEqual(['touched'])
  })
})

describe('payment bill tickets (specs/payment-bill-tickets.md)', () => {
  const last = { last_message_at: '2026-11-14T10:00:00Z', last_message_direction: 'incoming' }
  const unpaid = { id: 'bill-unpaid', sla_breached: true, ...last, bill: { period: '2026-11-01', quote: 'QT-000900', paidAt: null } }
  const paid = { id: 'bill-paid', sla_breached: false, ...last, bill: { period: '2026-11-01', quote: 'QT-000901', paidAt: '2026-11-15T06:00:00Z' } }
  // Paid on 15 Nov, then the client asked something on 16 Nov: the team must see it, so it is not closed.
  const wroteAfter = {
    id: 'bill-paid-then-question', sla_breached: false, last_message_at: '2026-11-16T09:00:00Z', last_message_direction: 'incoming',
    bill: { period: '2026-11-01', quote: 'QT-000902', paidAt: '2026-11-15T06:00:00Z' },
  }
  const setup = () => {
    const f = fakeStore({ messages: [], sla: [sla('bill-unpaid'), sla('work-ticket')] })
    f.store.openBillTickets = async () => [unpaid, paid, wroteAfter]
    return f
  }

  it('write: closes the paid bill at the payment time, clears the SLA flag on the unpaid one, never marks it late', async () => {
    const { store, writes } = setup()
    const r = await runCouncilJob({ write: true, limit: 5 }, deps(store, voter(vote('no_action'), vote('no_action'))))
    expect(writes.updated).toEqual([
      ['bill-unpaid', { sla_breached: false, updated_at: NOW.toISOString() }],
      ['bill-paid', { status: 'closed', closed_at: '2026-11-15T06:00:00Z', updated_at: NOW.toISOString() }],
    ])
    expect(writes.slaMarked).toEqual(['work-ticket'])
    expect(r.details).toMatchObject({
      bills: { closedPaid: ['bill-paid'], unpaid: ['bill-unpaid'], slaCleared: ['bill-unpaid'], paidButClientWrote: ['bill-paid-then-question'] },
    })
  })

  it('dry run: reports the same and writes nothing', async () => {
    const { store, writes } = setup()
    const r = await runCouncilJob({ write: false, limit: 5 }, deps(store, voter(vote('no_action'), vote('no_action'))))
    expect(writes.updated).toEqual([])
    expect(writes.slaMarked).toEqual([])
    expect(r.details).toMatchObject({ bills: { closedPaid: ['bill-paid'], unpaid: ['bill-unpaid'] } })
  })

  it('a failed bill read is reported and the SLA step still runs', async () => {
    const { store, writes } = setup()
    store.openBillTickets = async () => {
      throw new Error('renewal_jobs timed out')
    }
    const r = await runCouncilJob({ write: true, limit: 5 }, deps(store, voter(vote('no_action'), vote('no_action'))))
    expect(r.errors).toContain('bills: renewal_jobs timed out')
    expect(writes.slaMarked).toEqual(['bill-unpaid', 'work-ticket'])
  })
})

describe('whose turn after a message (specs/ticket-reply-state.md)', () => {
  const TEAM_PHONE = '+91 98765 43210'

  it('a client message after our reply starts a new wait: the old SLA flag is cleared', async () => {
    for (const prev of ['outgoing', 'incoming'] as const) {
      const { store, writes } = fakeStore({
        messages: [msg('m1', '2026-11-16T09:00:00Z', 'Please also send the October invoice register')],
        conversations: [conv('conv-1', { last_message_direction: prev })],
      })
      const v = voter(vote('continue', 'conv-1'), vote('continue', 'conv-1'))
      await runCouncilJob({ write: true, limit: 25 }, deps(store, v))
      const patch = writes.updated[0][1]
      if (prev === 'outgoing') expect(patch).toMatchObject({ last_message_direction: 'incoming', sla_breached: false })
      else expect(patch).not.toHaveProperty('sla_breached') // a chase in the same wait keeps the breach
    }
  })

  it('a chase after only a holding reply keeps the breach; a reopened ticket starts afresh', async () => {
    const team = msg('t1', '2026-11-16T08:30:00Z', 'Will check and revert', { direction: 'outgoing', sender_phone: TEAM_PHONE, conversation_id: 'conv-1' })
    const chase = () => msg('m1', '2026-11-16T09:00:00Z', 'Please share the October invoice register today')
    const held = fakeStore({ messages: [team, chase()], conversations: [conv('conv-1', { last_message_direction: 'incoming' })] })
    await runCouncilJob({ write: true, limit: 25 }, deps(held.store, voter(vote('continue', 'conv-1'), vote('continue', 'conv-1'))))
    expect(held.writes.updated.map(([, p]) => p.last_message_direction)).toEqual(['outgoing', 'incoming'])
    expect(held.writes.updated[1][1]).not.toHaveProperty('sla_breached')

    const closed = conv('conv-1', { status: 'closed', closed_at: '2026-11-15T09:00:00Z', last_message_direction: 'incoming' })
    const again = fakeStore({ messages: [chase()], conversations: [closed] })
    await runCouncilJob({ write: true, limit: 25 }, deps(again.store, voter(vote('reopen', 'conv-1'), vote('reopen', 'conv-1'))))
    expect(again.writes.updated[0][1]).toMatchObject({ status: 'open', sla_breached: false })
  })

  it('a client ack on a ticket waiting on the client adds to it but keeps the direction', async () => {
    const { store, writes, convs } = fakeStore({
      messages: [msg('m1', '2026-11-16T09:00:00Z', 'Ok thanks')],
      conversations: [conv('conv-1')], // last message from our team
    })
    await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(vote('continue', 'conv-1'), vote('continue', 'conv-1'))))
    const [, patch] = writes.updated[0]
    expect(patch).toMatchObject({ last_message_at: '2026-11-16T09:00:00Z', message_count: 4 })
    expect(patch).not.toHaveProperty('last_message_direction')
    expect(convs.find((c) => c.id === 'conv-1')?.last_message_direction).toBe('outgoing')
  })

  /** A message already filed on conv-1. */
  const onTicket = (id: string, at: string, body: string, ours = false) =>
    msg(id, at, body, { conversation_id: 'conv-1', ...(ours ? { sender_phone: '9876543210' } : {}) })

  it('a message saved late does not change a turn settled later (23 Dec 2026, AJ Metalware escalated at 4:05 AM)', async () => {
    // Our reply (16:13) is already the ticket's last message; the nightly catch-up then saves the client's 12:48 message.
    const reply = '2026-11-15T10:43:00Z'
    const late = msg('m1', '2026-11-15T07:18:00Z', 'n give all sale n purchase figure')
    const convs = [conv('conv-1', { last_message_at: reply, last_message_direction: 'outgoing' })]
    const { store, writes } = fakeStore({ messages: [late, onTicket('r1', reply, 'Shared both figures', true)], conversations: convs })
    await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(vote('continue', 'conv-1'), vote('continue', 'conv-1'))))
    expect(writes.updated[0][1]).toMatchObject({ last_message_at: reply, message_count: 4 })
    expect(writes.updated[0][1]).not.toHaveProperty('last_message_direction')
    expect(writes.updated[0][1]).not.toHaveProperty('sla_breached')

    // The other way round: our earlier reply saved late does not hide the client's newer message.
    const ours = msg('m2', '2026-11-15T07:18:00Z', 'Sharing the GSTR-1 now', { sender_phone: '9876543210' })
    const waiting = fakeStore({ messages: [ours, onTicket('r2', reply, 'Please file the 3B also')], conversations: [conv('conv-1', { last_message_at: reply, last_message_direction: 'incoming' })] })
    await runCouncilJob({ write: true, limit: 25 }, deps(waiting.store, voter(vote('continue', 'conv-1'), vote('continue', 'conv-1'))))
    expect(waiting.writes.updated[0][1]).not.toHaveProperty('last_message_direction')
  })

  it("a late request nobody answered still puts the ticket on us, also when the client's later Thanks was filed first", async () => {
    // Our reply 10:00, the request 14:00 (missed live), "Thanks" 15:00 kept the turn with us having replied.
    const convs = [conv('conv-1', { last_message_at: '2026-11-15T09:30:00Z', last_message_direction: 'outgoing' })]
    const late = msg('m1', '2026-11-15T08:30:00Z', 'Please file the 3B')
    const { store, writes } = fakeStore({ messages: [late, onTicket('x1', '2026-11-15T09:30:00Z', 'Thanks')], conversations: convs })
    await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(vote('continue', 'conv-1'), vote('continue', 'conv-1'))))
    expect(writes.updated[0][1]).toMatchObject({ last_message_direction: 'incoming', last_message_at: '2026-11-15T09:30:00Z' })
  })

  it('our late reply takes the ticket off us when the client only said thanks after it', async () => {
    const convs = [conv('conv-1', { last_message_at: '2026-11-15T09:30:00Z', last_message_direction: 'incoming' })]
    const late = msg('m1', '2026-11-15T08:30:00Z', 'GSTR-3B is filed', { sender_phone: '9876543210' })
    const { store, writes } = fakeStore({ messages: [late, onTicket('x1', '2026-11-15T09:30:00Z', 'Thanks')], conversations: convs })
    await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(vote('continue', 'conv-1'), vote('continue', 'conv-1'))))
    expect(writes.updated[0][1]).toMatchObject({ last_message_direction: 'outgoing' })
  })

  it('a client promise keeps the direction on continue, close and reopen', async () => {
    for (const [decision, status] of [['continue', 'open'], ['close', 'open'], ['reopen', 'closed']] as const) {
      const { store, writes } = fakeStore({
        messages: [msg('m1', '2026-11-16T09:00:00Z', 'Will share the bank statement by Friday')],
        conversations: [conv('conv-1', { status, closed_at: status === 'closed' ? '2026-11-12T10:00:00Z' : null })],
      })
      await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(vote(decision, 'conv-1'), vote(decision, 'conv-1'))))
      expect(writes.updated[0][1]).toMatchObject({ message_count: 4 })
      expect(writes.updated[0][1]).not.toHaveProperty('last_message_direction')
    }
  })

  it('a client question still puts the ticket on us', async () => {
    const { store, writes } = fakeStore({
      messages: [msg('m1', '2026-11-16T09:00:00Z', 'Done? Please confirm the GST amount')],
      conversations: [conv('conv-1')],
    })
    await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(vote('continue', 'conv-1'), vote('continue', 'conv-1'))))
    expect(writes.updated[0][1]).toMatchObject({ last_message_direction: 'incoming' })
  })

  it('a new ticket opened by a client promise still starts as incoming', async () => {
    const { store, writes } = fakeStore({ messages: [msg('m1', '2026-11-16T09:00:00Z', 'We will update you asap.')] })
    await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(vote('new'), vote('new'))))
    expect(writes.created[0]).toMatchObject({ opened_by: 'incoming', last_message_direction: 'incoming' })
  })

  describe('a bare yes or ok answering our question (keepsTurnAfter)', () => {
    const team = (id: string, at: string, body: string, conversation_id: string | null) =>
      msg(id, at, body, { sender_phone: TEAM_PHONE, direction: 'outgoing', conversation_id })
    const run = async (body: string, recent: PendingMessage[]) => {
      const { store, writes } = fakeStore({ messages: [msg('m1', '2026-11-16T09:00:00Z', body)], conversations: [conv('conv-1')] })
      store.recentMessages = async () => recent
      await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(vote('continue', 'conv-1'), vote('continue', 'conv-1'))))
      return writes.updated[0][1]
    }

    it('"Yes" after our question on the ticket puts it on us', async () => {
      const patch = await run('Yes', [team('t1', '2026-11-16T08:00:00Z', 'Shall we file GSTR-1 for Nov?', 'conv-1')])
      expect(patch).toMatchObject({ last_message_direction: 'incoming' })
    })

    it('"theek hai" after our request just before it in the chat (on no ticket) puts it on us', async () => {
      const patch = await run('theek hai', [
        team('t0', '2026-11-16T07:00:00Z', 'GSTR-3B filed', 'conv-1'),
        team('t1', '2026-11-16T08:00:00Z', 'Please confirm the TDS amount', null),
      ])
      expect(patch).toMatchObject({ last_message_direction: 'incoming' })
    })

    it('"Thanks" or a promise after our question keeps the turn', async () => {
      const ask = [team('t1', '2026-11-16T08:00:00Z', 'Please share the bank statement', 'conv-1')]
      expect(await run('Thanks', ask)).not.toHaveProperty('last_message_direction')
      expect(await run('Will share by Friday', ask)).not.toHaveProperty('last_message_direction')
    })

    it('"Ok" after a team message that asks nothing keeps the turn', async () => {
      const patch = await run('Ok', [team('t1', '2026-11-16T08:00:00Z', 'GSTR-3B filed, ARN attached', 'conv-1')])
      expect(patch).not.toHaveProperty('last_message_direction')
    })

    it('our automatic touch after our question does not hide the question', async () => {
      const patch = await run('Ok', [
        team('t0', '2026-11-16T07:00:00Z', 'Can you share the Nov sales register?', 'conv-1'),
        team('t1', '2026-11-16T08:00:00Z', FIRST_TOUCH_OFFICE.question, null),
      ])
      expect(patch).toMatchObject({ last_message_direction: 'incoming' })
    })
  })

  it('re-applying a stored decision for a client ack also keeps the direction', async () => {
    const { store, writes } = fakeStore({
      messages: [msg('m1', '2026-11-16T09:00:00Z', 'Payment done')],
      conversations: [conv('conv-1')],
      verdicts: new Map([['m1', { final_decision: 'continue', final_conv_id: 'conv-1' }]]),
    })
    await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(vote('no_action'), vote('no_action'))))
    expect(writes.updated[0][1]).toMatchObject({ message_count: 4 })
    expect(writes.updated[0][1]).not.toHaveProperty('last_message_direction')
  })

  describe('team reply split across two tickets', () => {
    const setup = (sender: string | null, direction: 'incoming' | 'outgoing') =>
      fakeStore({
        messages: [msg('m1', '2026-11-16T09:00:00Z', 'GSTR-3B filed, ARN shared above', { sender_phone: sender, direction })],
        conversations: [
          conv('waiting', { last_message_direction: 'incoming', last_message_at: '2026-11-15T10:00:00Z' }),
          conv('answered', { last_message_direction: 'outgoing', last_message_at: '2026-11-15T12:00:00Z' }),
        ],
      })
    const split = () => voter(vote('continue', 'answered', { summary: 'A summary' }), vote('continue', 'waiting', { summary: 'B summary' }))

    it('links the reply to the ticket waiting on us and records the rule', async () => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => {})
      const { store, writes } = setup(TEAM_PHONE, 'outgoing')
      const res = await runCouncilJob({ write: true, limit: 25 }, deps(store, split()))
      expect(writes.verdicts[0]).toMatchObject({
        claude_decision: 'continue', claude_target_conv_id: 'answered',
        gpt_decision: 'continue', gpt_target_conv_id: 'waiting',
        final_decision: 'continue', final_conv_id: 'waiting',
      })
      expect(writes.updated).toEqual([
        ['waiting', expect.objectContaining({ last_message_direction: 'outgoing', message_count: 4, summary: 'B summary' })],
      ])
      expect(writes.marked).toEqual([['m1', 'waiting']])
      const outcome = (res.details as { outcomes: { final: { rule: string } }[] }).outcomes[0]
      expect(outcome.final.rule).toMatch(/team reply: the ticket waiting on us/)
      expect(info).toHaveBeenCalledWith(expect.stringContaining('m1'))
      info.mockRestore()
    })

    it('uses the effective direction: a team number stored as incoming is still a team reply', async () => {
      const { store, writes } = setup(TEAM_PHONE, 'incoming')
      vi.spyOn(console, 'info').mockImplementation(() => {})
      await runCouncilJob({ write: true, limit: 25 }, deps(store, split()))
      expect(writes.verdicts[0]).toMatchObject({ final_decision: 'continue', final_conv_id: 'waiting' })
      vi.restoreAllMocks()
    })

    it('a client message split the same way stays no_action', async () => {
      const { store, writes } = setup('+91 99999 00000', 'incoming')
      await runCouncilJob({ write: true, limit: 25 }, deps(store, split()))
      expect(writes.verdicts[0]).toMatchObject({ final_decision: 'no_action', final_conv_id: null })
      expect(writes.updated).toEqual([])
    })

    it('continue on one and close on the other: links it to the ticket waiting on us and leaves both open', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const { store, writes } = setup(TEAM_PHONE, 'outgoing')
      await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(vote('continue', 'answered'), vote('close', 'waiting', { summary: 'All delivered' }))))
      expect(writes.verdicts[0]).toMatchObject({ final_decision: 'continue', final_conv_id: 'waiting' })
      expect(writes.updated).toEqual([['waiting', expect.objectContaining({ last_message_direction: 'outgoing' })]])
      expect(writes.updated[0][1]).not.toHaveProperty('status')
      // The ticket stays open, so the close voter's "done" summary must not be written to it.
      expect(writes.updated[0][1]).not.toHaveProperty('summary')
      vi.restoreAllMocks()
    })
  })

  describe('a client asks for a call (specs/call-requests.md)', () => {
    const ask = (body: string, extra: Partial<PendingMessage> = {}, conversations: ReturnType<typeof conv>[] = []) =>
      fakeStore({ messages: [msg('m1', '2026-11-16T09:00:00Z', body, extra)], conversations })
    const chitChat = () => vote('no_action', null, { title: '', summary: '' })

    it('opens a ticket even when both models call it chit chat', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const { store, writes } = ask('U r available for call')
      await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(chitChat(), chitChat())))
      expect(writes.created).toEqual([
        expect.objectContaining({ title: 'Client asks for a call', summary: 'The client asked our team for a call.', last_message_direction: 'incoming', status: 'open' }),
      ])
      expect(writes.verdicts[0]).toMatchObject({ claude_decision: 'no_action', gpt_decision: 'no_action', final_decision: 'new', final_conv_id: 'new-1' })
      expect(writes.marked).toEqual([['m1', 'new-1']])
      vi.restoreAllMocks()
    })

    it('joins the open ticket one model named', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const { store, writes } = ask('Please call', {}, [conv('gst')])
      await runCouncilJob({ write: true, limit: 25 }, deps(store, voter(chitChat(), vote('continue', 'gst'))))
      expect(writes.created).toEqual([])
      expect(writes.updated).toEqual([['gst', expect.objectContaining({ last_message_direction: 'incoming' })]])
      vi.restoreAllMocks()
    })

    it('leaves our own message and other client chit chat alone', async () => {
      for (const s of [ask('Can we have a quick call?', { sender_phone: TEAM_PHONE }), ask('Will call you soon'), ask('Good morning')]) {
        await runCouncilJob({ write: true, limit: 25 }, deps(s.store, voter(chitChat(), chitChat())))
        expect(s.writes.created).toEqual([])
        expect(s.writes.verdicts[0]).toMatchObject({ final_decision: 'no_action' })
      }
    })
  })

  describe('new vs reopen', () => {
    const setup = (sender: string, direction: 'incoming' | 'outgoing') =>
      fakeStore({
        messages: [msg('m1', '2026-11-16T09:00:00Z', 'Pls release today', { sender_phone: sender, direction })],
        conversations: [conv('conv-9', { status: 'closed', closed_at: '2026-11-12T10:00:00Z' })],
      })
    const split = () => voter(vote('new'), vote('reopen', 'conv-9'))

    it('a client message reopens the closed ticket instead of being dropped', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const { store, writes } = setup('+91 99999 00000', 'incoming')
      await runCouncilJob({ write: true, limit: 25 }, deps(store, split()))
      expect(writes.verdicts[0]).toMatchObject({ final_decision: 'reopen', final_conv_id: 'conv-9' })
      expect(writes.updated).toEqual([['conv-9', expect.objectContaining({ status: 'open', closed_at: null, last_message_direction: 'incoming' })]])
      expect(writes.marked).toEqual([['m1', 'conv-9']])
      vi.restoreAllMocks()
    })

    it('a team message split the same way stays no_action', async () => {
      const { store, writes } = setup(TEAM_PHONE, 'outgoing')
      await runCouncilJob({ write: true, limit: 25 }, deps(store, split()))
      expect(writes.verdicts[0]).toMatchObject({ final_decision: 'no_action', final_conv_id: null })
      expect(writes.updated).toEqual([])
    })
  })
})
