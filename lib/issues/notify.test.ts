import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppUser } from '@/lib/auth/types'
import type { AdaptiveCard, OutgoingActivity, PersonalChats, TeamsConnector } from '@/lib/teams/types'
import { entriesAt, notifyIssue, planIssueNotices } from './notify'
import type { ActivityEntry, IssueRow } from './types'

const SITE = 'https://shadow.test'
const SVC = 'https://smba.trafficmanager.net/in/'
const T0 = '2026-12-01T00:00:00.000Z'
const NOW = new Date('2026-12-08T10:00:00.000Z')
const AT = NOW.toISOString()

const people: Record<string, AppUser> = {
  'ira@x.in': { id: 'u1', email: 'ira@x.in', name: 'Ira', role: 'intern', vaId: null, clientIds: ['c1'] },
  'ada@x.in': { id: 'u2', email: 'ada@x.in', name: 'Ada', role: 'admin', vaId: null },
  'eng@x.in': { id: 'u3', email: 'eng@x.in', name: 'Eng', role: 'engineer', vaId: null },
  'eng2@x.in': { id: 'u4', email: 'eng2@x.in', name: 'Eng Two', role: 'engineer', vaId: null },
}
const chat = (id: string) => ({ conversationId: id, serviceUrl: SVC, name: null, at: '' })
const allChats: PersonalChats = { 'ira@x.in': chat('a:ira'), 'ada@x.in': chat('a:ada'), 'eng@x.in': chat('a:eng'), 'eng2@x.in': chat('a:eng2') }

const entry = (by: string, kind: ActivityEntry['kind'], extra: Partial<ActivityEntry> = {}, at = AT): ActivityEntry => ({
  at,
  by,
  byName: people[by]?.name ?? by,
  kind,
  ...extra,
})

function issue(activity: ActivityEntry[], over: Partial<IssueRow> = {}): IssueRow {
  return {
    id: 'i1',
    number: 12,
    type: 'bug',
    title: 'Tickets page is blank',
    description: 'Since this morning. Password: hunter2',
    area: 'web',
    severity: 'major',
    priority: null,
    status: 'new',
    assignee_email: null,
    duplicate_of: null,
    reporter_email: 'ira@x.in',
    reporter_name: 'Ira',
    reporter_role: 'intern',
    source: 'web',
    context: { page: '/tickets' },
    activity,
    created_at: T0,
    updated_at: AT,
    closed_at: null,
    ...over,
  }
}

const cardText = (c: AdaptiveCard) => JSON.stringify(c.body)

describe('entriesAt', () => {
  it("keeps only the entries stamped with this write's time", () => {
    const i = issue([entry('ira@x.in', 'created', {}, T0), entry('eng@x.in', 'status', { from: 'new', to: 'done' })])
    expect(entriesAt(i, NOW).map((e) => e.kind)).toEqual(['status'])
    expect(entriesAt(i, new Date('2030-01-01T00:00:00.000Z'))).toEqual([])
  })
})

describe('planIssueNotices', () => {
  it('a new issue goes to the Engineers, with blockers called out and credentials masked', () => {
    const created = entry('ira@x.in', 'created')
    const [n] = planIssueNotices(issue([created]), [created], SITE)
    expect(n.to).toBe('engineers')
    expect(cardText(n.card)).toContain('New bug: SHD-12')
    expect(cardText(n.card)).not.toContain('hunter2')
    expect(n.card.actions).toEqual([{ type: 'Action.OpenUrl', title: 'Open in Shadow', url: `${SITE}/issues/SHD-12` }])

    const blocker = planIssueNotices(issue([created], { severity: 'blocker' }), [created], SITE)[0]
    expect(cardText(blocker.card)).toContain('Blocker bug: SHD-12')
  })

  it("a close goes to the reporter with the Engineer's note since the last status change", () => {
    const old = entry('eng@x.in', 'comment', { text: 'Old note' }, '2026-12-02T00:00:00.000Z')
    const moved = entry('eng@x.in', 'status', { from: 'new', to: 'in_progress' }, '2026-12-03T00:00:00.000Z')
    const note = entry('eng@x.in', 'comment', { text: 'Fixed the filter' }, '2026-12-04T00:00:00.000Z')
    const reply = entry('ira@x.in', 'comment', { text: 'Thanks' }, '2026-12-05T00:00:00.000Z')
    const done = entry('eng@x.in', 'status', { from: 'in_progress', to: 'done' })
    const [n] = planIssueNotices(issue([old, moved, note, reply, done]), [done], SITE)
    expect(n.to).toBe('reporter')
    expect(cardText(n.card)).toContain('SHD-12 is done')
    expect(cardText(n.card)).toContain('Fixed the filter')

    // A note by someone else is shown with its own author, not the closer's.
    const other = entry('eng2@x.in', 'status', { from: 'in_progress', to: 'done' })
    const [byOther] = planIssueNotices(issue([moved, note, other]), [other], SITE)
    expect(cardText(byOther.card)).toContain('By Eng Two')
    expect(cardText(byOther.card)).toContain('Latest note, from Eng:')

    // Moving between two closed statuses tells the reporter again.
    const again = entry('eng@x.in', 'status', { from: 'done', to: 'wont_do' })
    expect(planIssueNotices(issue([again]), [again], SITE)).toHaveLength(1)

    // No note after the last status change: the card says who closed it, no old note.
    const [plain] = planIssueNotices(issue([old, moved, done]), [done], SITE)
    expect(cardText(plain.card)).not.toContain('Old note')
    expect(cardText(plain.card)).toContain('By Eng')
  })

  it("says Won't do and Duplicate of in the heading", () => {
    const wont = entry('eng@x.in', 'status', { from: 'new', to: 'wont_do' })
    expect(cardText(planIssueNotices(issue([wont]), [wont], SITE)[0].card)).toContain('SHD-12 will not be done')
    const dup = entry('eng@x.in', 'status', { from: 'new', to: 'duplicate' })
    expect(cardText(planIssueNotices(issue([dup], { duplicate_of: 3 }), [dup], SITE)[0].card)).toContain('SHD-12 is a duplicate of SHD-3')
  })

  it('sends nothing for priority, assignee, duplicate links, reopening, or the reporter closing their own issue', () => {
    const quiet = [
      entry('eng@x.in', 'priority', { from: null, to: 'p1' }),
      entry('eng@x.in', 'assignee', { from: null, to: 'eng@x.in' }),
      entry('eng@x.in', 'duplicate', { from: null, to: 'SHD-3' }),
      entry('eng@x.in', 'status', { from: 'done', to: 'in_progress' }),
      entry('eng@x.in', 'status', { from: 'new', to: 'triaged' }),
    ]
    expect(planIssueNotices(issue(quiet), quiet, SITE)).toEqual([])
    const own = entry('eng@x.in', 'status', { from: 'new', to: 'done' })
    expect(planIssueNotices(issue([own], { reporter_email: 'eng@x.in' }), [own], SITE)).toEqual([])
  })

  it("an Engineer's comment goes to the reporter; the reporter's reply goes to the Engineers", () => {
    const fromEng = entry('eng@x.in', 'comment', { text: 'Which client?' })
    const [a] = planIssueNotices(issue([fromEng]), [fromEng], SITE)
    expect(a.to).toBe('reporter')
    expect(cardText(a.card)).toContain('New comment on SHD-12')
    expect(cardText(a.card)).toContain('Which client?')

    const fromReporter = entry('ira@x.in', 'comment', { text: 'Sharma Traders' })
    const [b] = planIssueNotices(issue([fromReporter]), [fromReporter], SITE)
    expect(b.to).toBe('engineers')
    expect(cardText(b.card)).toContain('Reply on SHD-12')
  })
})

describe('notifyIssue', () => {
  const sent: { id: string; activity: OutgoingActivity }[] = []
  let failFor: string | null
  const connector: TeamsConnector = {
    send: async (_svc, id, activity) => {
      if (id === failFor) throw new Error('Teams POST /v3/conversations/x/activities failed with 403')
      sent.push({ id, activity })
      return { id: 'm1' }
    },
    update: async () => {},
    member: async () => ({ email: null, name: null, aadObjectId: null }),
  }
  const deps = (chats: PersonalChats = allChats) => ({
    store: { channels: async () => null, personalChats: async () => chats, accountants: async () => [] },
    resolveUser: async (email: string) => people[email] ?? null,
    connector,
    siteUrl: SITE,
  })

  beforeEach(() => {
    sent.length = 0
    failFor = null
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  it('a new issue reaches every Engineer 1:1 chat, not Admins or channels', async () => {
    const created = entry('ira@x.in', 'created')
    const r = await notifyIssue(issue([created]), [created], deps())
    expect(sent.map((s) => s.id)).toEqual(['a:eng', 'a:eng2'])
    expect(r.skipped).toEqual([])
  })

  it('leaves out the Engineer who raised it', async () => {
    const created = entry('eng@x.in', 'created')
    await notifyIssue(issue([created], { reporter_email: 'eng@x.in', reporter_role: 'engineer' }), [created], deps())
    expect(sent.map((s) => s.id)).toEqual(['a:eng2'])
  })

  it("a close reaches only the reporter's own chat, looking up no one else", async () => {
    const done = entry('eng@x.in', 'status', { from: 'new', to: 'done' })
    const looked: string[] = []
    await notifyIssue(issue([done]), [done], { ...deps(), resolveUser: async (e: string) => (looked.push(e), people[e] ?? null) })
    expect(sent.map((s) => s.id)).toEqual(['a:ira'])
    expect(looked).toEqual(['ira@x.in'])
  })

  it('an Engineer commenting on their own issue gets no card', async () => {
    const c = entry('eng@x.in', 'comment', { text: 'Note to self' })
    await notifyIssue(issue([c], { reporter_email: 'eng@x.in', reporter_role: 'engineer' }), [c], deps())
    expect(sent.map((s) => s.id)).toEqual(['a:eng2'])
  })

  it("never sends to the Engineer who acted, even when that Engineer's own lookup failed", async () => {
    const created = entry('eng@x.in', 'created')
    const flaky = async (e: string) => {
      if (e === 'eng@x.in') throw new Error('auth down')
      return people[e] ?? null
    }
    await notifyIssue(issue([created], { reporter_email: 'eng@x.in', reporter_role: 'engineer' }), [created], { ...deps(), resolveUser: flaky })
    expect(sent.map((s) => s.id)).toEqual(['a:eng2'])
  })

  it('skips, logs and never throws when there is no chat, no bot, or the send fails', async () => {
    const done = entry('eng@x.in', 'status', { from: 'new', to: 'done' })
    const noChat = await notifyIssue(issue([done]), [done], deps({ 'eng@x.in': chat('a:eng') }))
    expect(sent).toEqual([])
    expect(noChat.skipped).toEqual(['SHD-12 closed (reporter): no 1:1 chat with Shadow'])

    const noBot = await notifyIssue(issue([done]), [done], { ...deps(), connector: null })
    expect(noBot.skipped).toEqual(['SHD-12 closed: the Teams bot is not configured'])

    failFor = 'a:ira'
    const failed = await notifyIssue(issue([done]), [done], deps())
    expect(failed.sent).toEqual([])
    expect(failed.skipped[0]).toContain('failed with 403')

    const broken = await notifyIssue(issue([done]), [done], {
      ...deps(),
      store: { channels: async () => null, personalChats: async () => Promise.reject(new Error('db down')), accountants: async () => [] },
    })
    expect(broken.skipped).toEqual(['issue cards: db down'])
    expect(console.warn).toHaveBeenCalled()
  })

  it('does nothing (not even a lookup) when the write sends no card', async () => {
    const personalChats = vi.fn(async () => allChats)
    const p = entry('eng@x.in', 'priority', { from: null, to: 'p1' })
    const r = await notifyIssue(issue([p]), [p], { ...deps(), store: { channels: async () => null, personalChats, accountants: async () => [] } })
    expect(r).toEqual({ sent: [], skipped: [] })
    expect(personalChats).not.toHaveBeenCalled()
  })
})
