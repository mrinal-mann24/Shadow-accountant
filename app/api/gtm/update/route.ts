import { gtmApiUser, gtmNotConnected, readJson } from '@/lib/gtm/guard'
import { parseUpdateRequest } from '@/lib/gtm/requests'

export const dynamic = 'force-dynamic'

// Shadow GTM: edit or add a lead. The body is checked now (allowed fields, sizes, signed log) so the contract is
// ready, but nothing is saved until the real data source is chosen. Sample-data edits stay in the browser.
export async function POST(req: Request): Promise<Response> {
  const auth = await gtmApiUser()
  if (!auth.ok) return auth.res
  const parsed = parseUpdateRequest(await readJson(req), { name: auth.user.name })
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 })
  return gtmNotConnected()
}
