import { a1, appendRow, writeCells } from '@/lib/gtm/google'
import { gtmApiUser, gtmErrorResponse, readJson } from '@/lib/gtm/guard'
import { todayIst } from '@/lib/gtm/logic'
import { checkNoteDate, parseUpdateRequest } from '@/lib/gtm/requests'
import { TAB_NAMES } from '@/lib/gtm/sheet-read'
import { planLeadCreate, planLeadEdit, type CellWrite, type EditPlan } from '@/lib/gtm/sheet-write'
import { getLeadGrid } from '@/lib/gtm/source'
import type { LeadUpdates } from '@/lib/gtm/types'

export const dynamic = 'force-dynamic'

type Edit = { row: number; firm: string; updates: LeadUpdates; note: string; log: string; noteDate?: string }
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

    if (isCreate) {
      const c = req0 as Create
      const plan = planLeadCreate({ grid, firm: c.firm, updates: c.updates, note: c.note, log: c.log, owner: c.owner, leadSource: c.leadSource, todayIso })
      if (plan.mode === 'append') return Response.json({ ok: true, row: await appendRow(TAB_NAMES.leads, plan.values), created: true })
      const res = await apply(plan.plan)
      return res instanceof Response ? res : Response.json({ ok: true, row: res, created: false })
    }

    const e = req0 as Edit
    // The note may be dated to the day of the call or meeting it records; the whole entry takes that date.
    const day = checkNoteDate(e.noteDate, todayIso)
    if (!day.ok) return Response.json({ error: day.error }, { status: 400 })
    const res = await apply(planLeadEdit({ grid, row: e.row, firm: e.firm, updates: e.updates, note: e.note, log: e.log, todayIso: day.date }))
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
