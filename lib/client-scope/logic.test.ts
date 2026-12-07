// Fixtures are made up (no real clients or people).
import { describe, expect, it } from 'vitest'
import {
  applyScopeChange,
  cleanScopeText,
  EMPTY_SCOPE,
  emailScopeMessage,
  istYmd,
  MAX_HISTORY,
  meetingSubject,
  parseStoredScope,
  SCOPE_TEMPLATE,
  ScopeConflictError,
  ScopeInputError,
  scopeStatus,
  serializeScope,
  whatsappScopeMessage,
  type StoredScope,
} from './logic'

const T1 = '2026-12-07T10:00:00.000Z' // 7 Dec, 3:30 pm IST
const T2 = '2026-12-08T10:00:00.000Z'

function saved(text = 'Included: GST returns'): StoredScope {
  return applyScopeChange(EMPTY_SCOPE, { kind: 'save', text, sourceMeetingId: 'm1' }, 0, 'Asha', T1)
}

describe('applyScopeChange: save', () => {
  it('writes version 1 as a draft', () => {
    const s = saved()
    expect(s.current).toMatchObject({ version: 1, text: 'Included: GST returns', writtenBy: 'Asha', writtenAt: T1, sourceMeetingId: 'm1' })
    expect(s.history).toEqual([])
    expect(scopeStatus(s)).toBe('draft')
  })

  it('a new text makes a new version, keeps the old one and resets sharing and sign-off', () => {
    const signed = applyScopeChange(saved(), { kind: 'signed_off', on: '2026-12-07', via: 'whatsapp', note: 'Agreed' }, 1, 'Asha', T1)
    const v2 = applyScopeChange(signed, { kind: 'save', text: 'Included: GST and TDS', sourceMeetingId: null }, 1, 'Ravi', T2)
    expect(v2.current).toMatchObject({ version: 2, writtenBy: 'Ravi', sharedOn: null, signedOffOn: null, signedOffNote: null })
    expect(v2.history.map((h) => [h.version, h.signedOffOn])).toEqual([[1, '2026-12-07']])
    expect(scopeStatus(v2)).toBe('draft')
  })

  it('saving the same text again changes nothing', () => {
    const s = saved()
    expect(applyScopeChange(s, { kind: 'save', text: '  Included: GST returns \r\n', sourceMeetingId: 'm1' }, 1, 'Ravi', T2)).toBe(s)
  })

  it('keeps at most MAX_HISTORY old versions', () => {
    let s = saved('v1')
    for (let v = 2; v <= MAX_HISTORY + 5; v++) s = applyScopeChange(s, { kind: 'save', text: `v${v}`, sourceMeetingId: null }, v - 1, 'A', T1)
    expect(s.current?.version).toBe(MAX_HISTORY + 5)
    expect(s.history).toHaveLength(MAX_HISTORY)
    expect(s.history[0].version).toBe(MAX_HISTORY + 4)
  })

  it('refuses the untouched template', () => {
    expect(() => applyScopeChange(EMPTY_SCOPE, { kind: 'save', text: `${SCOPE_TEMPLATE}\n`, sourceMeetingId: null }, 0, 'A', T1)).toThrow(/Write the scope/)
  })

  it('refuses an empty or too long text', () => {
    expect(() => applyScopeChange(EMPTY_SCOPE, { kind: 'save', text: ' \n ', sourceMeetingId: null }, 0, 'A', T1)).toThrow(ScopeInputError)
    expect(() => applyScopeChange(EMPTY_SCOPE, { kind: 'save', text: 'x'.repeat(6001), sourceMeetingId: null }, 0, 'A', T1)).toThrow(/6000/)
  })

  it('refuses a change made on an older version', () => {
    const s = saved()
    expect(() => applyScopeChange(s, { kind: 'save', text: 'other', sourceMeetingId: null }, 0, 'A', T2)).toThrow(ScopeConflictError)
    expect(() => applyScopeChange(EMPTY_SCOPE, { kind: 'save', text: 'x', sourceMeetingId: null }, 1, 'A', T2)).toThrow(ScopeConflictError)
  })
})

describe('applyScopeChange: shared and signed off', () => {
  it('records sharing on the current version', () => {
    const s = applyScopeChange(saved(), { kind: 'shared', on: '2026-12-07', via: 'email' }, 1, 'Ravi', T2)
    expect(s.current).toMatchObject({ sharedOn: '2026-12-07', sharedVia: 'email', sharedBy: 'Ravi', signedOffOn: null })
    expect(scopeStatus(s)).toBe('shared')
  })

  it('sign-off keeps the share and records the reply', () => {
    const shared = applyScopeChange(saved(), { kind: 'shared', on: '2026-12-07', via: 'email' }, 1, 'Ravi', T2)
    const s = applyScopeChange(shared, { kind: 'signed_off', on: '2026-12-08', via: 'email', note: '  Agreed, thanks ' }, 1, 'Asha', T2)
    expect(s.current).toMatchObject({
      sharedOn: '2026-12-07',
      sharedBy: 'Ravi',
      signedOffOn: '2026-12-08',
      signedOffVia: 'email',
      signedOffBy: 'Asha',
      signedOffNote: 'Agreed, thanks',
    })
    expect(scopeStatus(s)).toBe('signed_off')
  })

  it('sign-off on a call without a share counts as shared, with no share channel', () => {
    const s = applyScopeChange(saved(), { kind: 'signed_off', on: '2026-12-07', via: 'call', note: null }, 1, 'Asha', T1)
    expect(s.current).toMatchObject({ sharedOn: '2026-12-07', sharedVia: null, signedOffVia: 'call', signedOffNote: null })
  })

  it('checks the dates in IST', () => {
    const s = saved()
    expect(() => applyScopeChange(s, { kind: 'shared', on: '2026-12-06', via: 'email' }, 1, 'A', T2)).toThrow(/before the scope/)
    expect(() => applyScopeChange(s, { kind: 'shared', on: '2026-12-09', via: 'email' }, 1, 'A', T2)).toThrow(/future/)
    expect(() => applyScopeChange(s, { kind: 'shared', on: '7-12-2026', via: 'email' }, 1, 'A', T2)).toThrow(/valid date/)
    // 8 Dec 00:30 IST is still 7 Dec in UTC: 8 Dec is today, not the future.
    expect(applyScopeChange(s, { kind: 'shared', on: '2026-12-08', via: 'email' }, 1, 'A', '2026-12-07T19:00:00.000Z').current?.sharedOn).toBe('2026-12-08')
    const shared = applyScopeChange(s, { kind: 'shared', on: '2026-12-08', via: 'email' }, 1, 'A', T2)
    expect(() => applyScopeChange(shared, { kind: 'signed_off', on: '2026-12-07', via: 'email', note: null }, 1, 'A', T2)).toThrow(/before it was shared/)
  })

  it('a signed-off scope cannot be marked shared again (a stale page cannot rewrite the record)', () => {
    const signed = applyScopeChange(saved(), { kind: 'signed_off', on: '2026-12-07', via: 'email', note: null }, 1, 'A', T2)
    expect(() => applyScopeChange(signed, { kind: 'shared', on: '2026-12-08', via: 'whatsapp' }, 1, 'B', T2)).toThrow(/already signed off/)
    expect(() => applyScopeChange(signed, { kind: 'signed_off', on: '2026-12-08', via: 'email', note: null }, 1, 'B', T2)).toThrow(/already signed off/)
  })

  it('a share can be recorded again before sign-off (for example on email after WhatsApp)', () => {
    const wa = applyScopeChange(saved(), { kind: 'shared', on: '2026-12-07', via: 'whatsapp' }, 1, 'A', T2)
    expect(applyScopeChange(wa, { kind: 'shared', on: '2026-12-08', via: 'email' }, 1, 'A', T2).current).toMatchObject({ sharedOn: '2026-12-08', sharedVia: 'email' })
  })

  it('needs a scope first', () => {
    expect(() => applyScopeChange(EMPTY_SCOPE, { kind: 'shared', on: '2026-12-07', via: 'email' }, 0, 'A', T1)).toThrow(/Write the scope first/)
  })
})

describe('stored value', () => {
  it('round-trips and treats a missing row as no scope', () => {
    const s = applyScopeChange(saved(), { kind: 'save', text: 'v2', sourceMeetingId: null }, 1, 'A', T2)
    expect(parseStoredScope(serializeScope(s))).toEqual(s)
    expect(parseStoredScope(null)).toEqual(EMPTY_SCOPE)
    expect(parseStoredScope('')).toEqual(EMPTY_SCOPE)
    expect(scopeStatus(EMPTY_SCOPE)).toBe('none')
  })

  it('throws on a value it cannot read, so it is never overwritten', () => {
    expect(() => parseStoredScope('{oops')).toThrow(/could not be read/)
    expect(() => parseStoredScope('{"current":{"version":"x"}}')).toThrow(/could not be read/)
    expect(() => parseStoredScope('42')).toThrow(/could not be read/)
  })

  it('drops unknown channels and bad dates', () => {
    const v = parseStoredScope(JSON.stringify({ current: { version: 1, text: 'x', sharedOn: 'soon', sharedVia: 'fax' }, history: [{ bad: 1 }] }))
    expect(v.current).toMatchObject({ sharedOn: null, sharedVia: null })
    expect(v.history).toEqual([])
  })
})

describe('helpers', () => {
  it('cleans the text', () => {
    expect(cleanScopeText('a  \r\n\r\n\r\n\nb\t')).toBe('a\n\nb')
  })
  it('istYmd', () => {
    expect(istYmd('2026-12-07T19:00:00Z')).toBe('2026-12-08')
    expect(istYmd('nope')).toBe('')
  })
  it('builds the share messages with the sign-off ask', () => {
    const wa = whatsappScopeMessage('Alpha Diner', 'Included: GST', 'Asha')
    expect(wa).toContain('Hi Alpha Diner team,')
    expect(wa).toContain('Included: GST')
    expect(wa).toContain('Please reply "Agreed" to confirm')
    expect(wa.endsWith('Asha')).toBe(true)
    const mail = emailScopeMessage('Alpha Diner', 'Included: GST', null)
    expect(mail.subject).toBe('Scope of our Virtual Accounting service: Alpha Diner')
    expect(mail.body.endsWith('Team AI Accountant')).toBe(true)
  })
  it('meeting subject', () => {
    expect(meetingSubject('Onboarding call', '  Kick-off  with owner ')).toBe('Onboarding call: Kick-off with owner')
    expect(meetingSubject('Review call', '')).toBe('Review call')
  })
})
