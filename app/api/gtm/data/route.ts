import { gtmApiUser, gtmErrorResponse } from '@/lib/gtm/guard'
import { getGtmData } from '@/lib/gtm/source'

export const dynamic = 'force-dynamic'

// Shadow GTM data (leads, partners, non-restaurant, WhatsApp sentiment). Admins and Engineers only.
// Sample data until the real source is chosen (lib/gtm/source.ts).
export async function GET(): Promise<Response> {
  const auth = await gtmApiUser()
  if (!auth.ok) return auth.res
  try {
    return Response.json(await getGtmData())
  } catch (e) {
    return gtmErrorResponse(e, 'load Shadow GTM')
  }
}
