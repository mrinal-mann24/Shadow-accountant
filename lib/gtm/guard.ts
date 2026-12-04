// Server only. Who may use Shadow GTM: Admins and Engineers, never while an engineer is viewing as an accountant
// (that view has role senior_accountant, so it is refused too). API routes answer JSON instead of redirecting.
import 'server-only'
import { getCurrentUser } from '@/lib/auth/session'
import type { AppUser } from '@/lib/auth/types'
import { GTM_NOT_CONNECTED } from './source'

export function canUseGtm(user: Pick<AppUser, 'role' | 'viewingAs'> | null): boolean {
  return !!user && !user.viewingAs && (user.role === 'admin' || user.role === 'engineer')
}

export async function gtmApiUser(): Promise<{ ok: true; user: AppUser } | { ok: false; res: Response }> {
  const user = await getCurrentUser()
  if (!user) return { ok: false, res: Response.json({ error: 'Please sign in again.' }, { status: 401 }) }
  if (!canUseGtm(user)) return { ok: false, res: Response.json({ error: 'Shadow GTM is for Admins and Engineers.' }, { status: 403 }) }
  return { ok: true, user }
}

/** Saving, Chat and Draft until Shadow GTM has a real data source. */
export function gtmNotConnected(): Response {
  return Response.json({ error: GTM_NOT_CONNECTED }, { status: 503 })
}

/** Maps an unexpected failure to a JSON answer the screen can show. */
export function gtmErrorResponse(e: unknown, what: string): Response {
  console.error(`[gtm] ${what} failed`, e)
  return Response.json({ error: `Could not ${what}. Please try again.` }, { status: 500 })
}

export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json()
  } catch {
    return null
  }
}
