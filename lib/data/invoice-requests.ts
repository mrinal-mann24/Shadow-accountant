import 'server-only'
// Raise invoice (specs/invoice-requests-v1.md): an intern, Senior Accountant or Admin asks for an invoice for one
// client (date + amount). The row lands in public.invoice_requests, which the Payment Automation admin page lists in
// its "Invoice requests" tab. Shadow only writes the request; it never creates the Zoho quote itself.
import { z } from 'zod'
import { ForbiddenError } from '@/lib/auth/roles'
import type { AppUser, Role } from '@/lib/auth/types'
import { todayIst } from '@/lib/gtm/logic'
import { createAdminSupabase } from '@/lib/supabase/admin'
import { assertCanMutate, inScope, isInvalidInput, scopeOf } from './scope'

const TABLE = 'invoice_requests'

/** Engineers do not raise invoices; view as is read only (checked by assertCanMutate). */
export const INVOICE_REQUEST_ROLES: Role[] = ['senior_accountant', 'intern', 'admin']

export const MAX_INVOICE_AMOUNT = 10_000_000 // ₹1 crore, same as the table check
const MAX_DAYS_AWAY = 366
const PLAIN = /^\d+(\.\d{1,2})?$/
const INDIAN_GROUPED = /^\d{1,2}(,\d{2})*,\d{3}(\.\d{1,2})?$/
const WESTERN_GROUPED = /^\d{1,3}(,\d{3})+(\.\d{1,2})?$/

/** A reason the request cannot be raised. Its message is safe to show as it is. */
export class InvoiceRequestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvoiceRequestError'
  }
}

export type InvoiceRequestInput = { invoiceDate: string; amount: number; note: string | null }

export type InvoiceRequest = {
  id: string
  clientId: string
  hubspotDealId: string
  invoiceDate: string
  amount: number
  note: string | null
  requestedByName: string
  status: string
  createdAt: string
}

const Raw = z.object({
  invoiceDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount: z.string().trim().min(1).max(20),
  note: z.string().trim().max(500).optional().nullable(),
})

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000)
}

/** True for a real calendar date in YYYY-MM-DD (rejects 2026-02-30). */
function isRealDate(ymd: string): boolean {
  const t = Date.parse(`${ymd}T00:00:00Z`)
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === ymd
}

/**
 * Checks the form values. The amount may be typed with Indian grouping ("1,25,000") and up to 2 decimals.
 * The date must be within a year of today (IST) either way. Throws InvoiceRequestError with a message for the form.
 */
export function parseInvoiceRequestInput(
  raw: { invoiceDate: unknown; amount: unknown; note?: unknown },
  now: Date = new Date(),
): InvoiceRequestInput {
  const parsed = Raw.safeParse({
    invoiceDate: raw.invoiceDate,
    amount: raw.amount,
    note: raw.note === '' ? null : raw.note,
  })
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0]
    if (field === 'note') throw new InvoiceRequestError('Keep the note under 500 characters.')
    if (field === 'amount') throw new InvoiceRequestError('Enter the amount in rupees.')
    throw new InvoiceRequestError('Pick the invoice date.')
  }
  const { invoiceDate, note } = parsed.data
  if (!isRealDate(invoiceDate)) throw new InvoiceRequestError('Pick the invoice date.')
  if (Math.abs(daysBetween(invoiceDate, todayIst(now.getTime()))) > MAX_DAYS_AWAY) {
    throw new InvoiceRequestError('The invoice date must be within a year of today.')
  }

  // Commas only where a grouping puts them (1,25,000 or 125,000), so a typo like 1,25,00 is refused, not misread.
  const typed = parsed.data.amount.replace(/^₹\s*/, '')
  if (![PLAIN, INDIAN_GROUPED, WESTERN_GROUPED].some((re) => re.test(typed))) {
    throw new InvoiceRequestError('Enter the amount in rupees, up to 2 decimals.')
  }
  const amount = Number(typed.replace(/,/g, ''))
  if (!(amount > 0)) throw new InvoiceRequestError('The amount must be more than zero.')
  if (amount > MAX_INVOICE_AMOUNT) throw new InvoiceRequestError('The amount must be ₹1 crore or less.')

  return { invoiceDate, amount, note: note ? note : null }
}

type ClientRow = { client_id: string; va_id: string | null; hubspot_deal_id: string | null; parent_client_id: string | null }
type AdminDb = ReturnType<typeof createAdminSupabase>

/**
 * Raises an invoice request for one client the user can see. A sub-group is billed on its parent's HubSpot deal,
 * because Payment Automation keys every client by deal id. Rejects a second pending request with the same client,
 * date and amount (a double click or a repeat). Throws ForbiddenError (ViewAsReadOnlyError while viewing as),
 * InvoiceRequestError, or Error for database failures.
 */
export async function raiseInvoiceRequest(
  user: AppUser,
  clientId: string,
  raw: { invoiceDate: unknown; amount: unknown; note?: unknown },
  now: Date = new Date(),
): Promise<InvoiceRequest> {
  assertCanMutate(user, INVOICE_REQUEST_ROLES)
  const input = parseInvoiceRequestInput(raw, now)
  const db = createAdminSupabase()

  const { data, error } = await db
    .from('clients')
    .select('client_id, va_id, hubspot_deal_id, parent_client_id')
    .eq('client_id', clientId)
    .maybeSingle()
  if (error && !isInvalidInput(error)) throw new Error(`invoice request client: ${error.message}`)
  const client = (data ?? null) as ClientRow | null
  // Missing and out of scope look the same, so the client's existence is not leaked.
  if (!client || !inScope(scopeOf(user), client)) throw new ForbiddenError()

  const dealId = await dealIdFor(db, client)
  if (!dealId) {
    throw new InvoiceRequestError(
      'This client has no HubSpot deal linked, so an invoice cannot be raised. Ask an admin to link it.',
    )
  }

  const { count, error: dupError } = await db
    .from(TABLE)
    .select('id', { count: 'exact', head: true })
    .eq('client_id', clientId)
    .eq('invoice_date', input.invoiceDate)
    .eq('amount', input.amount)
    .eq('status', 'pending')
  if (dupError) throw new Error(`invoice request duplicates: ${dupError.message}`)
  if (count === null) throw new Error('invoice request duplicates: no count returned')
  // Count then insert is not atomic; two clicks in the same instant could both pass. Fine for a list a person reviews
  // before anything is billed.
  if (count > 0) throw new InvoiceRequestError('An invoice for this date and amount is already pending for this client.')

  const { data: inserted, error: insertError } = await db
    .from(TABLE)
    .insert({
      client_id: clientId,
      hubspot_deal_id: dealId,
      invoice_date: input.invoiceDate,
      amount: input.amount,
      note: input.note,
      requested_by_email: user.email.trim().toLowerCase(),
      requested_by_name: user.name,
    })
    .select('id, client_id, hubspot_deal_id, invoice_date, amount, note, requested_by_name, status, created_at')
  if (insertError) throw new Error(`invoice request insert: ${insertError.message}`)
  const row = (inserted ?? [])[0]
  if (!row) throw new Error('invoice request insert: no row returned')
  return {
    id: row.id,
    clientId: row.client_id,
    hubspotDealId: row.hubspot_deal_id,
    invoiceDate: row.invoice_date,
    amount: Number(row.amount),
    note: row.note,
    requestedByName: row.requested_by_name,
    status: row.status,
    createdAt: row.created_at,
  }
}

async function dealIdFor(db: AdminDb, client: ClientRow): Promise<string | null> {
  const own = (client.hubspot_deal_id ?? '').trim()
  if (own) return own
  if (!client.parent_client_id) return null
  const { data, error } = await db
    .from('clients')
    .select('hubspot_deal_id')
    .eq('client_id', client.parent_client_id)
    .maybeSingle()
  if (error) throw new Error(`invoice request parent deal: ${error.message}`)
  const parent = (data?.hubspot_deal_id ?? '').trim()
  return parent || null
}
