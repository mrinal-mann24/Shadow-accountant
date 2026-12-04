import { describe, expect, it } from 'vitest'
import {
  DEFAULT_STATUS,
  findLeadRow,
  headerIndex,
  LEAD_MOVED_ERROR,
  logEntry,
  planLeadCreate,
  planLeadEdit,
  prependUpdate,
  sheetDate,
} from './sheet-write'

const HEADER = [
  'Firm', 'Status', 'Profile', 'Accounting software and POS', 'Person we met', 'Date first met', 'Their problem',
  'Why they care', 'What we offer them', 'Blocker', 'Pending with', 'Next step', 'ETA', 'Latest update',
  'Why it did not resonate', 'Referred by', 'Counts for fee', 'Park reason', 'Lead source', 'Source URL',
  'Expansion stars', 'Franchise?', 'Stuck reason', 'Likely path', 'Funnel', 'Owner',
]
const col = (name: string) => HEADER.indexOf(name)

/** A data row with the given cells by header name; trailing blanks are dropped, as the Sheets API does. */
function row(cells: Record<string, string>): string[] {
  const r = HEADER.map((h) => cells[h] ?? '')
  while (r.length && r[r.length - 1] === '') r.pop()
  return r
}

function grid(): string[][] {
  return [
    HEADER,
    row({ Firm: 'Cafe Alpha', Status: 'Introduction', 'Latest update': '13-Nov-26: Email draft prepared. | Earlier: 6-Nov-26: ETA still blank.' }),
    row({ Firm: 'Bistro  Beta', Status: 'Pilot', 'Person we met': 'Owner A', ETA: '5-Dec-26', 'Next step': 'Share logins' }),
    row({ Firm: 'Diner Gamma' }),
  ]
}

const TODAY = '2026-12-04'

describe('sheetDate and logEntry', () => {
  it('formats single-digit days without a leading zero', () => {
    expect(sheetDate('2026-12-04')).toBe('4-Dec-26')
    expect(sheetDate('2026-01-09')).toBe('9-Jan-26')
  })
  it('handles double-digit days and the year rollover', () => {
    expect(sheetDate('2026-11-13')).toBe('13-Nov-26')
    expect(sheetDate('2026-12-31')).toBe('31-Dec-26')
    expect(sheetDate('2027-01-01')).toBe('1-Jan-27')
  })
  it('throws on a bad date', () => {
    expect(() => sheetDate('4 Dec 2026')).toThrow()
    expect(() => sheetDate('2026-13-01')).toThrow()
  })
  it('logEntry prefixes the sheet date', () => {
    expect(logEntry(TODAY, 'Called')).toBe('4-Dec-26: Called')
  })
})

describe('prependUpdate', () => {
  it('returns the entry alone when old is blank', () => {
    expect(prependUpdate('', 'new')).toBe('new')
    expect(prependUpdate('   ', 'new')).toBe('new')
  })
  it('tags plain old text with Earlier', () => {
    expect(prependUpdate('  4 Nov 2026: called ', 'new')).toBe('new | Earlier: 4 Nov 2026: called')
    expect(prependUpdate('13-Nov-26: A. | Earlier: 6-Nov-26: B.', 'new')).toBe('new | Earlier: 13-Nov-26: A. | Earlier: 6-Nov-26: B.')
  })
  it('does not double an existing Earlier prefix', () => {
    expect(prependUpdate('Earlier: 6-Nov-26: B.', 'new')).toBe('new | Earlier: 6-Nov-26: B.')
    expect(prependUpdate('earlier: x', 'new')).toBe('new | earlier: x')
  })
})

describe('headerIndex', () => {
  it('finds headers in any order, trimmed and case-insensitive', () => {
    const shuffled = ['  owner ', 'ETA', 'Latest Update', 'firm', 'STATUS']
    expect(headerIndex(shuffled, 'Owner')).toBe(0)
    expect(headerIndex(shuffled, 'Latest update')).toBe(2)
    expect(headerIndex(shuffled, 'Firm')).toBe(3)
    expect(headerIndex(shuffled, 'Status')).toBe(4)
    expect(headerIndex(shuffled, 'Next step')).toBe(-1)
  })
})

describe('findLeadRow', () => {
  it('trusts the row when its Firm matches (normalised)', () => {
    expect(findLeadRow(grid(), 2, 'Cafe Alpha')).toBe(2)
    expect(findLeadRow(grid(), 3, ' bistro beta ')).toBe(3)
  })
  it('finds the lead when rows have shifted', () => {
    expect(findLeadRow(grid(), 2, 'Diner Gamma')).toBe(4)
    expect(findLeadRow(grid(), 99, 'Cafe Alpha')).toBe(2)
  })
  it('gives null for duplicates or a missing firm', () => {
    const g = [...grid(), row({ Firm: 'cafe   alpha' })]
    expect(findLeadRow(g, 4, 'Cafe Alpha')).toBeNull()
    expect(findLeadRow(g, 2, 'Cafe Alpha')).toBeNull()
    expect(findLeadRow(grid(), 2, 'Unknown Place')).toBeNull()
    expect(findLeadRow(grid(), 2, '')).toBeNull()
  })
})

describe('planLeadEdit', () => {
  const base = { grid: grid(), row: 2, firm: 'Cafe Alpha', note: '', log: 'Updated', todayIso: TODAY }

  it('writes one cell per changed field plus Latest update', () => {
    const p = planLeadEdit({
      ...base,
      updates: {
        Status: 'Pilot',
        'Person we met': 'Owner B',
        'Accounting software and POS': 'Tool X',
        'Next step': 'Send deck',
        'Pending with': 'Us',
        ETA: '5-Dec-26',
      },
    })
    expect(p.ok).toBe(true)
    if (!p.ok) return
    expect(p.row).toBe(2)
    expect(p.cells).toEqual([
      { row: 2, col: col('Status'), value: 'Pilot' },
      { row: 2, col: col('Person we met'), value: 'Owner B' },
      { row: 2, col: col('Accounting software and POS'), value: 'Tool X' },
      { row: 2, col: col('Next step'), value: 'Send deck' },
      { row: 2, col: col('Pending with'), value: 'Us' },
      { row: 2, col: col('ETA'), value: '5-Dec-26' },
      {
        row: 2,
        col: col('Latest update'),
        value: '4-Dec-26: Updated | Earlier: 13-Nov-26: Email draft prepared. | Earlier: 6-Nov-26: ETA still blank.',
      },
    ])
  })

  it('clears ETA with an empty string', () => {
    const p = planLeadEdit({ ...base, row: 3, firm: 'Bistro Beta', updates: { ETA: '' } })
    if (!p.ok) throw new Error(p.error)
    expect(p.cells[0]).toEqual({ row: 3, col: col('ETA'), value: '' })
  })

  it('skips unchanged cells but always writes Latest update', () => {
    const p = planLeadEdit({
      ...base,
      row: 3,
      firm: 'Bistro Beta',
      updates: { Status: 'Pilot', 'Person we met': 'Owner A', ETA: '5-Dec-26', 'Next step': 'Share logins' },
    })
    if (!p.ok) throw new Error(p.error)
    expect(p.cells).toEqual([{ row: 3, col: col('Latest update'), value: '4-Dec-26: Updated' }])
  })

  it('joins the signed log and the note', () => {
    const p = planLeadEdit({
      ...base,
      row: 4,
      firm: 'Diner Gamma',
      updates: { Status: 'Pilot' },
      log: 'Moved Introduction → Pilot (by Asha in Shadow GTM)',
      note: 'Owner shared logins',
    })
    if (!p.ok) throw new Error(p.error)
    expect(p.cells.at(-1)).toEqual({
      row: 4,
      col: col('Latest update'),
      value: '4-Dec-26: Moved Introduction → Pilot (by Asha in Shadow GTM). Owner shared logins',
    })
  })

  it('writes to the shifted row when the Sheet was sorted', () => {
    const p = planLeadEdit({ ...base, row: 2, firm: 'Diner Gamma', updates: { 'Next step': 'Call' } })
    if (!p.ok) throw new Error(p.error)
    expect(p.row).toBe(4)
    expect(p.cells.every((c) => c.row === 4)).toBe(true)
  })

  it('gives 409 when the lead is gone', () => {
    expect(planLeadEdit({ ...base, firm: 'Unknown Place', updates: { Status: 'Pilot' } })).toEqual({
      ok: false,
      status: 409,
      error: LEAD_MOVED_ERROR,
    })
  })

  it('gives 500 when a needed header is missing', () => {
    const g = grid()
    g[0] = HEADER.filter((h) => h !== 'Pending with' && h !== 'Latest update')
    const p = planLeadEdit({ ...base, grid: g, updates: { 'Pending with': 'Us' } })
    expect(p.ok).toBe(false)
    if (p.ok) return
    expect(p.status).toBe(500)
    expect(p.error).toContain('Latest update')
    expect(p.error).toContain('Pending with')
  })
})

describe('planLeadCreate', () => {
  const base = { grid: grid(), note: 'Met at an expo', log: 'Created by Asha in Shadow GTM', owner: 'Owner One', todayIso: TODAY }

  it('appends a full-width row with Status defaulting', () => {
    const p = planLeadCreate({ ...base, firm: 'New Eatery', updates: { 'Next step': 'Intro call' }, leadSource: 'Referral' })
    expect(p.mode).toBe('append')
    if (p.mode !== 'append') return
    expect(p.values).toHaveLength(HEADER.length)
    expect(p.values[col('Firm')]).toBe('New Eatery')
    expect(p.values[col('Status')]).toBe(DEFAULT_STATUS)
    expect(p.values[col('Next step')]).toBe('Intro call')
    expect(p.values[col('Owner')]).toBe('Owner One')
    expect(p.values[col('Lead source')]).toBe('Referral')
    expect(p.values[col('Latest update')]).toBe('4-Dec-26: Created by Asha in Shadow GTM. Met at an expo')
    expect(p.values[col('Profile')]).toBe('')
  })

  it('keeps a given Status and leaves Lead source blank when not given', () => {
    const p = planLeadCreate({ ...base, firm: 'New Eatery', updates: { Status: 'Introduction' } })
    if (p.mode !== 'append') throw new Error('expected append')
    expect(p.values[col('Status')]).toBe('Introduction')
    expect(p.values[col('Lead source')]).toBe('')
  })

  it('turns into an edit when the firm already exists, without touching Owner or Lead source', () => {
    const p = planLeadCreate({ ...base, firm: 'bistro beta', updates: { 'Next step': 'Demo' }, leadSource: 'Referral' })
    expect(p.mode).toBe('edit')
    if (p.mode !== 'edit' || !p.plan.ok) throw new Error('expected an ok edit')
    expect(p.plan.row).toBe(3)
    expect(p.plan.cells).toEqual([
      { row: 3, col: col('Next step'), value: 'Demo' },
      { row: 3, col: col('Latest update'), value: '4-Dec-26: Created by Asha in Shadow GTM. Met at an expo' },
    ])
  })

  it('refuses a firm that is on two rows', () => {
    const p = planLeadCreate({ ...base, grid: [...grid(), row({ Firm: 'Cafe Alpha' })], firm: 'Cafe Alpha', updates: {} })
    expect(p).toMatchObject({ mode: 'edit', plan: { ok: false, status: 409 } })
  })

  it('gives a 500 plan when a needed header is missing', () => {
    const g = grid()
    g[0] = HEADER.filter((h) => h !== 'Owner')
    const p = planLeadCreate({ ...base, grid: g, firm: 'New Eatery', updates: {} })
    expect(p).toMatchObject({ mode: 'edit', plan: { ok: false, status: 500 } })
  })
})
