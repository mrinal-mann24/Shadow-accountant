'use server'
// "Raise invoice" on the client page (interns, Senior Accountants, Admins; never while viewing as someone).
// The write goes through lib/data raiseInvoiceRequest, which checks the role, the client's scope, the values and
// repeats, and finds the HubSpot deal (a sub-group's parent's) that Payment Automation needs.
import { z } from 'zod'
import { ForbiddenError, requireUser, ViewAsReadOnlyError } from '@/lib/auth/session'
import { InvoiceRequestError, raiseInvoiceRequest } from '@/lib/data'
import type { InvoiceActionState, InvoiceFormValues } from '@/components/accountant/raise-invoice'

const Body = z.object({ clientId: z.uuid() })

function text(v: FormDataEntryValue | null): string {
  return typeof v === 'string' ? v.slice(0, 1000) : ''
}

const RUPEES = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 })
const DAY = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' })

export async function raiseInvoiceAction(_prev: InvoiceActionState, formData: FormData): Promise<InvoiceActionState> {
  const user = await requireUser()
  const values: InvoiceFormValues = {
    invoiceDate: text(formData.get('invoiceDate')),
    amount: text(formData.get('amount')),
    note: text(formData.get('note')),
  }
  const fail = (error: string): InvoiceActionState => ({ ok: false, error, summary: null, values })

  const parsed = Body.safeParse({ clientId: formData.get('clientId') })
  if (!parsed.success) return fail('That client is not valid. Reload the page and try again.')

  try {
    const saved = await raiseInvoiceRequest(user, parsed.data.clientId, values)
    const day = DAY.format(new Date(`${saved.invoiceDate}T00:00:00Z`))
    return { ok: true, error: null, summary: `${RUPEES.format(saved.amount)} dated ${day}`, values: null }
  } catch (e) {
    // ViewAsReadOnlyError extends ForbiddenError, so it is checked first.
    if (e instanceof ViewAsReadOnlyError) return fail('Read only while viewing as another accountant.')
    if (e instanceof ForbiddenError) return fail('You cannot raise an invoice for this client.')
    if (e instanceof InvoiceRequestError) return fail(e.message)
    console.error('raise invoice action failed', e)
    return fail('Could not send the invoice request. Please try again.')
  }
}
