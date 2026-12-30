import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TouchSend } from '@/lib/touches/sender'
import { runClientMessagesJob } from './job'
import { addDraft, approve, cancel, claim, emptyLedger, getMessage, type ClientMessage, type ClientMessageLedger, type ClientMessageView, type Enabled } from './ledger'
import type { ClientMessageStore, MessageClient } from './store'

const NOW = new Date('2026-12-31T06:30:00.000Z') // Thursday, 12:00 pm IST
const at = (min: number) => new Date(NOW.getTime() + min * 60_000)
const smriti = { email: 'smriti@x.in', name: 'Smriti' }
const chat = { serviceUrl: 'https://teams.example', conversationId: 'conv', activityId: 'card' }

function approved(id: string, over: Partial<ClientMessage> = {}, l: ClientMessageLedger = emptyLedger()): ClientMessageLedger {
  const draft = addDraft(id, {
    clientId: 'c1', clientName: 'Nalin', groupId: 'g1', groupName: 'Ragnayor', text: `Kindly update the data ${id}`, ownWords: true,
    sendAt: NOW.toISOString(), requestedBy: smriti, createdAt: at(-60).toISOString(), ...over,
  })(l)!
  return approve(id, smriti, chat, at(-50))(draft)!
}

function world(ledger: ClientMessageLedger | null) {
  let row = ledger ? { ledger, rev: 'r0' } : null
  let n = 0
  const group: string[] = []
  const w = {
    enabled: { clientIds: ['c1'] } as Enabled,
    client: { id: 'c1', name: 'Nalin', vaId: 'va1', groupId: 'g1', groupName: 'Ragnayor', active: true } as MessageClient,
    group,
    /** Runs once, right before the next save: someone else saves first. */
    before: null as null | ((l: ClientMessageLedger) => ClientMessageLedger | null),
    current: () => row!.ledger,
    get: (id: string) => getMessage(row!.ledger, id)!,
    store: null as unknown as ClientMessageStore,
    sender: { check: () => null as string | null, send: vi.fn(async (t: TouchSend) => (group.push(t.text), { status: 'sent' as const })) },
    tell: vi.fn<(m: ClientMessageView) => Promise<void>>(async () => {}),
  }
  w.store = {
    enabled: async () => w.enabled,
    read: async () => (row ? { ...structuredClone(row), exists: true } : null),
    save: async (next, prev) => {
      const other = w.before
      w.before = null
      if (other) {
        const l = other(row!.ledger)
        if (l) row = { ledger: l, rev: `o${++n}` }
      }
      if (row!.rev !== prev.rev) return false
      row = { ledger: structuredClone(next), rev: `r${++n}` }
      return true
    },
    client: async () => w.client,
    officeNumber: async () => '919999999999',
    countInGroup: async (_c, text) => group.filter((t) => t === text).length,
  }
  const run = (now = NOW, write = true) =>
    runClientMessagesJob({ write, now }, { store: w.store, sender: w.sender, tell: w.tell, sendPhone: () => undefined, clock: () => 0 })
  return { ...w, w, run }
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  return () => vi.restoreAllMocks()
})

describe('client messages job', () => {
  it('sends the approved text once, to the right group, then confirms it from the group and tells the person', async () => {
    const s = world(approved('m1'))
    await s.run(at(-1))
    expect(s.sender.send).not.toHaveBeenCalled() // not yet its time
    await s.run()
    expect(s.sender.send).toHaveBeenCalledTimes(1)
    expect(s.sender.send.mock.calls[0][0]).toMatchObject({ groupId: 'g1', text: 'Kindly update the data m1', officeNumber: '919999999999' })
    expect(s.w.get('m1').status).toBe('sending')
    expect(s.tell).not.toHaveBeenCalled()
    await s.run(at(1))
    expect(s.w.get('m1').status).toBe('sent')
    expect(s.tell.mock.calls.map(([m]) => m.status)).toEqual(['sent'])
    await s.run(at(2))
    await s.run(at(60))
    expect(s.sender.send).toHaveBeenCalledTimes(1)
    expect(s.tell).toHaveBeenCalledTimes(1)
  })

  it('two runs at the same time send it once', async () => {
    const s = world(approved('m1'))
    await Promise.all([s.run(), s.run(), s.run()])
    expect(s.sender.send).toHaveBeenCalledTimes(1)
  })

  it('a Cancel at the last second wins, and nothing is sent', async () => {
    const s = world(approved('m1'))
    s.w.before = cancel('m1', NOW)
    await s.run()
    expect(s.w.get('m1').status).toBe('cancelled')
    expect(s.sender.send).not.toHaveBeenCalled()
  })

  it.each(['periskope: no answer within 15 s', 'periskope: network error', 'periskope: send failed with status 502', 'periskope: send failed with status 408'])(
    'no clear answer (%s): never tried again; the group decides',
    async (error) => {
      const s = world(approved('m1'))
      s.sender.send.mockRejectedValue(new Error(error))
      await s.run()
      expect(s.w.get('m1').status).toBe('sending')
      await s.run(at(9))
      expect(s.w.get('m1').status).toBe('sending')
      await s.run(at(10))
      expect(s.w.get('m1').status).toBe('unconfirmed')
      expect(s.sender.send).toHaveBeenCalledTimes(1)
      expect(s.tell).toHaveBeenCalledTimes(1)

      const arrived = world(approved('m1'))
      arrived.sender.send.mockImplementation(async (t) => {
        arrived.group.push(t.text)
        throw new Error(error)
      })
      await arrived.run()
      await arrived.run(at(1))
      expect(arrived.w.get('m1').status).toBe('sent')
    },
  )

  it('a run that stopped right after taking the message does not lead to a second send', async () => {
    const s = world(claim('m1', NOW)(approved('m1'))!)
    await s.run(at(1))
    await s.run(at(11))
    expect(s.sender.send).not.toHaveBeenCalled()
    expect(s.w.get('m1').status).toBe('unconfirmed')
  })

  it('the same text twice: one message in the group confirms only one of them', async () => {
    const s = world(approved('m2', { text: 'Same text' }, approved('m1', { text: 'Same text' })))
    s.sender.send.mockImplementationOnce(async (t) => (s.group.push(t.text), { status: 'sent' as const })).mockRejectedValueOnce(new Error('periskope: network error'))
    await s.run()
    await s.run(at(1))
    await s.run(at(11))
    expect([s.w.get('m1').status, s.w.get('m2').status]).toEqual(['sent', 'unconfirmed'])
  })

  it('a clear refusal is not sent, and the person is told', async () => {
    const s = world(approved('m1'))
    s.sender.send.mockRejectedValue(new Error('periskope: send failed with status 400'))
    const r = await s.run()
    expect(s.w.get('m1')).toMatchObject({ status: 'not_sent', reason: 'refused', told: true })
    expect(s.tell).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(r)).not.toMatch(/Kindly|Nalin|9999/)
  })

  it('sends up to 30 minutes late, and not after that', async () => {
    const ok = world(approved('m1'))
    await ok.run(at(30))
    expect(ok.sender.send).toHaveBeenCalledTimes(1)
    const late = world(approved('m1'))
    await late.run(at(31))
    expect(late.sender.send).not.toHaveBeenCalled()
    expect(late.w.get('m1')).toMatchObject({ status: 'not_sent', reason: 'late' })
    expect(late.tell).toHaveBeenCalledTimes(1)
  })

  it.each<[string, (w: ReturnType<typeof world>['w']) => void, string]>([
    ['switched off', (w) => (w.enabled = { clientIds: [] }), 'switched_off'],
    ['client inactive', (w) => (w.client = { ...w.client, active: false }), 'client_inactive'],
    ['group changed', (w) => (w.client = { ...w.client, groupId: 'g2' }), 'group_changed'],
  ])('checks again just before sending: %s', async (_n, change, reason) => {
    const s = world(approved('m1'))
    change(s.w)
    await s.run()
    expect(s.sender.send).not.toHaveBeenCalled()
    expect(s.w.get('m1')).toMatchObject({ status: 'not_sent', reason })
    expect(s.tell).toHaveBeenCalledTimes(1)
  })

  it('a missing key stops sending for all, and the message goes when it is fixed in time', async () => {
    const s = world(approved('m1'))
    s.sender.check = () => 'PERISKOPE_API_KEY is not set'
    expect((await s.run()).errors).toEqual(['PERISKOPE_API_KEY is not set'])
    expect(s.w.get('m1').status).toBe('approved')
    s.sender.check = () => null
    await s.run(at(5))
    expect(s.sender.send).toHaveBeenCalledTimes(1)
  })

  it('a card nobody approved closes, never sends, and says so', async () => {
    const draft = addDraft('m1', { ...approved('x').messages.x, clientId: 'c1' })(emptyLedger())!
    const s = world(draft)
    await s.run()
    expect(s.sender.send).not.toHaveBeenCalled()
    expect(s.tell.mock.calls.map(([m]) => m.status)).toEqual(['expired'])
  })

  it('a damaged record stops everything', async () => {
    const s = world(null)
    const r = await s.run()
    expect(r).toMatchObject({ fatal: true, written: 0 })
    expect(s.sender.send).not.toHaveBeenCalled()
  })

  it('a dry run changes and sends nothing', async () => {
    const s = world(approved('m1'))
    const r = await s.run(NOW, false)
    expect(r).toMatchObject({ dryRun: true, processed: 1, written: 0 })
    expect(s.sender.send).not.toHaveBeenCalled()
    expect(s.w.get('m1').status).toBe('approved')
  })

  it('one bad message does not stop the next, and a failed Teams note is tried again until it goes', async () => {
    const s = world(approved('m2', {}, approved('m1')))
    s.sender.send.mockRejectedValueOnce(new Error('periskope: send failed with status 400'))
    s.tell.mockRejectedValue(new Error('teams down'))
    await s.run()
    expect(s.w.get('m1').status).toBe('not_sent')
    expect(s.group).toEqual(['Kindly update the data m2'])
    await s.run(at(2))
    expect(s.w.get('m1').told).toBeUndefined()
    s.tell.mockResolvedValue(undefined)
    for (let i = 3; i < 30; i++) await s.run(at(i))
    expect(s.tell.mock.calls.filter(([m]) => m.id === 'm1')).toHaveLength(3) // two failed, one worked
    expect(s.w.get('m1').told).toBe(true)
  })

  it('stops starting new messages when the run gets long', async () => {
    const s = world(approved('m2', {}, approved('m1')))
    let t = 0
    await runClientMessagesJob({ write: true, now: NOW }, { store: s.store, sender: s.sender, tell: s.tell, sendPhone: () => undefined, clock: () => (t += 20_000) })
    expect(s.sender.send).toHaveBeenCalledTimes(1)
  })
})
