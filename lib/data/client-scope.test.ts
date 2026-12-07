// Fixtures are made up (no real clients or people).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppUser } from '@/lib/auth/types'
import { ForbiddenError, ViewAsReadOnlyError } from '@/lib/auth/roles'
import { ScopeConflictError, ScopeInputError, scopeSettingKey } from '@/lib/client-scope/logic'
import { createFakeSupabase, type FakeTables } from './testing/fake-supabase'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/supabase/admin', () => ({ createAdminSupabase: () => state.db }))

import { changeClientScope, getClientScope } from './client-scope'

const C1 = '11111111-1111-4111-8111-111111111111'
const C2 = '22222222-2222-4222-8222-222222222222'
const M1 = '33333333-3333-4333-8333-333333333333'
const M2 = '44444444-4444-4444-8444-444444444444'
const NOW = new Date('2026-12-07T10:00:00Z')

const senior: AppUser = { id: 'u1', email: 'asha@example.com', name: 'Asha', role: 'senior_accountant', vaId: 'va1' }
const admin: AppUser = { id: 'u2', email: 'admin@example.com', name: 'Admin', role: 'admin', vaId: null }
const intern: AppUser = { id: 'u3', email: 'intern@example.com', name: 'Ira', role: 'intern', vaId: null, clientIds: [C1] }
const viewing: AppUser = { ...admin, role: 'engineer', viewingAs: { vaId: 'va1', name: 'Asha' } }

let tables: FakeTables

beforeEach(() => {
  tables = {
    clients: [
      { client_id: C1, client_name: 'Alpha Diner', va_id: 'va1' },
      { client_id: C2, client_name: 'Beta Cafe', va_id: 'va2' },
    ],
    va_meeting_transcripts: [
      { id: M1, client_id: C1 },
      { id: M2, client_id: C2 },
    ],
    settings: [],
  }
  state.db = createFakeSupabase(tables, { unique: { settings: [['key']] } }).client
})

const save = (text: string, sourceMeetingId: string | null = null) => ({ kind: 'save' as const, text, sourceMeetingId })

describe('client scope store', () => {
  it('saves, reads back and moves through shared and signed off', async () => {
    expect(await getClientScope(senior, C1)).toEqual({ current: null, history: [] })
    await changeClientScope(senior, C1, save('Included: GST returns', M1), 0, NOW)
    await changeClientScope(senior, C1, { kind: 'shared', on: '2026-12-07', via: 'whatsapp' }, 1, NOW)
    await changeClientScope(admin, C1, { kind: 'signed_off', on: '2026-12-07', via: 'whatsapp', note: 'Agreed' }, 1, NOW)
    const s = await getClientScope(senior, C1)
    expect(s?.current).toMatchObject({ version: 1, sourceMeetingId: M1, sharedBy: 'Asha', signedOffBy: 'Admin', signedOffNote: 'Agreed' })
    expect(tables.settings).toHaveLength(1)
    expect(tables.settings[0].key).toBe(scopeSettingKey(C1))
  })

  it('masks credentials before storing', async () => {
    await changeClientScope(senior, C1, save('Client sends: GST portal password: Abc@123 by the 5th'), 0, NOW)
    const stored = String(tables.settings[0].value)
    expect(stored).not.toContain('Abc@123')
    expect(stored).toContain('[hidden]')
  })

  it('keeps clients apart: no read or write outside the user’s clients', async () => {
    expect(await getClientScope(senior, C2)).toBeNull()
    await expect(changeClientScope(senior, C2, save('x'), 0, NOW)).rejects.toBeInstanceOf(ForbiddenError)
    expect(tables.settings).toHaveLength(0)
  })

  it('interns and view as cannot change the scope', async () => {
    await expect(changeClientScope(intern, C1, save('x'), 0, NOW)).rejects.toBeInstanceOf(ForbiddenError)
    await expect(changeClientScope(viewing, C1, save('x'), 0, NOW)).rejects.toBeInstanceOf(ViewAsReadOnlyError)
    expect(await getClientScope(intern, C1)).toEqual({ current: null, history: [] })
  })

  it('refuses a meeting of another client', async () => {
    await expect(changeClientScope(admin, C1, save('x', M2), 0, NOW)).rejects.toBeInstanceOf(ScopeInputError)
  })

  it('a stale version is a conflict, and nothing is overwritten', async () => {
    await changeClientScope(senior, C1, save('v1'), 0, NOW)
    await expect(changeClientScope(admin, C1, save('v2'), 0, NOW)).rejects.toBeInstanceOf(ScopeConflictError)
    expect((await getClientScope(admin, C1))?.current?.text).toBe('v1')
  })

  it('a row changed between the read and the write is a conflict (compare-and-swap on the note)', async () => {
    await changeClientScope(senior, C1, save('v1'), 0, NOW)
    const fake = createFakeSupabase(tables).client
    state.db = {
      from(table: string) {
        const q = fake.from(table)
        if (table !== 'settings') return q
        const update = q.update.bind(q)
        q.update = (patch: Record<string, unknown>) => {
          tables.settings[0].note = 'changed by someone else'
          return update(patch)
        }
        return q
      },
    }
    await expect(changeClientScope(admin, C1, save('v2'), 1, NOW)).rejects.toBeInstanceOf(ScopeConflictError)
    expect(String(tables.settings[0].value)).toContain('v1')
  })

  it('updates an existing empty row with no note', async () => {
    tables.settings.push({ key: scopeSettingKey(C1), value: '', note: null })
    await changeClientScope(senior, C1, save('v1'), 0, NOW)
    expect(tables.settings).toHaveLength(1)
    expect((await getClientScope(senior, C1))?.current?.version).toBe(1)
  })

  it('never overwrites a value it cannot read', async () => {
    tables.settings.push({ key: scopeSettingKey(C1), value: '{broken', note: null })
    await expect(getClientScope(senior, C1)).rejects.toThrow(/could not be read/)
    await expect(changeClientScope(senior, C1, save('v1'), 0, NOW)).rejects.toThrow(/could not be read/)
    expect(tables.settings[0].value).toBe('{broken')
  })
})
