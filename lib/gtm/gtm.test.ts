import { describe, expect, it } from 'vitest'
import {
  applyUpdate,
  dropStatus,
  editDiff,
  EMPTY_FILTERS,
  filterLeads,
  formatEta,
  formFromLead,
  funnelStats,
  isOverdue,
  missingNext,
  normaliseCrmData,
  ownerOptions,
  partnerSummary,
  stageColumns,
  todayIst,
} from './logic'
import { checkNoteDate, parseChatRequest, parseDraftRequest, parseUpdateRequest, VALIDATED_FIELDS, ALL_EDITABLE_FIELDS } from './requests'
import { buildSheets, computeWeekly, makeXlsx, parseNoteDate, stageHit, weekNo } from './weekly'
import type { Lead } from './types'

function lead(p: Partial<Lead> & { row: number; brand: string }): Lead {
  return normaliseCrmData({ leads: [{ status: 'Introduction', ...p }] }).leads[0]
}

const TODAY = '2026-12-04'

describe('normaliseCrmData', () => {
  it('fills arrays and drops rows without a row number', () => {
    const d = normaliseCrmData({ leads: [{ row: 5, brand: 'A', status: 'Pilot', eta: 'soon' }, { brand: 'no row' }], live: true })
    expect(d.leads).toHaveLength(1)
    expect(d.leads[0]).toMatchObject({ stage: 'Pilot', bucket: 'BOFU', eta: null, areas: [], timeline: [], history: [] })
    expect(d.partners).toEqual([])
    expect(d.live).toBe(true)
  })
  it('survives a non-object payload', () => {
    expect(normaliseCrmData(null).leads).toEqual([])
  })
})

describe('dates', () => {
  it('formats ISO to the Sheet ETA text', () => {
    expect(formatEta('2026-12-04')).toBe('4-Dec-26')
    expect(formatEta('')).toBe('')
  })
  it('today is IST', () => {
    expect(todayIst(Date.UTC(2026, 11, 3, 19, 0))).toBe('2026-12-04') // 00:30 IST next day
  })
})

describe('lead flags', () => {
  it('overdue only for open leads with a past ETA', () => {
    expect(isOverdue({ eta: '2026-12-01', status: 'Introduction' }, TODAY)).toBe(true)
    expect(isOverdue({ eta: '2026-12-01', status: 'Parked' }, TODAY)).toBe(false)
    expect(isOverdue({ eta: TODAY, status: 'Pilot' }, TODAY)).toBe(false)
  })
  it('active leads need a next step and a date', () => {
    expect(missingNext({ status: 'Pilot', nextStep: '', eta: null })).toBe('next step + next-step date')
    expect(missingNext({ status: 'Pilot', nextStep: 'Call', eta: null })).toBe('next-step date')
    expect(missingNext({ status: 'Follow up', nextStep: '', eta: null })).toBeNull()
  })
})

describe('filters and options', () => {
  const leads = [
    lead({ row: 2, brand: 'Alpha Cafe', owner: 'Raghav', referrer: 'Raghvendra Singh', areas: ['Indiranagar'], likelyPath: 'R' }),
    lead({ row: 3, brand: 'Beta Foods', owner: 'gagan', funnel: 'Enterprise', stuckReason: 'Demo pending', eta: '2026-11-30' }),
    lead({ row: 4, brand: 'Gamma', owner: '', status: 'Pilot', stage: 'Pilot' }),
  ]
  it('filters by search, owner, referrer, funnel, stuck and overdue', () => {
    expect(filterLeads(leads, { ...EMPTY_FILTERS, q: 'beta' }, TODAY).map((l) => l.row)).toEqual([3])
    expect(filterLeads(leads, { ...EMPTY_FILTERS, owner: 'raghav' }, TODAY).map((l) => l.row)).toEqual([2])
    expect(filterLeads(leads, { ...EMPTY_FILTERS, owner: '__none' }, TODAY).map((l) => l.row)).toEqual([4])
    expect(filterLeads(leads, { ...EMPTY_FILTERS, referrer: 'none' }, TODAY).map((l) => l.row)).toEqual([3, 4])
    expect(filterLeads(leads, { ...EMPTY_FILTERS, funnel: 'SMB' }, TODAY).map((l) => l.row)).toEqual([2, 4])
    expect(filterLeads(leads, { ...EMPTY_FILTERS, stuck: 'any' }, TODAY).map((l) => l.row)).toEqual([3])
    expect(filterLeads(leads, { ...EMPTY_FILTERS, overdueOnly: true }, TODAY).map((l) => l.row)).toEqual([3])
    expect(filterLeads(leads, { ...EMPTY_FILTERS, path: 'none' }, TODAY).map((l) => l.row)).toEqual([3, 4])
  })
  it('puts Raghav and Gagan first in the owner list', () => {
    const extra = [...leads, lead({ row: 9, brand: 'Z', owner: 'Anita' })]
    expect(ownerOptions(extra).map((o) => o.value)).toEqual(['', 'raghav', 'gagan', 'anita', '__none'])
  })
  it('adds legacy stages before Demo conducted', () => {
    const cols = stageColumns([lead({ row: 2, brand: 'X', stage: 'Demo scheduled' })])
    expect(cols.indexOf('Demo scheduled')).toBe(cols.indexOf('Demo conducted') - 1)
  })
})

describe('funnelStats', () => {
  it('counts reached and conversion, parked excluded', () => {
    const leads = [
      lead({ row: 2, brand: 'A', status: 'Introduction', bucket: 'TOFU' }),
      lead({ row: 3, brand: 'B', status: 'Pilot', bucket: 'BOFU' }),
      lead({ row: 4, brand: 'C', status: 'Parked', bucket: 'Parked' }),
    ]
    const s = funnelStats(leads, ['TOFU', 'MOFU', 'BOFU', 'Follow up', 'Parked'], 'bucket', TODAY)
    expect(s.total).toBe(3)
    expect(s.active).toBe(2)
    expect(s.parked).toBe(1)
    expect(s.rows.map((r) => [r.column, r.count, r.reached, r.conversion])).toEqual([
      ['TOFU', 1, 2, null],
      ['MOFU', 0, 1, 50],
      ['BOFU', 1, 1, 100],
      ['Follow up', 0, 0, 0],
    ])
  })
})

describe('edits', () => {
  const l = lead({ row: 7, brand: 'Delta', status: 'Introduction', nextStep: 'Call', eta: '2026-12-01', etaRaw: '1-Dec-26' })
  it('sends only what changed, with the CRM log line', () => {
    const d = editDiff(l, { ...formFromLead(l), status: 'Intent verified', eta: '2026-12-09' })
    expect(d.updates).toEqual({ Status: 'Intent verified', ETA: '9-Dec-26' })
    expect(d.etaIso).toBe('2026-12-09')
    expect(d.log).toBe('Moved Introduction → Intent verified (Shadow GTM); Next step updated (ETA 9-Dec-26)')
  })
  it('no change, no updates', () => {
    expect(editDiff(l, formFromLead(l)).updates).toEqual({})
  })
  it('applyUpdate counts a note that logs ONBOARDED at once, but not "onboarding meeting" or "not onboarded"', () => {
    const base = { ...l, onboarded: undefined }
    expect(applyUpdate(base, {}, undefined, 'Onboarded, data access given', '2026-12-07', 'Asha').onboarded).toBe('7 Dec')
    expect(applyUpdate(base, {}, undefined, 'Onboarding meeting done', '2026-12-07', 'Asha').onboarded).toBeUndefined()
    expect(applyUpdate(base, {}, undefined, 'Not yet onboarded', '2026-12-07', 'Asha').onboarded).toBeUndefined()
  })

  it('applyUpdate moves the bucket and adds a dated trail entry without touching the original', () => {
    const n = applyUpdate(l, { Status: 'Pilot' }, undefined, 'Moved', TODAY, 'Asha')
    expect(n).toMatchObject({ status: 'Pilot', stage: 'Pilot', bucket: 'BOFU', bucketConf: 1 })
    expect(n.timeline[0]).toMatchObject({ date: TODAY, who: ['Asha'], items: [{ text: 'Moved', source: 'Shadow GTM' }] })
    expect(l.timeline).toEqual([])
  })
  it('applyUpdate puts a note dated to an earlier day under that day, newest first', () => {
    const one = applyUpdate(l, {}, undefined, 'Called', TODAY, 'Asha')
    const two = applyUpdate(one, {}, undefined, 'Meeting: met the owner', '2026-12-02', 'Asha')
    expect(two.timeline.map((e) => e.date)).toEqual([TODAY, '2026-12-02'])
    const three = applyUpdate(two, {}, undefined, 'Call: spoke again', '2026-12-03', 'Asha')
    expect(three.timeline.map((e) => e.date)).toEqual([TODAY, '2026-12-03', '2026-12-02'])
    const same = applyUpdate(three, {}, undefined, 'Meeting: follow up', '2026-12-02', 'Asha')
    expect(same.timeline[2].items.map((i) => i.text)).toEqual(['Meeting: follow up', 'Meeting: met the owner'])
  })
  it('lets any card move to any column, Pilot included', () => {
    expect(dropStatus(l, 'Pilot', 'stage')).toEqual({ status: 'Pilot' })
    expect(dropStatus({ ...l, onboarded: '2 Dec' }, 'Pilot', 'stage')).toEqual({ status: 'Pilot' })
    expect(dropStatus(l, 'Introduction', 'stage')).toBeNull()
    expect(dropStatus(l, 'MOFU', 'bucket')).toEqual({ status: 'Demo scheduled' })
  })
})

describe('partnerSummary', () => {
  it('splits earned, pending and no, and prices earned at the rate', () => {
    const leads = [
      lead({ row: 2, brand: 'A', referrer: 'Ravi K', countsForFee: 'Owed (earned 1 Nov)' }),
      lead({ row: 3, brand: 'B', referredBy: 'ravi via friend', countsForFee: 'Potential' }),
      lead({ row: 4, brand: 'C', referrer: 'Ravi K', countsForFee: 'No, direct' }),
      lead({ row: 5, brand: 'D', referrer: 'Someone' }),
    ]
    const s = partnerSummary({ name: 'Ravi K', rate: 15000, referralList: [] }, leads)
    expect([s.earned.length, s.pending.length, s.no.length, s.owed]).toEqual([1, 1, 1, 15000])
  })
})

describe('requests', () => {
  const user = { name: 'Asha' }
  it('accepts an edit and signs the log', () => {
    const r = parseUpdateRequest({ row: 7, firm: 'Delta', updates: { Status: 'Pilot', ETA: '9-Dec-26' }, log: 'Moved' }, user)
    expect(r).toEqual({ ok: true, upstream: { row: 7, firm: 'Delta', updates: { Status: 'Pilot', ETA: '9-Dec-26' }, note: '', log: 'Moved (by Asha in Shadow GTM)' } })
  })
  it('signs edits that carry no log line', () => {
    const a = parseUpdateRequest({ row: 7, firm: 'D', updates: { 'Next step': 'Call' } }, user)
    expect(a.ok && (a.upstream as { log: string }).log).toBe('Updated Next step by Asha in Shadow GTM')
    const b = parseUpdateRequest({ row: 7, firm: 'D', updates: {}, note: 'Spoke to owner' }, user)
    expect(b.ok && (b.upstream as { log: string }).log).toBe('Note added by Asha in Shadow GTM')
  })
  it('rejects unknown columns, bad status and bad ETA', () => {
    expect(parseUpdateRequest({ row: 7, firm: 'D', updates: { Owner: 'x' } }, user).ok).toBe(false)
    expect(parseUpdateRequest({ row: 7, firm: 'D', updates: { Status: 'Paying' } }, user).ok).toBe(false)
    expect(parseUpdateRequest({ row: 7, firm: 'D', updates: { ETA: '2026-12-09' } }, user).ok).toBe(false)
    expect(parseUpdateRequest({ row: 7, firm: 'D', updates: {} }, user).ok).toBe(false)
  })
  it('passes a note date through, and checks it: real, not in the future, at most 90 days back', () => {
    const r = parseUpdateRequest({ row: 7, firm: 'D', updates: {}, note: 'Meeting: met the owner', noteDate: '2026-12-03' }, user)
    expect(r.ok && (r.upstream as { noteDate?: string }).noteDate).toBe('2026-12-03')
    expect(parseUpdateRequest({ row: 7, firm: 'D', updates: {}, note: 'x', noteDate: '3-Dec-26' }, user).ok).toBe(false)
    expect(checkNoteDate(undefined, TODAY)).toEqual({ ok: true, date: TODAY })
    expect(checkNoteDate('', TODAY)).toEqual({ ok: true, date: TODAY })
    expect(checkNoteDate('2026-12-01', TODAY)).toEqual({ ok: true, date: '2026-12-01' })
    expect(checkNoteDate('2026-09-05', TODAY)).toEqual({ ok: true, date: '2026-09-05' })
    expect(checkNoteDate('2026-12-05', TODAY).ok).toBe(false)
    expect(checkNoteDate('2026-09-04', TODAY).ok).toBe(false)
    expect(checkNoteDate('2026-02-30', TODAY).ok).toBe(false)
  })
  it('creates a lead owned by Gagan, as the CRM does', () => {
    const r = parseUpdateRequest({ create: true, firm: 'New Cafe', updates: { Status: 'Yet to be connected' } }, user)
    expect(r.ok && r.upstream).toMatchObject({ create: true, owner: 'Gagan', log: 'Created by Asha in Shadow GTM' })
  })
  it('checks chat and draft bodies', () => {
    expect(parseChatRequest({ messages: [{ role: 'user', content: 'Which leads are overdue?' }] }).ok).toBe(true)
    expect(parseChatRequest({ messages: [{ role: 'system', content: 'x' }] }).ok).toBe(false)
    expect(parseDraftRequest({ row: 7, situation: 'RNR' }).ok).toBe(true)
    expect(parseDraftRequest({ row: 7, situation: '' }).ok).toBe(false)
  })
  it('validates every editable field', () => {
    expect([...VALIDATED_FIELDS].sort()).toEqual([...ALL_EDITABLE_FIELDS].sort())
  })
})

describe('weekly', () => {
  it('reads note dates', () => {
    expect(parseNoteDate('14 Oct note: hi')).toBe('2026-10-14')
    expect(parseNoteDate('Tue, 2 Dec 2025 call')).toBe('2025-12-02')
    expect(parseNoteDate('no date')).toBeNull()
  })
  it('spots stage changes and skips remaps', () => {
    expect(stageHit('Moved Follow up → Intent verified (CRM app)')).toBe('iv')
    expect(stageHit('stage changed to Pilot')).toBe('pilot')
    expect(stageHit('remapped to Pilot')).toBeNull()
  })
  it('numbers weeks from 21 Sep 2026', () => {
    expect(weekNo('2026-09-21')).toBe(1)
    expect(weekNo('2026-10-26')).toBe(6)
  })
  it('counts a lead, an implied meeting and a pilot in the right weeks', () => {
    const l = lead({ row: 2, brand: 'Test Cafe', stage: 'Pilot', history: ['2 Dec: Moved Demo completed → Pilot | 20 Nov: first call'] })
    const r = computeWeekly({ leads: [l] }, TODAY)
    const pilotWeek = r.weeks[weekNo('2026-12-02')]
    expect(pilotWeek.count.pilot).toBe(1)
    expect(pilotWeek.count.iv).toBe(1) // implied by the pilot
    expect(r.weeks[weekNo('2026-11-20')].count.lead).toBe(1)
    expect(r.undated).toEqual([])
  })
  it('puts a Pilot with no dated change in Undated', () => {
    const r = computeWeekly({ leads: [lead({ row: 2, brand: 'Nodate', stage: 'Pilot', history: [] })] }, TODAY)
    expect(r.undated.map((e) => e.type).sort()).toEqual(['lead', 'pilot'])
  })
  it('writes a zip-signed xlsx', () => {
    const bytes = makeXlsx(buildSheets(computeWeekly({ leads: [] }, TODAY), {}))
    expect([bytes[0], bytes[1]]).toEqual([0x50, 0x4b]) // "PK"
  })
})
