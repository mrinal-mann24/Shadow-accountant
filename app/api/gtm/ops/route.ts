import { z } from 'zod'
import type { AppUser } from '@/lib/auth/types'
import {
  changeOpsLink,
  createOpsClient,
  ForbiddenError,
  getOpsClientSummary,
  getOpsLinkData,
  getOpsLinks,
} from '@/lib/data'
import { a1, writeCells } from '@/lib/gtm/google'
import { gtmApiUser, gtmErrorResponse, readJson } from '@/lib/gtm/guard'
import { todayIst } from '@/lib/gtm/logic'
import { clientsOfLead, isPilot, LinkInputError, sheetLine } from '@/lib/gtm/ops-link'
import { crmFromSheet, TAB_NAMES } from '@/lib/gtm/sheet-read'
import { findLeadRow, headerIndex, planLeadEdit } from '@/lib/gtm/sheet-write'
import { getLeadGrid } from '@/lib/gtm/source'

export const dynamic = 'force-dynamic'

// Shadow GTM to Shadow Ops (spec: specs/gtm-ops-link.md). GET: Ops clients, accountants and the links.
// POST: link, unlink, not_gtm, create, retry_sheet. After a create or link, one line goes to the top of the lead's
// "Latest update" in the Sheet; if that fails the client and the link stay and the screen offers Retry.

const text = (max: number) => z.string().trim().min(1).max(max)
const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('link'), clientId: text(64), lead: text(200) }),
  z.object({ action: z.literal('unlink'), clientId: text(64) }),
  z.object({ action: z.literal('not_gtm'), clientId: text(64) }),
  z.object({ action: z.literal('retry_sheet'), clientId: text(64) }),
  z.object({
    action: z.literal('create'),
    lead: text(200),
    name: text(120),
    vaId: text(64),
    city: z.string().trim().max(60).nullable().optional(),
  }),
])

type SheetResult = { sheet: 'written' } | { sheet: 'failed'; sheetError: string } | { sheet: 'skipped' }

function errorResponse(e: unknown, what: string): Response {
  if (e instanceof LinkInputError) return Response.json({ error: e.message }, { status: 400 })
  if (e instanceof ForbiddenError) return Response.json({ error: e.message }, { status: 403 })
  return gtmErrorResponse(e, what)
}

/** The lead as it is in the Sheet now, or null when its Firm is not on exactly one row. */
function leadNow(grid: string[][], brand: string) {
  const row = findLeadRow(grid, 0, brand)
  if (row === null) return null
  return crmFromSheet({ leads: grid, partners: [], sentiment: [], nonRestaurant: [] }, new Date()).leads.find((l) => l.row === row) ?? null
}

/** True when the lead's Latest update already has this line (a Retry after a write whose "logged" mark was lost). */
function alreadyNoted(grid: string[][], brand: string, line: string): boolean {
  const row = findLeadRow(grid, 0, brand)
  const col = headerIndex(grid[0] ?? [], 'Latest update')
  return row !== null && col >= 0 && String(grid[row - 1]?.[col] ?? '').includes(line)
}

/**
 * Writes the "Set up in Shadow Ops" line once per link, then marks it written. Skips the write when the cell already
 * has the line, so a Retry or two Admins at once never add it twice. Never throws.
 */
async function noteInSheet(user: AppUser, clientId: string): Promise<SheetResult> {
  try {
    const link = (await getOpsLinks(user)).links[clientId]
    if (!link) return { sheet: 'skipped' }
    if (link.loggedAt) return { sheet: 'written' }
    const client = await getOpsClientSummary(user, clientId)
    if (!client) return { sheet: 'failed', sheetError: 'That client is not in Shadow Ops.' }
    const grid = await getLeadGrid()
    const line = sheetLine(client.name, client.vaName)
    if (!alreadyNoted(grid, link.lead, line)) {
      const plan = planLeadEdit({ grid, row: 0, firm: link.lead, updates: {}, note: '', log: line, todayIso: todayIst() })
      if (!plan.ok) return { sheet: 'failed', sheetError: plan.error }
      await writeCells(plan.cells.map((c) => ({ range: a1(TAB_NAMES.leads, c.col, c.row), value: c.value })))
    }
    await changeOpsLink(user, { kind: 'logged', clientId, lead: link.lead })
    return { sheet: 'written' }
  } catch (e) {
    console.error('[gtm-ops] Sheet line not written', clientId, e)
    return { sheet: 'failed', sheetError: e instanceof Error && e.message ? e.message : 'The Sheet could not be updated.' }
  }
}

export async function GET(): Promise<Response> {
  const auth = await gtmApiUser()
  if (!auth.ok) return auth.res
  try {
    return Response.json(await getOpsLinkData(auth.user))
  } catch (e) {
    return errorResponse(e, 'load Shadow Ops clients')
  }
}

export async function POST(req: Request): Promise<Response> {
  const auth = await gtmApiUser()
  if (!auth.ok) return auth.res
  const parsed = Body.safeParse(await readJson(req))
  if (!parsed.success) return Response.json({ error: 'Something in the request is missing or too long.' }, { status: 400 })
  const b = parsed.data
  const user = auth.user
  try {
    switch (b.action) {
      case 'link': {
        const lead = leadNow(await getLeadGrid(), b.lead)
        if (!lead) return Response.json({ error: 'That lead is not in the Sheet, or is on two rows. Refresh and try again.' }, { status: 409 })
        await changeOpsLink(user, { kind: 'link', clientId: b.clientId, lead: lead.brand, how: 'linked' })
        return Response.json({ ok: true, clientId: b.clientId, ...(await noteInSheet(user, b.clientId)) })
      }
      case 'create': {
        const lead = leadNow(await getLeadGrid(), b.lead)
        if (!lead) return Response.json({ error: 'That lead is not in the Sheet, or is on two rows. Refresh and try again.' }, { status: 409 })
        if (!isPilot(lead)) return Response.json({ error: `${lead.brand} is not at Pilot in the Sheet. Only Pilot leads are set up in Ops.` }, { status: 400 })
        // A stale page or a second Admin: the lead already has its Ops client.
        if (clientsOfLead(lead.brand, await getOpsLinks(user)).length) {
          return Response.json({ error: `${lead.brand} is already set up in Shadow Ops. Refresh the page.` }, { status: 409 })
        }
        const created = await createOpsClient(user, { name: b.name, vaId: b.vaId, city: b.city ?? null, lead: lead.brand })
        const sheet: SheetResult = created.linked ? await noteInSheet(user, created.clientId) : { sheet: 'skipped' }
        return Response.json({ ok: true, ...created, ...sheet })
      }
      case 'retry_sheet':
        return Response.json({ ok: true, clientId: b.clientId, ...(await noteInSheet(user, b.clientId)) })
      case 'unlink':
        await changeOpsLink(user, { kind: 'unlink', clientId: b.clientId })
        return Response.json({ ok: true })
      case 'not_gtm':
        await changeOpsLink(user, { kind: 'not_gtm', clientId: b.clientId })
        return Response.json({ ok: true })
    }
  } catch (e) {
    return errorResponse(e, 'save the Shadow Ops link')
  }
}
