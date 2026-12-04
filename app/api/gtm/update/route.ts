import { a1, appendRow, writeCells } from '@/lib/gtm/google'
import { gtmApiUser, gtmErrorResponse, readJson } from '@/lib/gtm/guard'
import { statusChangeError, todayIst } from '@/lib/gtm/logic'
import { parseUpdateRequest } from '@/lib/gtm/requests'
import { crmFromSheet, TAB_NAMES } from '@/lib/gtm/sheet-read'
import { findLeadRow, planLeadCreate, planLeadEdit, type CellWrite, type EditPlan } from '@/lib/gtm/sheet-write'
import { getLeadGrid } from '@/lib/gtm/source'
import type { LeadUpdates } from '@/lib/gtm/types'

export const dynamic = 'force-dynamic'

type Edit = { row: number; firm: string; updates: LeadUpdates; note: string; log: string }
type Create = { create: true; firm: string; updates: LeadUpdates; note: string; log: string; owner: string; leadSource?: string }

// Shadow GTM: edit a lead (or add one) in the CRM Google Sheet. Only the six columns Raghav's CRM edits are allowed,
// values are written as plain text (never formulas), and the change is logged at the top of "Latest update" with the
// user's name. Sheet1 is read fresh first, so a sorted or edited Sheet never gets the change on the wrong row.
export async function POST(req: Request): Promise<Response> {
  const auth = await gtmApiUser()
  if (!auth.ok) return auth.res
  const parsed = parseUpdateRequest(await readJson(req), { name: auth.user.name })
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 })
  const todayIso = todayIst()
  try {
    const grid = await getLeadGrid()
    const isCreate = Boolean((parsed.upstream as { create?: boolean }).create)
    const req0 = parsed.upstream as Edit | Create

    // Moving to Pilot needs ONBOARDED logged on the lead, checked against the Sheet as it is now. This covers edits
    // and creates (a create for a firm already in the Sheet edits that row; a brand-new lead cannot start at Pilot).
    if (req0.updates.Status === 'Pilot') {
      const row = findLeadRow(grid, isCreate ? 0 : (req0 as Edit).row, req0.firm)
      const current = row == null ? undefined : crmFromSheet({ leads: grid, partners: [], sentiment: [], nonRestaurant: [] }, new Date()).leads.find((l) => l.row === row)
      if (!current) {
        return isCreate
          ? Response.json({ error: 'A new lead cannot start at Pilot. Add it first, log ONBOARDED, then move it to Pilot.' }, { status: 400 })
          : Response.json({ error: 'This lead has moved or was deleted in the Sheet. Refresh and try again.' }, { status: 409 })
      }
      const refused = statusChangeError(current, 'Pilot')
      if (refused) return Response.json({ error: refused }, { status: 400 })
    }

    if (isCreate) {
      const c = req0 as Create
      const plan = planLeadCreate({ grid, firm: c.firm, updates: c.updates, note: c.note, log: c.log, owner: c.owner, leadSource: c.leadSource, todayIso })
      if (plan.mode === 'append') return Response.json({ ok: true, row: await appendRow(TAB_NAMES.leads, plan.values), created: true })
      const res = await apply(plan.plan)
      return res instanceof Response ? res : Response.json({ ok: true, row: res, created: false })
    }

    const e = req0 as Edit
    const res = await apply(planLeadEdit({ grid, row: e.row, firm: e.firm, updates: e.updates, note: e.note, log: e.log, todayIso }))
    return res instanceof Response ? res : Response.json({ ok: true, row: res })
  } catch (err) {
    return gtmErrorResponse(err, 'save to the Sheet')
  }
}

async function apply(plan: EditPlan): Promise<number | Response> {
  if (!plan.ok) return Response.json({ error: plan.error }, { status: plan.status })
  await writeCells(plan.cells.map((c: CellWrite) => ({ range: a1(TAB_NAMES.leads, c.col, c.row), value: c.value })))
  return plan.row
}
