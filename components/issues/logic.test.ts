import { describe, expect, it } from 'vitest'
import type { IssueRow } from '@/lib/issues/types'
import {
  activitySentence,
  boardColumns,
  compareForBoard,
  filterIssues,
  issuesHref,
  matchesStatus,
  parseIssueFilters,
  reporterOptions,
} from './logic'

const NOW = new Date('2026-12-08T10:00:00.000Z')

function issue(number: number, over: Partial<IssueRow> = {}): IssueRow {
  return {
    id: `id-${number}`,
    number,
    type: 'bug',
    title: `Issue ${number}`,
    description: '',
    area: 'web',
    severity: null,
    priority: null,
    status: 'new',
    assignee_email: null,
    duplicate_of: null,
    reporter_email: 'ira@example.com',
    reporter_name: 'Ira',
    reporter_role: 'intern',
    source: 'web',
    context: {},
    activity: [],
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    closed_at: null,
    ...over,
  }
}

describe('parseIssueFilters', () => {
  it('gives Admins and Engineers the board by default and the list when asked or when a status is picked', () => {
    expect(parseIssueFilters({}, true)).toEqual({ view: 'board', status: 'open', type: undefined, area: undefined, reporter: undefined, q: '' })
    expect(parseIssueFilters({ view: 'list' }, true).view).toBe('list')
    expect(parseIssueFilters({ status: 'new' }, true)).toMatchObject({ view: 'list', status: 'new' })
    expect(parseIssueFilters({ status: 'closed', view: 'board' }, true).view).toBe('board')
  })

  it('gives everyone else the list, and ignores the reporter filter for them', () => {
    expect(parseIssueFilters({ view: 'board', reporter: 'x@example.com' }, false)).toMatchObject({ view: 'list', reporter: undefined })
  })

  it('drops values it does not know and trims the rest', () => {
    expect(parseIssueFilters({ status: 'nope', type: 'task', area: ['teams', 'web'], reporter: ' X@Example.com ', q: `  ${'a'.repeat(150)}` }, true)).toEqual({
      view: 'list',
      status: 'open',
      type: undefined,
      area: 'teams',
      reporter: 'x@example.com',
      q: 'a'.repeat(100),
    })
  })
})

describe('issuesHref', () => {
  it('keeps only what differs from the defaults', () => {
    expect(issuesHref({ view: 'board', status: 'open', q: '' })).toBe('/issues')
    expect(issuesHref({ view: 'list', status: 'closed', type: 'bug', reporter: 'a@b.com', q: 'SHD 3' })).toBe(
      '/issues?view=list&status=closed&type=bug&reporter=a%40b.com&q=SHD+3',
    )
  })
})

describe('matchesStatus and filterIssues', () => {
  it('groups statuses as open and closed', () => {
    expect(matchesStatus('in_progress', 'open')).toBe(true)
    expect(matchesStatus('wont_do', 'open')).toBe(false)
    expect(matchesStatus('duplicate', 'closed')).toBe(true)
    expect(matchesStatus('new', 'all')).toBe(true)
    expect(matchesStatus('new', 'triaged')).toBe(false)
  })

  it('filters by type, area, reporter, and by number or title words', () => {
    const rows = [
      issue(1, { title: 'Tickets page is blank' }),
      issue(2, { type: 'feature', area: 'teams', reporter_email: 'sam@example.com', reporter_name: 'Sam' }),
      issue(12, { title: 'Wrong SLA on tickets' }),
    ]
    const n = (f: Parameters<typeof filterIssues>[1]) => filterIssues(rows, f).map((r) => r.number)
    expect(n({ q: '' })).toEqual([1, 2, 12])
    expect(n({ q: 'tickets' })).toEqual([1, 12])
    expect(n({ q: 'SHD-12' })).toEqual([12])
    expect(n({ q: '#1' })).toEqual([1])
    expect(n({ q: '2026' })).toEqual([])
    expect(n({ q: '', type: 'feature' })).toEqual([2])
    expect(n({ q: '', area: 'teams' })).toEqual([2])
    expect(n({ q: '', reporter: 'sam@example.com' })).toEqual([2])
  })

  it('finds a bare number in titles as well as in issue numbers', () => {
    const rows = [issue(12, { title: 'GST 2026 return is wrong' }), issue(2026), issue(3, { title: 'Error 12 on login' })]
    expect(filterIssues(rows, { q: '2026' }).map((r) => r.number)).toEqual([12, 2026])
    expect(filterIssues(rows, { q: '12' }).map((r) => r.number)).toEqual([12, 3])
  })
})

describe('boardColumns', () => {
  it('puts open issues in their column and keeps Done for 14 days; Won\'t do and Duplicate stay off the board', () => {
    const cols = boardColumns(
      [
        issue(1),
        issue(2, { status: 'triaged' }),
        issue(3, { status: 'in_progress' }),
        issue(4, { status: 'done', closed_at: '2026-11-30T00:00:00.000Z' }),
        issue(5, { status: 'done', closed_at: '2026-11-20T00:00:00.000Z' }),
        issue(6, { status: 'done', closed_at: null }),
        issue(7, { status: 'wont_do', closed_at: '2026-12-07T00:00:00.000Z' }),
        issue(8, { status: 'duplicate', duplicate_of: 1, closed_at: '2026-12-07T00:00:00.000Z' }),
      ],
      NOW,
    )
    expect(Object.fromEntries(Object.entries(cols).map(([k, v]) => [k, v.map((r) => r.number)]))).toEqual({
      new: [1],
      triaged: [2],
      in_progress: [3],
      done: [4],
    })
  })

  it('orders by priority, then blockers, then newest', () => {
    const rows = [issue(1), issue(2, { priority: 'p2' }), issue(3, { severity: 'blocker' }), issue(4, { priority: 'p0' }), issue(5)]
    expect([...rows].sort(compareForBoard).map((r) => r.number)).toEqual([4, 2, 3, 5, 1])
  })
})

describe('reporterOptions', () => {
  it('lists each reporter once, by name', () => {
    expect(reporterOptions([issue(1), issue(2, { reporter_email: 'ada@example.com', reporter_name: 'Ada' }), issue(3)])).toEqual([
      { email: 'ada@example.com', name: 'Ada' },
      { email: 'ira@example.com', name: 'Ira' },
    ])
  })
})

describe('activitySentence', () => {
  const e = (over: object) => ({ at: '', by: 'eng@example.com', byName: 'Eng', ...over }) as Parameters<typeof activitySentence>[0]
  it('says what happened in plain words', () => {
    expect(activitySentence(e({ kind: 'created' }))).toBe('raised it')
    expect(activitySentence(e({ kind: 'status', from: 'new', to: 'wont_do' }))).toBe("moved it from New to Won't do")
    expect(activitySentence(e({ kind: 'priority', from: null, to: 'p1' }))).toBe('set priority to P1')
    expect(activitySentence(e({ kind: 'priority', from: 'p1', to: null }))).toBe('cleared the priority')
    expect(activitySentence(e({ kind: 'assignee', to: 'eng@example.com' }))).toBe('assigned it to eng@example.com')
    expect(activitySentence(e({ kind: 'assignee', to: null }))).toBe('removed the assignee')
    expect(activitySentence(e({ kind: 'assignee', to: 'eng@example.com' }), (x) => (x === 'eng@example.com' ? 'Eng One' : x))).toBe(
      'assigned it to Eng One',
    )
    expect(activitySentence(e({ kind: 'duplicate', to: 'SHD-3' }))).toBe('marked it a duplicate of SHD-3')
    expect(activitySentence(e({ kind: 'duplicate', to: null }))).toBe('removed the duplicate link')
    expect(activitySentence(e({ kind: 'comment', text: 'hi' }))).toBe('commented')
    expect(activitySentence(e({ kind: 'mystery' }))).toBe('changed it')
  })
})
