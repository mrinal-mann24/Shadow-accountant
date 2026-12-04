import { gtmAiLater, gtmApiUser, readJson } from '@/lib/gtm/guard'
import { parseChatRequest } from '@/lib/gtm/requests'

export const dynamic = 'force-dynamic'

// Shadow GTM: questions about the sales pipeline. Body: { messages: [{ role, content }] }. Answer: { text }.
// Not switched on yet: needs an AI over the Sheet, with an eval set first (CLAUDE.md).
export async function POST(req: Request): Promise<Response> {
  const auth = await gtmApiUser()
  if (!auth.ok) return auth.res
  const parsed = parseChatRequest(await readJson(req))
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 })
  return gtmAiLater()
}
