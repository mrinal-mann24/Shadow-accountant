// Fixtures are made up (no real clients or people).
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { AppUser } from '@/lib/auth/types'
import { LINKS_SETTING_KEY, parseLinkStore } from '@/lib/gtm/ops-link'
import { createFakeSupabase, type FakeTables } from '@/lib/data/testing/fake-supabase'

const state = vi.hoisted(() => ({
  db: null as unknown,
  user: null as unknown,
  grid: [] as string[][],
  writeCells: null as unknown as (...a: unknown[]) => Promise<unknown>,
}))

vi.mock('@/lib/supabase/admin', () => ({ createAdminSupabase: () => state.db }))
vi.mock('@/lib/gtm/source', () => ({ getLeadGrid: async () => state.grid.map((r) => [...r]) }))
vi.mock('@/lib/gtm/google', () => ({
  a1: (tab: string, col: number, row: number) => `${tab}!${String.fromCharCode(65 + col)}${row}`,
  writeCells: (...a: unknown[]) => state.writeCells(...a),
}))
vi.mock('@/lib/gtm/guard', () => ({
  gtmApiUser: async () => ({ ok: true, user: state.user }),
  gtmErrorResponse: (_e: unknown, what: string) => Response.json({ error: `Could not ${what}.` }, { status: 500 }),
  readJson: async (req: Request) => req.json().catch(() => null),
}))

import { GET, POST } from './route'

const C1 = '11111111-1111-4111-8111-111111111111'
const admin: AppUser = { id: 'u2', email: 'admin@example.com', name: 'Admin', role: 'admin', vaId: null }
const viewing: AppUser = { id: 'u4', email: 'eng@example.com', name: 'Eng', role: 'engineer', vaId: null, viewingAs: { vaId: 'va1', name: 'Asha' } }

let tables: FakeTables
let writes: Mock

beforeEach(() => {
  tables = {
    clients: [{ client_id: C1, client_name: 'Alpha Diner', va_id: 'va1', status: 'Active', created_at: '2026-11-20T08:00:00Z', whatsapp_group_id: '120363000000000001', hubspot_deal_id: null }],
    vas: [{ va_id: 'va1', va_name: 'Asha', status: 'active' }],
    client_scores: [],
    settings: [],
  }
  state.db = createFakeSupabase(tables, { unique: { settings: [['key']] } }).client
  state.user = admin
  state.grid = [
    ['Firm', 'Status', 'Latest update'],
    ['Alpha Diner', 'Pilot', '1-Dec-26: Onboarded'],
    ['Gamma Grill', 'Pilot', ''],
    ['Beta Bakes', 'Demo conducted', ''],
  ]
  writes = vi.fn(async () => undefined)
  state.writeCells = writes
})

const post = (body: unknown) => POST(new Request('http://localhost/api/gtm/ops', { method: 'POST', body: JSON.stringify(body) }))
const stored = () => parseLinkStore(String(tables.settings.find((s) => s.key === LINKS_SETTING_KEY)?.value ?? ''))

describe('/api/gtm/ops', () => {
  it('GET returns clients, accountants and links', async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.clients[0]).toMatchObject({ id: C1, name: 'Alpha Diner', vaName: 'Asha' })
    expect(body.vas).toEqual([{ id: 'va1', name: 'Asha' }])
  })

  it('link saves the link and adds one line to the top of Latest update', async () => {
    const res = await post({ action: 'link', clientId: C1, lead: 'alpha diner' })
    expect(await res.json()).toMatchObject({ ok: true, sheet: 'written' })
    expect(stored().links[C1]).toMatchObject({ lead: 'Alpha Diner', how: 'linked' })
    expect(stored().links[C1].loggedAt).not.toBeNull()
    const cells = writes.mock.calls[0][0] as { range: string; value: string }[]
    expect(cells).toHaveLength(1)
    expect(cells[0].range).toBe('Sheet1!C2')
    expect(cells[0].value).toMatch(/^\d+-\w{3}-\d{2}: Set up in Shadow Ops as Alpha Diner \(accountant Asha\)\. \| Earlier: 1-Dec-26: Onboarded$/)

    // The same link again writes nothing more.
    await post({ action: 'link', clientId: C1, lead: 'Alpha Diner' })
    expect(writes.mock.calls).toHaveLength(1)
  })

  it('create makes the client and links it; a Sheet failure keeps both and offers Retry', async () => {
    state.writeCells = async () => {
      throw new Error('The Sheet is not shared with Shadow.')
    }
    const res = await post({ action: 'create', lead: 'Gamma Grill', name: 'Gamma Grill', vaId: 'va1', city: 'Pune' })
    const body = await res.json()
    expect(body).toMatchObject({ ok: true, clientName: 'Gamma Grill', linked: true, sheet: 'failed', sheetError: 'The Sheet is not shared with Shadow.' })
    expect(tables.clients).toHaveLength(2)
    expect(stored().links[body.clientId]).toMatchObject({ lead: 'Gamma Grill', how: 'created', loggedAt: null })

    state.writeCells = writes
    const retry = await (await post({ action: 'retry_sheet', clientId: body.clientId })).json()
    expect(retry).toMatchObject({ ok: true, sheet: 'written' })
    expect(stored().links[body.clientId].loggedAt).not.toBeNull()
  })

  it('create works for a lead at any stage, with that stage; refuses a lead not in the Sheet and a name Ops has', async () => {
    const any = await (await post({ action: 'create', lead: 'Beta Bakes', name: 'Beta Bakes', vaId: 'va1' })).json()
    expect(any).toMatchObject({ ok: true, clientName: 'Beta Bakes' })
    expect(tables.clients.find((c) => c.client_id === any.clientId)?.deal_stage).toBe('Demo conducted')
    expect((await post({ action: 'create', lead: 'Nobody', name: 'Nobody', vaId: 'va1' })).status).toBe(409)
    const dup = await post({ action: 'create', lead: 'Alpha Diner', name: 'Alpha Diner', vaId: 'va1' })
    expect(dup.status).toBe(400)
    expect((await dup.json()).error).toMatch(/link it instead/)
    expect(tables.clients).toHaveLength(2)
  })

  it('an Engineer viewing as someone cannot change anything', async () => {
    state.user = viewing
    expect((await post({ action: 'create', lead: 'Gamma Grill', name: 'Gamma Grill', vaId: 'va1' })).status).toBe(403)
    expect((await post({ action: 'not_gtm', clientId: C1 })).status).toBe(403)
    expect(tables.clients).toHaveLength(1)
    expect(tables.settings).toEqual([])
  })

  it('a Retry after a write whose mark was lost does not add the line twice', async () => {
    // The line is already in the cell, but the link still says "not noted" (the logged save failed last time).
    state.grid[1][2] = '7-Dec-26: Set up in Shadow Ops as Alpha Diner (accountant Asha). | Earlier: 1-Dec-26: Onboarded'
    tables.settings.push({
      key: LINKS_SETTING_KEY,
      value: JSON.stringify({ links: { [C1]: { lead: 'Alpha Diner', how: 'linked', by: 'a', at: 'x', loggedAt: null } }, notGtm: {} }),
      note: 'rev 1',
    })
    expect(await (await post({ action: 'retry_sheet', clientId: C1 })).json()).toMatchObject({ sheet: 'written' })
    expect(writes).not.toHaveBeenCalled()
    expect(stored().links[C1].loggedAt).not.toBeNull()
  })

  it('create refuses a lead that already has its Ops client (stale page or a second Admin)', async () => {
    await post({ action: 'link', clientId: C1, lead: 'Gamma Grill' })
    const res = await post({ action: 'create', lead: 'Gamma Grill', name: 'Gamma Grill', vaId: 'va1' })
    expect(res.status).toBe(409)
    expect((await res.json()).error).toMatch(/already set up/)
    expect(tables.clients).toHaveLength(1)
  })

  it('rejects a bad body', async () => {
    expect((await post({ action: 'delete', clientId: C1 })).status).toBe(400)
    expect((await post({ action: 'create', lead: 'Gamma Grill', name: '', vaId: 'va1' })).status).toBe(400)
  })
})
