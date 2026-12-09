// Fixtures are made up (no real clients or people).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppUser } from '@/lib/auth/types'
import { ForbiddenError, ViewAsReadOnlyError } from '@/lib/auth/roles'
import { LINKS_SETTING_KEY, LinkInputError, parseLinkStore } from '@/lib/gtm/ops-link'
import { createFakeSupabase, type FakeTables } from './testing/fake-supabase'

const state = vi.hoisted(() => ({ db: null as unknown, fail: null as null | ((c: { table: string; op: string }) => { message: string } | null) }))
vi.mock('@/lib/supabase/admin', () => ({ createAdminSupabase: () => state.db }))

import { changeOpsLink, createOpsClient, getOpsLinkData, normaliseGroupId, setWhatsappGroup } from './gtm-ops'

const C1 = '11111111-1111-4111-8111-111111111111'
const C2 = '22222222-2222-4222-8222-222222222222'
const NOW = new Date('2026-12-07T20:00:00Z') // 8 Dec 1:30 am IST

const admin: AppUser = { id: 'u2', email: 'admin@example.com', name: 'Admin', role: 'admin', vaId: null }
const engineer: AppUser = { id: 'u4', email: 'eng@example.com', name: 'Eng', role: 'engineer', vaId: null }
const senior: AppUser = { id: 'u1', email: 'asha@example.com', name: 'Asha', role: 'senior_accountant', vaId: 'va1' }
const viewing: AppUser = { ...engineer, viewingAs: { vaId: 'va1', name: 'Asha' } }

let tables: FakeTables

beforeEach(() => {
  tables = {
    clients: [
      { client_id: C1, client_name: 'Alpha Diner', va_id: 'va1', status: 'Active', created_at: '2026-11-20T08:00:00Z', onboarding_date: null, whatsapp_group_id: '120363000000000001', hubspot_deal_id: null },
      { client_id: C2, client_name: 'Beta Cafe Co', va_id: 'va2', status: 'Active', created_at: '2026-09-01T08:00:00Z', onboarding_date: null, whatsapp_group_id: null, hubspot_deal_id: 'd1' },
    ],
    vas: [
      { va_id: 'va1', va_name: 'Asha', status: 'active' },
      { va_id: 'va2', va_name: 'Ravi', status: 'active' },
      { va_id: 'va3', va_name: 'Old Hand', status: 'inactive' },
    ],
    client_scores: [{ client_id: C1, va_id: 'va1', service_score: 82, mood_score: 70, computed_at: new Date(Date.now() - 3 * 3_600_000).toISOString() /* fresh: screens hide scores older than 36 h */ }],
    settings: [],
  }
  state.fail = null
  state.db = createFakeSupabase(tables, { unique: { settings: [['key']] }, fail: (c) => state.fail?.(c) ?? null }).client
})

const stored = () => parseLinkStore(String(tables.settings.find((s) => s.key === LINKS_SETTING_KEY)?.value ?? ''))

describe('who may use it', () => {
  it('refuses a Senior Accountant and an Engineer viewing as someone', async () => {
    await expect(getOpsLinkData(senior)).rejects.toBeInstanceOf(ForbiddenError)
    await expect(getOpsLinkData(viewing)).rejects.toBeInstanceOf(ForbiddenError)
    await expect(changeOpsLink(senior, { kind: 'not_gtm', clientId: C1 })).rejects.toBeInstanceOf(ForbiddenError)
    await expect(changeOpsLink(viewing, { kind: 'not_gtm', clientId: C1 })).rejects.toBeInstanceOf(ViewAsReadOnlyError)
    await expect(createOpsClient(viewing, { name: 'Gamma', vaId: 'va1', city: null, lead: 'Gamma' })).rejects.toBeInstanceOf(ViewAsReadOnlyError)
    await expect(setWhatsappGroup(senior, C2, { groupId: '120363000000000009', groupName: 'G' })).rejects.toBeInstanceOf(ForbiddenError)
    expect(tables.settings).toEqual([])
    expect(tables.clients).toHaveLength(2)
  })
})

describe('getOpsLinkData', () => {
  it('returns clients with accountant, group, source and scores, and active accountants only', async () => {
    const d = await getOpsLinkData(admin)
    expect(d.clients.find((c) => c.id === C1)).toMatchObject({ name: 'Alpha Diner', vaName: 'Asha', hasGroup: true, fromHubspot: false, serviceScore: 82, moodScore: 70 })
    expect(d.clients.find((c) => c.id === C2)).toMatchObject({ hasGroup: false, fromHubspot: true, serviceScore: null })
    expect(d.vas).toEqual([{ id: 'va1', name: 'Asha' }, { id: 'va2', name: 'Ravi' }])
    expect(d.store).toEqual({ links: {}, notGtm: {} })
  })
})

describe('changeOpsLink', () => {
  it('links, then unlinks, saving the settings row', async () => {
    await changeOpsLink(admin, { kind: 'link', clientId: C1, lead: 'Alpha Diner', how: 'linked' }, NOW)
    expect(stored().links[C1]).toMatchObject({ lead: 'Alpha Diner', by: 'admin@example.com', loggedAt: null })
    await changeOpsLink(engineer, { kind: 'logged', clientId: C1, lead: 'Alpha Diner' }, NOW)
    expect(stored().links[C1].loggedAt).toBe(NOW.toISOString())
    await changeOpsLink(admin, { kind: 'unlink', clientId: C1 }, NOW)
    expect(stored().links).toEqual({})
    expect(tables.settings).toHaveLength(1)
  })

  it('refuses a client that is not in Ops', async () => {
    await expect(changeOpsLink(admin, { kind: 'link', clientId: 'nope', lead: 'X', how: 'linked' })).rejects.toThrow(/not in Shadow Ops/)
  })

  it('never overwrites a value it cannot read', async () => {
    tables.settings.push({ key: LINKS_SETTING_KEY, value: '{broken', note: null })
    await expect(changeOpsLink(admin, { kind: 'not_gtm', clientId: C1 })).rejects.toThrow(/could not be read/)
    expect(tables.settings[0].value).toBe('{broken')
  })

  it('a lost race is retried on the fresh value, keeping the other change', async () => {
    tables.settings.push({ key: LINKS_SETTING_KEY, value: JSON.stringify({ links: {}, notGtm: {} }), note: 'rev 1' })
    let raced = false
    state.fail = (c) => {
      if (!raced && c.table === 'settings' && c.op === 'update') {
        raced = true
        // Someone else saved first: their change lands and the note moves on.
        tables.settings[0].value = JSON.stringify({ links: {}, notGtm: { [C2]: { by: 'other', at: 'x' } } })
        tables.settings[0].note = 'rev 2'
      }
      return null
    }
    await changeOpsLink(admin, { kind: 'link', clientId: C1, lead: 'Alpha Diner', how: 'linked' }, NOW)
    expect(stored().links[C1]?.lead).toBe('Alpha Diner')
    expect(stored().notGtm[C2]).toBeDefined()
  })
})

describe('createOpsClient', () => {
  it('creates an Active Pilot client for an active accountant and links it', async () => {
    const r = await createOpsClient(admin, { name: '  Gamma   Grill ', vaId: 'va2', city: ' Pune ', lead: 'Gamma Grill' }, NOW)
    expect(r).toMatchObject({ clientName: 'Gamma Grill', vaName: 'Ravi', linked: true })
    const row = tables.clients.find((c) => c.client_id === r.clientId)
    expect(row).toMatchObject({ client_name: 'Gamma Grill', va_id: 'va2', city: 'Pune', status: 'Active', deal_stage: 'Pilot', onboarding_date: '2026-12-08' })
    expect(stored().links[r.clientId]).toMatchObject({ lead: 'Gamma Grill', how: 'created' })
  })

  it('refuses a name Ops already has, an inactive accountant and an empty name', async () => {
    await expect(createOpsClient(admin, { name: 'alpha diner', vaId: 'va1', city: null, lead: 'Alpha Diner' })).rejects.toThrow(/Ops already has Alpha Diner: link it instead/)
    await expect(createOpsClient(admin, { name: 'Gamma Grill', vaId: 'va3', city: null, lead: 'Gamma Grill' })).rejects.toThrow(/active accountant/)
    await expect(createOpsClient(admin, { name: ' ', vaId: 'va1', city: null, lead: 'Gamma Grill' })).rejects.toBeInstanceOf(LinkInputError)
    expect(tables.clients).toHaveLength(2)
  })

  it('keeps the client when the link cannot be saved', async () => {
    state.fail = (c) => (c.table === 'settings' && c.op === 'insert' ? { message: 'down' } : null)
    const r = await createOpsClient(admin, { name: 'Gamma Grill', vaId: 'va1', city: null, lead: 'Gamma Grill' }, NOW)
    expect(r.linked).toBe(false)
    expect(tables.clients).toHaveLength(3)
  })
})

describe('setWhatsappGroup', () => {
  it('normalises the Periskope id', () => {
    expect(normaliseGroupId(' 120363000000000009@g.us ')).toBe('120363000000000009')
    expect(normaliseGroupId('919800000000-1600000000')).toBe('919800000000-1600000000')
    expect(normaliseGroupId('hello')).toBeNull()
  })

  it('sets the group of a client with none', async () => {
    await setWhatsappGroup(admin, C2, { groupId: '120363000000000009@g.us', groupName: ' Beta  x AIA ' })
    expect(tables.clients[1]).toMatchObject({ whatsapp_group_id: '120363000000000009', whatsapp_group_name: 'Beta x AIA' })
  })

  it('refuses an id another client has, and a client that already has a group', async () => {
    await expect(setWhatsappGroup(admin, C2, { groupId: '120363000000000001', groupName: 'G' })).rejects.toThrow(/Alpha Diner already has this group/)
    await expect(setWhatsappGroup(admin, C1, { groupId: '120363000000000009', groupName: 'G' })).rejects.toThrow(/already has a WhatsApp group/)
    await expect(setWhatsappGroup(admin, 'nope', { groupId: '120363000000000009', groupName: 'G' })).rejects.toThrow(/not in Shadow Ops/)
    expect(tables.clients[1].whatsapp_group_id).toBeNull()
  })
})
