import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { BoardView } from '@/components/gtm/board'
import { ChatView } from '@/components/gtm/chat'
import { FunnelView, LikelyView, NonRestaurantView, PartnersView, SentimentView, SocialView, StagesView } from '@/components/gtm/views'
import { WeeklyView } from '@/components/gtm/weekly'
import { requireUser } from '@/lib/auth/session'
import { canUseGtm } from '@/lib/gtm/guard'

// One route for the ten Shadow GTM pages (the sidebar links in components/shell/nav.ts). The data comes from the
// GTM layout, so switching pages does not reload the CRM.
const VIEWS: Record<string, { title: string; View: () => React.ReactNode }> = {
  board: { title: 'Kanban', View: BoardView },
  funnel: { title: 'Funnel', View: FunnelView },
  weekly: { title: 'Weekly', View: WeeklyView },
  likely: { title: 'Likely to convert', View: LikelyView },
  partners: { title: 'Channel partners', View: PartnersView },
  'non-restaurant': { title: 'Non-restaurant', View: NonRestaurantView },
  social: { title: 'Social agitation', View: SocialView },
  chat: { title: 'Chat', View: ChatView },
  sentiment: { title: 'Sentiment', View: SentimentView },
  stages: { title: 'Stage guide', View: StagesView },
}

type Props = { params: Promise<{ view: string }> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { view } = await params
  return { title: `${VIEWS[view]?.title ?? 'Shadow GTM'} · Shadow GTM` }
}

export default async function GtmPage({ params }: Props) {
  const user = await requireUser(['admin', 'engineer'])
  if (!canUseGtm(user)) redirect('/home')
  const { view } = await params
  const v = Object.hasOwn(VIEWS, view) ? VIEWS[view] : undefined
  if (!v) notFound()
  const { View } = v
  return <View />
}
