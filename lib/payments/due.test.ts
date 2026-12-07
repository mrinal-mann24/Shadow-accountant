// Fixtures are made up.
import { describe, expect, it } from 'vitest'
import { paymentDueOf, paymentLabel, renewalDate } from './due'

const TODAY = '2026-12-07'
const row = (billing_period: string, paid?: string) => ({ billing_period, paid_at: null, payment_date: paid ?? null })
const label = (p: ReturnType<typeof paymentDueOf>) => paymentLabel(p!, TODAY)

describe('paymentDueOf', () => {
  it('an unpaid renewal cycle wins: days from the oldest unpaid one', () => {
    const p = paymentDueOf([row('2026-11-01'), row('2026-12-01'), row('2026-10-01', '2026-10-05')], TODAY, '2027-01-01', true)
    expect(p).toEqual({ state: 'due', since: '2026-11-01', days: 36, quoted: true })
    expect(label(p)).toMatchObject({ text: 'Due 36 days', detail: 'since 1 Nov', tone: 'due' })
  })

  it('a HubSpot date on or before today is due; says when no bill went out', () => {
    const p = paymentDueOf([], TODAY, '2026-08-01', true)
    expect(p).toEqual({ state: 'due', since: '2026-08-01', days: 128, quoted: false })
    expect(label(p)).toMatchObject({ text: 'Due 128 days', detail: 'since 1 Aug, no bill sent' })
    expect(label(paymentDueOf([], TODAY, TODAY, true)).text).toBe('Due today')
    expect(label(paymentDueOf([], TODAY, '2026-12-06', true)).text).toBe('Due 1 day')
  })

  it('a later HubSpot date means paid till the day before', () => {
    const p = paymentDueOf([row('2026-12-01', '2026-12-05')], TODAY, '2027-01-01', true)
    expect(p).toEqual({ state: 'paid', on: '2026-12-05', until: '2026-12-31' })
    expect(label(p)).toMatchObject({ text: 'Paid till 31 Dec', detail: 'paid 5 Dec', tone: 'paid' })
    expect(label(paymentDueOf([], TODAY, '2027-09-01', true)).text).toBe('Paid till 31 Aug 2027')
  })

  it('trusts a paid renewal row when HubSpot has not moved the date yet', () => {
    expect(paymentDueOf([row('2026-12-01', '2026-12-05')], TODAY, '2026-12-01', true)).toMatchObject({ state: 'paid', on: '2026-12-05' })
  })

  it('no date set: "No due date" only when HubSpot was read; paid_at in IST; nothing without a deal', () => {
    expect(label(paymentDueOf([], TODAY, '1970-01-01', true))).toMatchObject({ text: 'No due date', tone: 'none' })
    expect(paymentDueOf([], TODAY, undefined, false)).toBeNull()
    expect(
      paymentDueOf([{ billing_period: '2026-12-01', paid_at: '2026-12-04T20:00:00Z', payment_date: null }], TODAY),
    ).toEqual({ state: 'paid', on: '2026-12-05', until: null })
    expect(paymentDueOf([row('2027-01-01')], TODAY)).toBeNull()
  })

  it('renewalDate drops blanks and the 1970 placeholder', () => {
    expect(renewalDate('2026-12-01')).toBe('2026-12-01')
    expect(renewalDate('1970-01-01')).toBeNull()
    expect(renewalDate('')).toBeNull()
    expect(renewalDate(null)).toBeNull()
  })
})
