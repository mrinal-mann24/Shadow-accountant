import { Suspense } from 'react'
import { redirect } from 'next/navigation'
import { AlertTriangle } from 'lucide-react'
import { Skeleton } from '@/components/ui/skeleton'
import { GtmOverlays, GtmStatusLine } from '@/components/gtm/panels'
import { GtmProvider } from '@/components/gtm/provider'
import { requireUser } from '@/lib/auth/session'
import { canUseGtm } from '@/lib/gtm/guard'
import { getGtmData } from '@/lib/gtm/source'
import type { CrmData } from '@/lib/gtm/types'

export const dynamic = 'force-dynamic'

// Shadow GTM: the sales CRM inside Shadow (replacing Raghav's separate CRM app), for Admins and Engineers (never while
// viewing as someone). Data is read once here (sample data until the real source is chosen); the pages share it
// through GtmProvider.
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
  try {
    data = await getGtmData()
  } catch (e) {
    console.error('[gtm] load failed', e)
  }
  if (!data) {
    return (
      <div role="alert" className="anim-rise flex max-w-2xl items-start gap-3 rounded-2xl border border-destructive/30 bg-destructive-soft p-5">
        <AlertTriangle className="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden />
        <div>
          <h1 className="font-semibold">Could not load Shadow GTM</h1>
          <p className="mt-1 text-sm text-muted-foreground">Please refresh the page in a minute. If it keeps failing, ask an engineer to check the server logs.</p>
        </div>
      </div>
    )
  }
  return (
    <GtmProvider initial={data} userName={userName}>
      <GtmStatusLine />
      {children}
      <GtmOverlays />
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
