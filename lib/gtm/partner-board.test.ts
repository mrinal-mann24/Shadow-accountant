// Fixtures are made up (no real businesses or people).
import { describe, expect, it } from 'vitest'
import { STAGES } from './constants'
import { normaliseCrmData } from './logic'
import { channelTotals, feeStatus, leadColumn, partnerColumn, partnerStats, referredBy } from './partner-board'
import type { Lead, Partner } from './types'

const partner = (p: Partial<Partner> & { name: string }): Partner => ({ referralList: [], ...p })

function leads(rows: { brand: string; status: string; referrer?: string; countsForFee?: string }[]): Lead[] {
  return normaliseCrmData({ leads: rows.map((r, i) => ({ row: i + 2, ...r })) }).leads
}

describe('leadColumn', () => {
  it('maps every Sheet status to the meeting stages', () => {
    expect(['Yet to be connected', 'Introduction', 'Follow up'].map(leadColumn)).toEqual(['Shared', 'Shared', 'Shared'])
    expect(['Intent verified', 'Evaluating', 'Demo scheduled', 'Demo completed', 'Demo conducted'].map(leadColumn)).toEqual(Array(5).fill('Connected'))
    expect(leadColumn('Pilot')).toBe('Committed')
    expect(['Parked', 'Discard'].map(leadColumn)).toEqual(['Dropped', 'Dropped'])
  })
  it('maps every stage in the Stage guide on purpose (a new stage must be added here, not fall back to Shared)', () => {
    expect(Object.fromEntries(STAGES.map((s) => [s, leadColumn(s)]))).toEqual({
      'Yet to be connected': 'Shared',
      Introduction: 'Shared',
      'Follow up': 'Shared',
      'Intent verified': 'Connected',
      Evaluating: 'Connected',
      'Demo conducted': 'Connected',
      Pilot: 'Committed',
      Paid: 'Committed',
      Parked: 'Dropped',
      Discard: 'Dropped',
    })
  })
  it('ignores case and spacing, and counts an unknown status as Shared', () => {
    expect(leadColumn('  pilot ')).toBe('Committed')
    expect(leadColumn('Something new')).toBe('Shared')
    expect(leadColumn('')).toBe('Shared')
  })
})

describe('partnerColumn', () => {
  it('reads the free-text Stage used in the Channel partners tab', () => {
    expect(partnerColumn({ stage: 'Contacted' })).toBe('Contacted')
    expect(partnerColumn({ stage: 'Intro call / meeting' })).toBe('Intro call / meeting')
    expect(partnerColumn({ stage: 'Terms agreed' })).toBe('Terms agreed')
    expect(partnerColumn({ stage: 'Active (referring)' })).toBe('Referring')
    expect(partnerColumn({ stage: 'Producing' })).toBe('Producing')
    expect(partnerColumn({ stage: 'Parked' })).toBe('Parked / Discard')
    expect(partnerColumn({ stage: 'Discard' })).toBe('Parked / Discard')
  })
  it('falls back to Status, then to Contacted', () => {
    expect(partnerColumn({ status: 'Not interested' })).toBe('Parked / Discard')
    expect(partnerColumn({})).toBe('Contacted')
    expect(partnerColumn({ stage: 'Something new', status: 'Parked' })).toBe('Contacted')
  })
})

describe('feeStatus', () => {
  it('reads Counts for fee', () => {
    expect(feeStatus({ countsForFee: 'Owed (earned 10-Oct: connected with the owner)' })).toBe('Owed')
    expect(feeStatus({ countsForFee: 'No (per Raghav 4-Nov)' })).toBe('No')
    expect(feeStatus({ countsForFee: 'Potential' })).toBe('Potential')
    expect(feeStatus({ countsForFee: 'Nothing agreed' })).toBe('Potential')
    expect(feeStatus({})).toBeUndefined()
  })
})

describe('partnerStats and channelTotals', () => {
  const all = leads([
    { brand: 'Alpha Diner', status: 'Pilot', referrer: 'Asha Testpartner', countsForFee: 'Owed' },
    { brand: 'Beta Cafe', status: 'Demo conducted', referrer: 'Asha Testpartner', countsForFee: 'Owed (per Raghav 4-Nov)' },
    { brand: 'Gamma Grill', status: 'Parked', referrer: 'Asha Testpartner', countsForFee: 'Owed (meeting held, then parked)' },
    { brand: 'Delta Foods', status: 'Introduction', referrer: 'Asha Testpartner', countsForFee: 'Potential' },
    { brand: 'Eta Bakes', status: 'Yet to be connected', referrer: 'Ravi Sample', countsForFee: 'No' },
    { brand: 'Theta Kitchen', status: 'Pilot' },
  ])
  const asha = partner({ name: 'Asha Testpartner', stage: 'Producing', rate: 10000, paid: 20000 })
  const ravi = partner({ name: 'Ravi Sample', stage: 'Contacted' })

  it("counts a partner's leads by stage and owes by Counts for fee, not by current stage", () => {
    const s = partnerStats(asha, all)
    expect(s.column).toBe('Producing')
    expect(s.leads.map((l) => l.brand)).toEqual(['Alpha Diner', 'Beta Cafe', 'Gamma Grill', 'Delta Foods'])
    expect(s.counts).toEqual({ Shared: 1, Connected: 1, Committed: 1, Dropped: 1 })
    expect(s).toMatchObject({ owedLeads: 3, rate: 10000, owed: 30000, paid: 20000, balance: 10000 })
  })

  it('uses the default rate when Terms has no amount, and leaves paid untracked when blank', () => {
    const s = partnerStats(ravi, all)
    expect(s).toMatchObject({ counts: { Shared: 1, Connected: 0, Committed: 0, Dropped: 0 }, owedLeads: 0, rate: 10000, owed: 0 })
    expect(s.paid).toBeUndefined()
    expect(s.balance).toBeUndefined()
  })

  it('never counts a lead with no referrer, or a partner with no name', () => {
    expect(referredBy(partner({ name: '' }), all)).toEqual([])
    const t = channelTotals([partnerStats(asha, all), partnerStats(ravi, all)])
    expect(t).toEqual({ counts: { Shared: 2, Connected: 1, Committed: 1, Dropped: 1 }, leads: 5, owed: 30000, paid: 20000, balance: 10000 })
  })

  it('totals leave paid untracked when no partner has a paid amount', () => {
    const t = channelTotals([partnerStats(ravi, all)])
    expect(t.paid).toBeUndefined()
    expect(t.balance).toBeUndefined()
  })
})
