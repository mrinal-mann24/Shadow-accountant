import { describe, expect, it } from 'vitest'
import { agreedDate } from './nudge-store'

// Asked Tue 1 Dec 2026 10:00 IST: the default due date is Thu 3 Dec 19:00 IST (2 business days).
const ASKED = '2026-12-01T04:30:00.000Z'
const DEFAULT_DUE = '2026-12-03T13:30:00.000Z'

describe('agreedDate', () => {
  it('is null while the due date is the default a new request gets', () => {
    expect(agreedDate(DEFAULT_DUE, ASKED)).toBeNull()
    expect(agreedDate('2026-12-03T19:00:00+05:30', ASKED)).toBeNull() // same instant, other format
  })

  it('is the due date once it was moved (client ETA or Extend), later or earlier', () => {
    expect(agreedDate('2026-12-04T19:00:00+05:30', ASKED)).toBe('2026-12-04T13:30:00.000Z')
    expect(agreedDate('2026-12-02T19:00:00+05:30', ASKED)).toBe('2026-12-02T13:30:00.000Z')
  })

  it('is null without a readable due date or ask time', () => {
    expect(agreedDate(null, ASKED)).toBeNull()
    expect(agreedDate('soon', ASKED)).toBeNull()
    expect(agreedDate(DEFAULT_DUE, 'nope')).toBeNull()
  })
})
