import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppUser } from '@/lib/auth/types'
import type { OutgoingActivity, PersonalChats, TeamsConnector, TeamsChannelMap } from '@/lib/teams/types'
import {
  groupChatId,
  PERISKOPE_SEND_URL,
  periskopeSender,
  sendPhoneFromEnv,
  SHADOW_CLIENT_CHARS,
  shadowClientText,
  shadowNote,
  teamsShadowSender,
  type TouchSend,
} from './sender'

const KEY = 'test-periskope-key'
const t = (o: Partial<TouchSend> = {}): TouchSend => ({
  clientId: 'c1',
  clientName: 'Ayurpet',
  vaId: 'va1',
  groupId: '120363000000000001',
  officeNumber: '919876543210',
  text: 'Hi, thank you. We have received your request and are working on it. We will update you shortly.',
  clientText: 'Please share the P&L',
  ...o,
})

function fakeFetch(respond: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = []
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    return respond()
  }) as typeof fetch
  return { f, calls }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('periskopeSender', () => {
  it('posts the message to the group from the office number and returns unique_id', async () => {
    const { f, calls } = fakeFetch(() => Response.json({ unique_id: 'u-123' }))
    const out = await periskopeSender({ apiKey: KEY, fetch: f }).send(t())
    expect(out).toEqual({ status: 'sent', providerId: 'u-123' })
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe(PERISKOPE_SEND_URL)
    expect(calls[0].init.method).toBe('POST')
    const headers = calls[0].init.headers as Record<string, string>
    expect(headers.authorization).toBe(`Bearer ${KEY}`)
    expect(headers['x-phone']).toBe('919876543210')
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ chat_id: '120363000000000001@g.us', message: t().text })
  })

  it('reads PERISKOPE_API_KEY at call time and reports a missing key in check()', async () => {
    vi.stubEnv('PERISKOPE_API_KEY', '')
    const { f, calls } = fakeFetch(() => Response.json({}))
    const s = periskopeSender({ fetch: f })
    expect(s.check?.()).toMatch(/PERISKOPE_API_KEY/)
    await expect(s.send(t())).rejects.toThrow(/PERISKOPE_API_KEY is not set/)
    expect(calls).toEqual([])
    vi.stubEnv('PERISKOPE_API_KEY', KEY)
    expect(s.check?.()).toBeNull()
    await expect(s.send(t())).resolves.toEqual({ status: 'sent' })
  })

  it('refuses without an office number or a valid group id, before any request', async () => {
    const { f, calls } = fakeFetch(() => Response.json({}))
    const s = periskopeSender({ apiKey: KEY, fetch: f })
    await expect(s.send(t({ officeNumber: null }))).rejects.toThrow(/office number/)
    await expect(s.send(t({ officeNumber: '9876543210' }))).rejects.toThrow(/office number/)
    await expect(s.send(t({ groupId: '' }))).rejects.toThrow(/group id/)
    await expect(s.send(t({ groupId: 'abc@g.us' }))).rejects.toThrow(/group id/)
    expect(calls).toEqual([])
  })

  it('does not add a second @g.us', () => {
    expect(groupChatId('120363000000000001@g.us')).toBe('120363000000000001@g.us')
    expect(groupChatId(' 919876543210-1600000000 ')).toBe('919876543210-1600000000@g.us')
  })

  it('a non-2xx answer throws with the status only (no body, no key, no phone)', async () => {
    const { f } = fakeFetch(() => new Response(`bad key ${KEY} for 919876543210`, { status: 401 }))
    const err = await periskopeSender({ apiKey: KEY, fetch: f })
      .send(t())
      .catch((e: Error) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toBe('periskope: send failed with status 401')
  })

  it('a network error throws without echoing details', async () => {
    const f = (async () => {
      throw new Error(`connect failed with ${KEY}`)
    }) as typeof fetch
    const err = (await periskopeSender({ apiKey: KEY, fetch: f })
      .send(t())
      .catch((e: Error) => e)) as Error
    expect(err.message).toBe('periskope: network error')
  })

  it('gives up after the timeout', async () => {
    const f = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
      })) as typeof fetch
    await expect(periskopeSender({ apiKey: KEY, fetch: f, timeoutMs: 20 }).send(t())).rejects.toThrow(/no answer within/)
  })
})

describe('shadow note', () => {
  it('masks credentials and tax ids, keeps one line and cuts long text', () => {
    const masked = shadowClientText('OTP is 445566\nGSTIN 29ABCDE1234F1Z5 please file')
    expect(masked).not.toContain('445566')
    expect(masked).not.toContain('29ABCDE1234F1Z5')
    expect(masked).not.toContain('\n')
    const long = shadowClientText('a'.repeat(500))
    expect(long.length).toBeLessThanOrEqual(SHADOW_CLIENT_CHARS + 3)
    expect(long.endsWith('...')).toBe(true)
  })

  it('reads as a trial note with the client name, their words and our reply', () => {
    expect(shadowNote({ clientName: 'Ayurpet', clientText: 'Need P&L', text: 'Hi, noted.' })).toBe(
      'Trial (not sent to the client). Ayurpet wrote: "Need P&L". Shadow would reply: "Hi, noted."',
    )
  })
})

describe('teamsShadowSender', () => {
  const user = (email: string, vaId: string): AppUser =>
    ({ id: email, email, name: 'Puneeth', role: 'senior_accountant', vaId }) as unknown as AppUser
  const chats: PersonalChats = {
    'p@example.com': { conversationId: 'conv-1', serviceUrl: 'https://smba.trafficmanager.net/in/', name: 'Puneeth', at: '2026-12-01T00:00:00Z' },
  }
  const store = (c: PersonalChats = chats) => ({
    channels: async (): Promise<TeamsChannelMap | null> => null,
    personalChats: async () => c,
    accountants: async () => [{ vaId: 'va1', name: 'Puneeth', email: 'p@example.com', teamsUserId: null }],
  })
  function connector() {
    const sent: { serviceUrl: string; conversationId: string; activity: OutgoingActivity }[] = []
    const c: TeamsConnector = {
      send: async (serviceUrl, conversationId, activity) => {
        sent.push({ serviceUrl, conversationId, activity })
        return { id: 'a1' }
      },
      update: async () => {},
      member: async () => ({ email: null, name: null, aadObjectId: null }),
    }
    return { c, sent }
  }

  it("posts a plain text note to the accountant's 1:1 chat", async () => {
    const { c, sent } = connector()
    const s = teamsShadowSender({ store: store(), resolveUser: async (e) => user(e, 'va1'), connector: c })
    expect(s.check?.()).toBeNull()
    expect(await s.send(t({ clientText: 'my password is Secret123' }))).toEqual({ status: 'shadow' })
    expect(sent).toHaveLength(1)
    expect(sent[0].conversationId).toBe('conv-1')
    expect(sent[0].activity.textFormat).toBe('plain')
    expect(sent[0].activity.text).toMatch(/^Trial \(not sent to the client\)\. Ayurpet wrote: /)
    expect(sent[0].activity.text).not.toContain('Secret123')
    expect(sent[0].activity.text).toContain(t().text)
  })

  it('throws when the accountant has no route or the bot is not configured', async () => {
    const { c } = connector()
    const noRoute = teamsShadowSender({ store: store({}), resolveUser: async (e) => user(e, 'va1'), connector: c })
    await expect(noRoute.send(t())).rejects.toThrow(/no Teams chat/)
    const noBot = teamsShadowSender({ store: store(), resolveUser: async (e) => user(e, 'va1'), connector: null })
    expect(noBot.check?.()).toMatch(/not configured/)
    await expect(noBot.send(t())).rejects.toThrow(/not configured/)
  })

  describe('with interns', () => {
    const withIntern: PersonalChats = {
      ...chats,
      'i@example.com': { conversationId: 'conv-i', serviceUrl: 'https://smba.trafficmanager.net/in/', name: 'Radha', at: '2026-12-02T00:00:00Z' },
    }
    const resolve = async (e: string): Promise<AppUser> =>
      e === 'i@example.com'
        ? ({ id: e, email: e, name: 'Radha', role: 'intern', vaId: null, clientIds: ['c1', 'c1-sub'] } as unknown as AppUser)
        : user(e, 'va1')

    it("also posts the note to the client's interns, not to interns of other clients", async () => {
      const { c, sent } = connector()
      const s = teamsShadowSender({ store: store(withIntern), resolveUser: resolve, connector: c })
      await s.send(t({ clientId: 'c1' }))
      expect(sent.map((x) => x.conversationId)).toEqual(['conv-1', 'conv-i'])
      await s.send(t({ clientId: 'c9' }))
      expect(sent.map((x) => x.conversationId)).toEqual(['conv-1', 'conv-i', 'conv-1'])
    })

    it('reaches the intern even when the senior has no chat', async () => {
      const { c, sent } = connector()
      const onlyIntern = { 'i@example.com': withIntern['i@example.com'] }
      const s = teamsShadowSender({ store: store(onlyIntern), resolveUser: resolve, connector: c })
      expect(await s.send(t({ clientId: 'c1' }))).toEqual({ status: 'shadow' })
      expect(sent.map((x) => x.conversationId)).toEqual(['conv-i'])
    })

    it('counts as delivered when one chat fails, and throws only when every chat fails', async () => {
      const { c } = connector()
      const flaky: TeamsConnector = { ...c, send: async (u, id, a) => (id === 'conv-i' ? Promise.reject(new Error('teams: 403')) : c.send(u, id, a)) }
      const s = teamsShadowSender({ store: store(withIntern), resolveUser: resolve, connector: flaky })
      expect(await s.send(t({ clientId: 'c1' }))).toEqual({ status: 'shadow' })
      const down: TeamsConnector = { ...c, send: async () => Promise.reject(new Error('teams: 503')) }
      const s2 = teamsShadowSender({ store: store(withIntern), resolveUser: resolve, connector: down })
      await expect(s2.send(t({ clientId: 'c1' }))).rejects.toThrow(/503/)
    })
  })

  it('loads the routes once per sender', async () => {
    const { c, sent } = connector()
    const personalChats = vi.fn(async () => chats)
    const s = teamsShadowSender({
      store: { ...store(), personalChats },
      resolveUser: async (e) => user(e, 'va1'),
      connector: c,
    })
    await s.send(t())
    await s.send(t({ clientId: 'c2' }))
    expect(personalChats).toHaveBeenCalledTimes(1)
    expect(sent).toHaveLength(2)
  })
})

describe('sendPhoneFromEnv', () => {
  it('blank or unset means no fixed number', () => {
    expect(sendPhoneFromEnv('')).toBeUndefined()
    expect(sendPhoneFromEnv('   ')).toBeUndefined()
  })
  it('accepts 10 digits or 91 + 10 digits, ignoring spaces, + and dashes', () => {
    expect(sendPhoneFromEnv('98765 01234')).toBe('919876501234')
    expect(sendPhoneFromEnv('+91 98765-01234')).toBe('919876501234')
    expect(sendPhoneFromEnv('919876501234')).toBe('919876501234')
  })
  it('anything else is invalid', () => {
    expect(sendPhoneFromEnv('12345')).toBe('invalid')
    expect(sendPhoneFromEnv('44 7700 900123')).toBe('invalid')
    expect(sendPhoneFromEnv('abc')).toBe('invalid')
  })
})
