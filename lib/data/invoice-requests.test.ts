// Fixtures are made up (no real people or deals). The fake database stands in for public.clients and
// public.invoice_requests.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppUser } from '@/lib/auth/types'
import { ForbiddenError, ViewAsReadOnlyError } from '@/lib/auth/roles'
import { createFakeSupabase, type FakeCall, type FakeTables } from './testing/fake-supabase'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/supabase/admin', () => ({ createAdminSupabase: () => state.db }))

import { InvoiceRequestError, parseInvoiceRequestInput, raiseInvoiceRequest } from './invoice-requests'

const NOW = new Date('2026-12-09T06:00:00.000Z') // 11:30 IST, 9 Dec

const senior: AppUser = { id: 'u1', email: 'Senior@Example.com', name: 'Sam', role: 'senior_accountant', vaId: 'va1' }
const otherSenior: AppUser = { id: 'u2', email: 'other@example.com', name: 'Oli', role: 'senior_accountant', vaId: 'va2' }
const intern: AppUser = { id: 'u3', email: 'intern@example.com', name: 'Ira', role: 'intern', vaId: null, clientIds: ['c-sub'] }
const admin: AppUser = { id: 'u4', email: 'admin@example.com', name: 'Ada', role: 'admin', vaId: null }
const engineer: AppUser = { id: 'u5', email: 'eng@example.com', name: 'Eng', role: 'engineer', vaId: null }
const viewing: AppUser = { ...engineer, role: 'senior_accountant', vaId: 'va1', viewingAs: { vaId: 'va1', name: 'Sam' } }

let tables: FakeTables
let calls: FakeCall[]

function setup(extra: Partial<FakeTables> = {}) {
  tables = {
    clients: [
      { client_id: 'c-main', va_id: 'va1', hubspot_deal_id: ' 111 ', parent_client_id: null },
      { client_id: 'c-sub', va_id: 'va1', hubspot_deal_id: null, parent_client_id: 'c-main' },
      { client_id: 'c-nodeal', va_id: 'va1', hubspot_deal_id: null, parent_client_id: null },
    ],
    invoice_requests: [],
    ...extra,
  }
  const fake = createFakeSupabase(tables, {
    defaults: {
      invoice_requests: (_row, existing) => ({
        id: `ir-${existing.length + 1}`,
        status: 'pending',
        created_at: NOW.toISOString(),
      }),
    },
  })
  calls = fake.calls
  state.db = fake.client
}

const good = { invoiceDate: '2026-12-15', amount: '12,500.50', note: '  GST filing support  ' }

beforeEach(() => setup())

describe('parseInvoiceRequestInput', () => {
  it('accepts Indian grouping, rupee sign and a trimmed note', () => {
    expect(parseInvoiceRequestInput({ invoiceDate: '2026-12-15', amount: '₹ 1,25,000', note: ' x ' }, NOW)).toEqual({
      invoiceDate: '2026-12-15',
      amount: 125000,
      note: 'x',
    })
  })

  it.each([
    ['12,500', 12500],
    ['125,000', 125000],
    ['1,25,000.75', 125000.75],
    ['₹12500', 12500],
  ])('reads %s as %d', (amount, expected) => {
    expect(parseInvoiceRequestInput({ invoiceDate: '2026-12-15', amount }, NOW).amount).toBe(expected)
  })

  it('treats an empty note as none', () => {
    expect(parseInvoiceRequestInput({ invoiceDate: '2026-12-15', amount: '500', note: '' }, NOW).note).toBeNull()
  })

  it.each([
    [{ invoiceDate: '', amount: '500' }, 'Pick the invoice date.'],
    [{ invoiceDate: '15-12-2026', amount: '500' }, 'Pick the invoice date.'],
    [{ invoiceDate: '2026-02-30', amount: '500' }, 'Pick the invoice date.'],
    [{ invoiceDate: '2028-01-10', amount: '500' }, 'The invoice date must be within a year of today.'],
    [{ invoiceDate: '2025-11-01', amount: '500' }, 'The invoice date must be within a year of today.'],
    [{ invoiceDate: '2026-12-15', amount: '' }, 'Enter the amount in rupees.'],
    [{ invoiceDate: '2026-12-15', amount: 'abc' }, 'Enter the amount in rupees, up to 2 decimals.'],
    [{ invoiceDate: '2026-12-15', amount: '-500' }, 'Enter the amount in rupees, up to 2 decimals.'],
    [{ invoiceDate: '2026-12-15', amount: '10.555' }, 'Enter the amount in rupees, up to 2 decimals.'],
    [{ invoiceDate: '2026-12-15', amount: '1,25,00' }, 'Enter the amount in rupees, up to 2 decimals.'],
    [{ invoiceDate: '2026-12-15', amount: '1,,000' }, 'Enter the amount in rupees, up to 2 decimals.'],
    [{ invoiceDate: '2026-12-15', amount: '1 2 5 0 0' }, 'Enter the amount in rupees, up to 2 decimals.'],
    [{ invoiceDate: '2026-12-15', amount: '0' }, 'The amount must be more than zero.'],
    [{ invoiceDate: '2026-12-15', amount: '10000000.01' }, 'The amount must be ₹1 crore or less.'],
    [{ invoiceDate: '2026-12-15', amount: '500', note: 'x'.repeat(501) }, 'Keep the note under 500 characters.'],
  ])('rejects %j', (raw, message) => {
    expect(() => parseInvoiceRequestInput(raw, NOW)).toThrow(new InvoiceRequestError(message))
  })
})

describe('raiseInvoiceRequest', () => {
  it('saves a pending request for the accountant’s own client with its deal id', async () => {
    const saved = await raiseInvoiceRequest(senior, 'c-main', good, NOW)
    expect(saved).toMatchObject({ clientId: 'c-main', hubspotDealId: '111', invoiceDate: '2026-12-15', amount: 12500.5 })
    expect(tables.invoice_requests).toEqual([
      expect.objectContaining({
        client_id: 'c-main',
        hubspot_deal_id: '111',
        invoice_date: '2026-12-15',
        amount: 12500.5,
        note: 'GST filing support',
        requested_by_email: 'senior@example.com',
        requested_by_name: 'Sam',
        status: 'pending',
      }),
    ])
  })

  it('bills a sub-group on its parent’s deal (intern scoped to the sub-group)', async () => {
    const saved = await raiseInvoiceRequest(intern, 'c-sub', good, NOW)
    expect(saved.hubspotDealId).toBe('111')
    expect(tables.invoice_requests[0]).toMatchObject({ client_id: 'c-sub', requested_by_name: 'Ira' })
  })

  it('lets an admin raise for any client', async () => {
    await raiseInvoiceRequest(admin, 'c-main', good, NOW)
    expect(tables.invoice_requests).toHaveLength(1)
  })

  it('refuses a client outside the accountant’s book, and an unknown client, the same way', async () => {
    await expect(raiseInvoiceRequest(otherSenior, 'c-main', good, NOW)).rejects.toBeInstanceOf(ForbiddenError)
    await expect(raiseInvoiceRequest(senior, 'c-missing', good, NOW)).rejects.toBeInstanceOf(ForbiddenError)
    expect(tables.invoice_requests).toHaveLength(0)
  })

  it('refuses an intern for a client not in their list', async () => {
    await expect(raiseInvoiceRequest(intern, 'c-main', good, NOW)).rejects.toBeInstanceOf(ForbiddenError)
  })

  it('refuses engineers and view as before reading anything', async () => {
    await expect(raiseInvoiceRequest(engineer, 'c-main', good, NOW)).rejects.toBeInstanceOf(ForbiddenError)
    await expect(raiseInvoiceRequest(viewing, 'c-main', good, NOW)).rejects.toBeInstanceOf(ViewAsReadOnlyError)
    expect(calls).toHaveLength(0)
  })

  it('checks the form before reading the database', async () => {
    await expect(raiseInvoiceRequest(senior, 'c-main', { invoiceDate: '2026-12-15', amount: '0' }, NOW)).rejects.toThrow(
      'The amount must be more than zero.',
    )
    expect(calls).toHaveLength(0)
  })

  it('explains when the client has no HubSpot deal', async () => {
    await expect(raiseInvoiceRequest(senior, 'c-nodeal', good, NOW)).rejects.toThrow(/no HubSpot deal linked/)
    expect(tables.invoice_requests).toHaveLength(0)
  })

  it('rejects a second pending request with the same date and amount', async () => {
    await raiseInvoiceRequest(senior, 'c-main', good, NOW)
    await expect(raiseInvoiceRequest(senior, 'c-main', { ...good, amount: '12500.50' }, NOW)).rejects.toThrow(
      'An invoice for this date and amount is already pending for this client.',
    )
    expect(tables.invoice_requests).toHaveLength(1)
  })

  it('allows the same date and amount again once the earlier one is no longer pending', async () => {
    setup({
      invoice_requests: [{ id: 'old', client_id: 'c-main', invoice_date: '2026-12-15', amount: 12500.5, status: 'done' }],
    })
    await raiseInvoiceRequest(senior, 'c-main', good, NOW)
    expect(tables.invoice_requests).toHaveLength(2)
  })

  it('throws a plain error when the database fails', async () => {
    const fake = createFakeSupabase(tables, {
      fail: ({ table, op }) => (table === 'invoice_requests' && op === 'insert' ? { message: 'boom' } : null),
    })
    state.db = fake.client
    await expect(raiseInvoiceRequest(senior, 'c-main', good, NOW)).rejects.toThrow('invoice request insert: boom')
  })
})
