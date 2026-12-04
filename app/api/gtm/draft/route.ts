import { gtmAiLater, gtmApiUser, readJson } from '@/lib/gtm/guard'
import { parseDraftRequest } from '@/lib/gtm/requests'

export const dynamic = 'force-dynamic'

// Shadow GTM: a WhatsApp and email follow-up draft for one lead. Drafts only, nothing is sent. Body: { row, situation }.
// Not switched on yet: needs an AI over the Sheet, with an eval set first (CLAUDE.md).
export async function POST(req: Request): Promise<Response> {
  const auth = await gtmApiUser()
  if (!auth.ok) return auth.res
  const parsed = parseDraftRequest(await readJson(req))
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 })
  return gtmAiLater()
}
