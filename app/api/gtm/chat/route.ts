import { gtmApiUser, gtmNotConnected, readJson } from '@/lib/gtm/guard'
import { parseChatRequest } from '@/lib/gtm/requests'

export const dynamic = 'force-dynamic'

// Shadow GTM: questions about the sales pipeline. Body: { messages: [{ role, content }] }. Answer: { text }.
// Answers come once the real data source (and its AI) is set up.
export async function POST(req: Request): Promise<Response> {
  const auth = await gtmApiUser()
  if (!auth.ok) return auth.res
  const parsed = parseChatRequest(await readJson(req))
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 })
  return gtmNotConnected()
}
