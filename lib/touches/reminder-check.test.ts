import { describe, expect, it } from 'vitest'
import { parseEnabled } from './ledger'
import { emptyNudgeLedger, type NudgeLedger } from './nudge-plan'
import {
  CLIENT_NOT_ON_REMINDERS,
  nudgesMode,
  REMINDER_BLOCKS,
  reminderBlock,
  REMINDERS_OFF,
  REMINDERS_USED_UP,
  SENSITIVE_NO_REMINDER,
} from './reminder-check'
import type { TouchesEnabled } from './types'

const A = '11111111-1111-4111-8111-111111111111'
const enabled: TouchesEnabled = { clientIds: [A], enabledAt: '2026-12-03T06:52:05Z', nudgesFrom: '2026-12-03T11:50:44Z' }
const withNudges = (n: number, mode: 'live' | 'shadow' = 'live'): NudgeLedger => {
  const l = emptyNudgeLedger()
  l.items.f1 = {
    clientId: A,
    nudges: Array.from({ length: n }, (_, k) => ({ at: `2026-12-0${k + 4}T04:00:00.000Z`, n: k + 1, mode, status: mode === 'live' ? ('sent' as const) : ('shadow' as const), text: 'x' })),
  }
  return l
}
const check = (o: Partial<Parameters<typeof reminderBlock>[0]> = {}) =>
  reminderBlock({ clientId: A, followUpId: 'f1', item: 'November month data', enabled, ledger: emptyNudgeLedger(), mode: 'live', ...o })

describe('reminderBlock (can Shadow actually send the reminder?)', () => {
  it('allows a document of a client in the reminder pilot, in live and trial mode', () => {
    expect(check()).toBeNull()
    expect(check({ mode: 'shadow' })).toBeNull()
    expect(check({ ledger: withNudges(1) })).toBeNull()
  })

  it('gives the reason when Shadow would not send it', () => {
    expect(check({ mode: 'off' })).toBe(REMINDERS_OFF)
    expect(check({ enabled: null })).toBe(CLIENT_NOT_ON_REMINDERS)
    expect(check({ enabled: { ...enabled, clientIds: [] } })).toBe(CLIENT_NOT_ON_REMINDERS)
    expect(check({ enabled: { clientIds: [A], enabledAt: enabled.enabledAt } })).toBe(CLIENT_NOT_ON_REMINDERS) // nudges never switched on
    expect(check({ item: 'Fee payment for November' })).toBe(SENSITIVE_NO_REMINDER)
    expect(check({ item: 'GST portal login' })).toBe(SENSITIVE_NO_REMINDER)
    expect(check({ ledger: withNudges(2) })).toBe(REMINDERS_USED_UP)
  })

  it('counts like the job: in live mode, trial reminders only posted to Teams do not count', () => {
    expect(check({ ledger: withNudges(2, 'shadow') })).toBeNull()
    expect(check({ ledger: withNudges(2, 'shadow'), mode: 'shadow' })).toBe(REMINDERS_USED_UP)
  })

  it('every reason is plain text the user can act on, and the mode switch reads NUDGES_MODE', () => {
    for (const r of REMINDER_BLOCKS) expect(r).toMatch(/^Shadow .+\.$/)
    expect(REMINDERS_USED_UP).toContain('2 reminders')
    expect(nudgesMode(undefined)).toBe('off')
    expect(nudgesMode(' Live ')).toBe('live')
    expect(nudgesMode('yes')).toBe('off')
  })
})

describe('nudgesClientIds', () => {
  const raw = (extra: object) => parseEnabled(JSON.stringify({ clientIds: [A], enabledAt: '2026-12-03T06:52:05Z', nudgesFrom: '2026-12-03T11:50:44Z', ...extra }))
  const block = (e: TouchesEnabled | null) => reminderBlock({ clientId: A, followUpId: 'f1', item: 'Bank statement', enabled: e, ledger: emptyNudgeLedger(), mode: 'live' })
  it('limits reminders only; a bad value allows none and leaves touches on', () => {
    expect(block(raw({}))).toBeNull()
    expect(block(raw({ nudgesClientIds: [A] }))).toBeNull()
    for (const bad of [[], 'all', ['x'], null]) {
      expect(raw({ nudgesClientIds: bad })?.clientIds).toEqual([A])
      expect(block(raw({ nudgesClientIds: bad }))).toBe(CLIENT_NOT_ON_REMINDERS)
    }
  })
})
