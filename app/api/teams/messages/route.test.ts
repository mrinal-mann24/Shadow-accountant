import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotAuthError } from '@/lib/teams/types'

const verify = vi.fn()
const handle = vi.fn()
const env = vi.fn()

vi.mock('next/server', () => ({ after: (task: () => unknown) => void task() }))
vi.mock('@/lib/teams/auth', () => ({ verifyBotRequest: (...a: unknown[]) => verify(...a) }))
vi.mock('@/lib/teams/bot', () => ({ handleActivity: (...a: unknown[]) => handle(...a) }))
vi.mock('@/lib/teams/env', () => ({ teamsEnv: () => env(), siteUrl: () => 'https://shadow.example' }))
vi.mock('@/lib/teams/connector', () => ({ defaultConnector: () => ({ send: vi.fn(), update: vi.fn(), member: vi.fn() }) }))
vi.mock('@/lib/teams/store', () => ({ supabaseTeamsStore: () => ({}) }))
const appUserByEmail = vi.fn()
vi.mock('@/lib/teams/identity', () => ({ appUserByEmail: (...a: unknown[]) => appUserByEmail(...a) }))
vi.mock('@/lib/agent/ask', () => ({ askShadow: vi.fn() }))
const followUpAction = vi.fn()
const setFollowUpReminder = vi.fn()
const approveReminder = vi.fn()
const markReminderReceived = vi.fn()
const clientMessages = { draft: vi.fn(), attach: vi.fn(), approve: vi.fn(), cancel: vi.fn() }
const createIssue = vi.fn()
const listIssues = vi.fn()
const notifyIssue = vi.fn()
vi.mock('@/lib/issues/notify', async () => {
  const real = await vi.importActual<typeof import('@/lib/issues/notify')>('@/lib/issues/notify')
  return { entriesAt: real.entriesAt, notifyIssue: (...a: unknown[]) => notifyIssue(...a) }
})
vi.mock('@/lib/data', () => ({
  updateConversation: vi.fn(),
  ticketForUser: vi.fn(),
  reassignTicket: vi.fn(),
  followUpAction: (...a: unknown[]) => followUpAction(...a),
  setFollowUpReminder: (...a: unknown[]) => setFollowUpReminder(...a),
  approveReminder: (...a: unknown[]) => approveReminder(...a),
  markReminderReceived: (...a: unknown[]) => markReminderReceived(...a),
  draftClientMessage: (...a: unknown[]) => clientMessages.draft(...a),
  attachClientMessageCard: (...a: unknown[]) => clientMessages.attach(...a),
  approveClientMessage: (...a: unknown[]) => clientMessages.approve(...a),
  cancelClientMessage: (...a: unknown[]) => clientMessages.cancel(...a),
  saveClientTranscript: vi.fn(),
  createIssue: (...a: unknown[]) => createIssue(...a),
  listIssues: (...a: unknown[]) => listIssues(...a),
}))
vi.mock('@/lib/teams/chat-store', () => ({ supabaseTeamsChatStore: { prune: vi.fn() } }))

import { POST } from './route'

const activity = { type: 'message', serviceUrl: 'https://smba.trafficmanager.net/in/', channelId: 'msteams', from: { id: '1' }, conversation: { id: 'c' } }
const req = (body: string, auth = 'Bearer token') =>
  new Request('http://localhost/api/teams/messages', { method: 'POST', headers: { authorization: auth }, body })

afterEach(() => {
  verify.mockReset()
  handle.mockReset()
  env.mockReset()
})

describe('POST /api/teams/messages', () => {
  it('503 when the bot is not configured', async () => {
    env.mockReturnValue(null)
    const res = await POST(req(JSON.stringify(activity)))
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'Teams bot is not configured' })
    expect(handle).not.toHaveBeenCalled()
  })

  it('400 on invalid JSON', async () => {
    env.mockReturnValue({ appId: 'app', password: 'p', tenantId: 't' })
    const res = await POST(req('{not json'))
    expect(res.status).toBe(400)
    expect(verify).not.toHaveBeenCalled()
  })

  it('401 without detail when the JWT check fails', async () => {
    env.mockReturnValue({ appId: 'app', password: 'p', tenantId: 't' })
    verify.mockRejectedValue(new BotAuthError('bad audience: app-x'))
    const res = await POST(req(JSON.stringify(activity), 'Bearer bad'))
    expect(res.status).toBe(401)
    expect(JSON.stringify(await res.json())).not.toContain('audience')
    expect(verify).toHaveBeenCalledWith('Bearer bad', expect.objectContaining({ serviceUrl: activity.serviceUrl }), { appId: 'app' })
    expect(handle).not.toHaveBeenCalled()
  })

  it('passes the bot reply through, with the tenant and a defer that runs after the response', async () => {
    env.mockReturnValue({ appId: 'app', password: 'p', tenantId: 'tenant-1' })
    verify.mockResolvedValue(undefined)
    const task = vi.fn(async () => {})
    handle.mockImplementation(async (_a: unknown, deps: { tenantId: string; siteUrl: string; defer: (t: () => Promise<void>) => void }) => {
      expect(deps.tenantId).toBe('tenant-1')
      expect(deps.siteUrl).toBe('https://shadow.example')
      deps.defer(task)
      return { status: 200, body: { statusCode: 200, type: 'application/vnd.microsoft.activity.message', value: 'ok' } }
    })
    const res = await POST(req(JSON.stringify(activity)))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ statusCode: 200, type: 'application/vnd.microsoft.activity.message', value: 'ok' })
    expect(task).toHaveBeenCalled()
  })

  it('a reply without a body returns {} with its status; a deferred failure is caught', async () => {
    env.mockReturnValue({ appId: 'app', password: 'p', tenantId: 't' })
    verify.mockResolvedValue(undefined)
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    handle.mockImplementation(async (_a: unknown, deps: { defer: (t: () => Promise<void>) => void }) => {
      deps.defer(async () => {
        throw new Error('late failure')
      })
      return { status: 403 }
    })
    const res = await POST(req(JSON.stringify(activity)))
    await new Promise((r) => setTimeout(r, 0))
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({})
    expect(err).toHaveBeenCalledWith('[teams] deferred task failed:', 'late failure')
    err.mockRestore()
  })

  it('resolves Teams users through the cached identity lookup', async () => {
    env.mockReturnValue({ appId: 'app', password: 'p', tenantId: 't' })
    verify.mockResolvedValue(undefined)
    appUserByEmail.mockResolvedValue(null)
    handle.mockImplementation(async (_a: unknown, deps: { resolveUser: (email: string) => Promise<unknown> }) => {
      expect(await deps.resolveUser('asha@x.in')).toBeNull()
      return { status: 200 }
    })
    const res = await POST(req(JSON.stringify(activity)))
    expect(res.status).toBe(200)
    expect(appUserByEmail).toHaveBeenCalledWith('asha@x.in')
  })

  it('wires each approval button to its own lib/data function', async () => {
    env.mockReturnValue({ appId: 'app', password: 'p', tenantId: 't' })
    verify.mockResolvedValue(undefined)
    type Approvals = { approve: (...a: unknown[]) => Promise<unknown>; received: (...a: unknown[]) => Promise<unknown> }
    handle.mockImplementation(async (_a: unknown, deps: { approvals: Approvals }) => {
      await deps.approvals.approve({ id: 'u1' }, 'ap1', 2)
      await deps.approvals.received({ id: 'u1' }, 'ap1', 'f1')
      return { status: 200 }
    })
    expect((await POST(req(JSON.stringify(activity)))).status).toBe(200)
    expect(approveReminder.mock.calls).toEqual([[{ id: 'u1' }, 'ap1', 2]])
    expect(markReminderReceived.mock.calls).toEqual([[{ id: 'u1' }, 'ap1', 'f1']])
  })

  it('wires each client message step to its own lib/data function', async () => {
    env.mockReturnValue({ appId: 'app', password: 'p', tenantId: 't' })
    verify.mockResolvedValue(undefined)
    const steps = ['draft', 'attach', 'approve', 'cancel'] as const
    handle.mockImplementation(async (_a: unknown, deps: { clientMessages: Record<string, (...a: unknown[]) => Promise<unknown>> }) => {
      for (const s of steps) await deps.clientMessages[s]({ id: 'u1' }, s)
      return { status: 200 }
    })
    expect((await POST(req(JSON.stringify(activity)))).status).toBe(200)
    for (const s of steps) expect(clientMessages[s].mock.calls).toEqual([[{ id: 'u1' }, s]])
  })

  it('wires follow-up card clicks to lib/data followUpAction', async () => {
    env.mockReturnValue({ appId: 'app', password: 'p', tenantId: 't' })
    verify.mockResolvedValue(undefined)
    followUpAction.mockResolvedValue({ id: 'f1' })
    setFollowUpReminder.mockResolvedValue({ id: 'f1' })
    type FollowUps = { action: (...a: unknown[]) => Promise<unknown>; remind: (...a: unknown[]) => Promise<unknown> }
    handle.mockImplementation(async (_a: unknown, deps: { followUps: FollowUps }) => {
      expect(await deps.followUps.action({ id: 'u1' }, 'f1', 'done')).toEqual({ id: 'f1' })
      expect(await deps.followUps.remind({ id: 'u1' }, 'f1', '2026-12-10', '11:00')).toEqual({ id: 'f1' })
      return { status: 200 }
    })
    const res = await POST(req(JSON.stringify(activity)))
    expect(res.status).toBe(200)
    expect(followUpAction).toHaveBeenCalledWith({ id: 'u1' }, 'f1', 'done')
    expect(setFollowUpReminder).toHaveBeenCalledWith({ id: 'u1' }, 'f1', '2026-12-10', '11:00')
  })

  it('wires Shadow Issues to lib/data and sends the cards for the entries of that write only', async () => {
    env.mockReturnValue({ appId: 'app', password: 'p', tenantId: 't' })
    verify.mockResolvedValue(undefined)
    createIssue.mockResolvedValue({ number: 1 })
    listIssues.mockResolvedValue([])
    const at = new Date('2026-12-08T10:00:00.000Z')
    const issue = {
      number: 1,
      activity: [
        { at: '2026-12-01T00:00:00.000Z', by: 'a@x.in', byName: 'A', kind: 'comment', text: 'old' },
        { at: at.toISOString(), by: 'a@x.in', byName: 'A', kind: 'created' },
      ],
    }
    type Issues = { create: (...a: unknown[]) => Promise<unknown>; list: (...a: unknown[]) => Promise<unknown>; notify: (i: unknown, at: Date) => Promise<unknown> }
    handle.mockImplementation(async (_a: unknown, deps: { issues: Issues }) => {
      expect(await deps.issues.create({ id: 'u1' }, { type: 'bug' }, { source: 'teams' })).toEqual({ number: 1 })
      expect(await deps.issues.list({ id: 'u1' })).toEqual([])
      await deps.issues.notify(issue, at)
      return { status: 200 }
    })
    expect((await POST(req(JSON.stringify(activity)))).status).toBe(200)
    expect(createIssue).toHaveBeenCalledWith({ id: 'u1' }, { type: 'bug' }, { source: 'teams' })
    expect(notifyIssue).toHaveBeenCalledWith(issue, [issue.activity[1]])
  })
})
