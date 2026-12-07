import { Suspense } from 'react'
import { redirect } from 'next/navigation'
import { AlertTriangle } from 'lucide-react'
import { Skeleton } from '@/components/ui/skeleton'
import { GtmOverlays, GtmStatusLine } from '@/components/gtm/panels'
import { GtmProvider } from '@/components/gtm/provider'
import { OpsLinkOverlays, OpsLinkProvider } from '@/components/gtm/ops-link'
import { requireUser } from '@/lib/auth/session'
import { GtmNotConnectedError, GtmSheetError, serviceAccountEmail } from '@/lib/gtm/google'
import { canUseGtm } from '@/lib/gtm/guard'
import { getGtmData } from '@/lib/gtm/source'
import type { CrmData } from '@/lib/gtm/types'

export const dynamic = 'force-dynamic'

// Shadow GTM: the sales CRM inside Shadow (replacing Raghav's separate CRM app), for Admins and Engineers (never while
// viewing as someone). The live Google Sheet is read once here; the pages share it through GtmProvider.
export default async function GtmLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser(['admin', 'engineer'])
  if (!canUseGtm(user)) redirect('/home')
  return (
    <Suspense fallback={<GtmSkeleton />}>
      <GtmData userName={user.name}>{children}</GtmData>
    </Suspense>
  )
}

async function GtmData({ userName, children }: { userName: string; children: React.ReactNode }) {
  let data: CrmData | null = null
  let problem = { title: 'Could not load Shadow GTM', detail: 'Please refresh the page in a minute. If it keeps failing, ask an engineer to check the server logs.' }
  try {
    data = await getGtmData()
  } catch (e) {
    if (e instanceof GtmNotConnectedError) {
      problem = {
        title: 'Shadow GTM is not connected to the Google Sheet yet',
        detail:
          'An engineer needs to set GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_SERVICE_ACCOUNT_KEY on the server and share the "Restaurant Neo CRM (master)" Sheet with that service account as Editor.',
      }
    } else if (e instanceof GtmSheetError) {
      const email = serviceAccountEmail()
      problem = { title: 'Could not read the Google Sheet', detail: e.status === 403 && email ? `Share the Sheet with ${email} as Editor, then reload.` : e.message }
    } else {
      console.error('[gtm] load failed', e)
    }
  }
  if (!data) {
    return (
      <div role="alert" className="anim-rise flex max-w-2xl items-start gap-3 rounded-2xl border border-destructive/30 bg-destructive-soft p-5">
        <AlertTriangle className="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden />
        <div>
          <h1 className="font-semibold">{problem.title}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{problem.detail}</p>
        </div>
      </div>
    )
  }
  return (
    <GtmProvider initial={data} userName={userName}>
      <OpsLinkProvider>
        <GtmStatusLine />
        {children}
        <GtmOverlays />
        <OpsLinkOverlays />
      </OpsLinkProvider>
    </GtmProvider>
  )
}

function GtmSkeleton() {
  return (
    <div aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading Shadow GTM...</span>
      <Skeleton className="mb-6 h-14 w-full rounded-2xl" />
      <Skeleton className="mb-2 h-8 w-48" />
      <Skeleton className="mb-5 h-4 w-96 max-w-full" />
      <div className="flex gap-3 overflow-hidden">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-96 w-[284px] shrink-0 rounded-2xl" />
        ))}
      </div>
    </div>
  )
}
