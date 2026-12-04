// Shadow GTM: the Restaurant Neo CRM (Raghav's sales pipeline) shown inside Shadow for Admins and Engineers.
// Shadow GTM replaces Raghav's CRM app (one screen, not two). Its data is the "Restaurant Neo CRM (master)" Google
// Sheet, read and written directly (lib/gtm/source.ts, google.ts, sheet-read.ts, sheet-write.ts). These types keep
// the shape the CRM app used, so the screens did not change.

export type TimelineItem = { text: string; time: string; source: string }
export type TimelineEntry = { date: string | null; who: string[]; channels: string[]; items: TimelineItem[]; next: string[] }

export type Sentiment = { label: string; confidence: string; reason: string; lastDate: string }

export type Lead = {
  row: number
  brand: string
  status: string
  stage: string
  bucket: string
  bucketConf: number
  bucketReason: string
  score: number
  verdict: string
  confidence: string
  scoreParts: Record<string, number | string>
  scoreCap?: string
  owner?: string
  funnel?: string
  contact?: string
  pendingWith?: string
  nextStep?: string
  eta: string | null
  etaRaw?: string
  outlets?: number | string
  expansionStars?: string | number
  franchise?: string
  onboarded?: string
  referrer?: string
  referredBy?: string
  countsForFee?: string
  areas: string[]
  likelyPath?: string
  stuckReason?: string
  parkReason?: string
  pilotGap?: string
  leadSource?: string
  sourceUrl?: string
  blocker?: string
  profile?: string
  software?: string
  paidNote?: string
  firstMet?: string
  problem?: string
  whyCare?: string
  offer?: string
  notResonate?: string
  sentiment: Sentiment
  timeline: TimelineEntry[]
  history: string[]
}

export type ReferralRow = { n?: string | number; brand?: string; outlets?: string | number; contact?: string; role?: string; update?: string }

export type Partner = {
  name: string
  org?: string
  /** Channel partners tab columns shown on the partner card. */
  type?: string
  contact?: string
  link?: string
  status?: string
  stage?: string
  nextStep?: string
  eta?: string
  owner?: string
  terms?: string
  rate?: number
  paid?: number
  flags?: string[]
  referredListCount?: number
  owedNote?: string
  update?: string
  referralList: ReferralRow[]
}

export type NonRestaurantFirm = {
  firm: string
  segment?: string
  status?: string
  contacts?: string
  profile?: string
  needs?: string
  commercials?: string
  nextStep?: string
  pendingWith?: string
  eta?: string
  update?: string
  source?: string
}

/** One row of the Sheet's "Social agitation" tab: a brand that posted a complaint, and how we reached out. */
export type SocialPost = {
  brand: string
  outlets?: string
  problem?: string
  offer?: string
  howReached?: string
  pendingAt?: string
  lastUpdate?: string
  status?: string
  handle?: string
  platform?: string
  postUrl?: string
  city?: string
  verdict?: string
  verdictConf?: string
  dripChannel?: string
  dripDue?: string
  inMainCrm?: string
  postDate?: string
  addedOn?: string
}

export type WaMetrics = {
  healthScore10?: number | null
  churnRisk60d?: string | number | null
  conversionScore10?: number | null
  proactivePct?: number | null
  reactivePct?: number | null
  pendingFromUsPct?: number | null
  pendingFromCustomerPct?: number | null
  respTimeUsMin?: number | null
  respTimeCustomerMin?: number | null
  momentum?: string | null
  momentumConf?: string | number | null
  nextAction?: string | null
  nextOwner?: string | null
  nextActionConf?: string | number | null
  complaints?: { date: string; text: string; pOpen: string | number }[]
  predictors?: Record<string, string | number | null>
  nMessages?: number
}

export type WaSentiment = {
  id: string
  company: string
  contact?: string
  label: string
  confidence?: string
  tone?: string
  reason?: string
  ask?: string
  lastDate?: string
  window?: string
  metrics: WaMetrics
}

export type CrmData = {
  leads: Lead[]
  partners: Partner[]
  nonRestaurant: NonRestaurantFirm[]
  waSentiment: WaSentiment[]
  social: SocialPost[]
  live: boolean
  liveError?: string
  snapshot: string
}

/** Fields a lead edit may change (the same set Raghav's CRM app edits). */
export const EDITABLE_FIELDS = ['Status', 'Person we met', 'Accounting software and POS', 'Next step', 'Pending with', 'ETA'] as const
export type EditableField = (typeof EDITABLE_FIELDS)[number]
export type LeadUpdates = Partial<Record<EditableField, string>>

export type DraftResult = {
  refused?: boolean
  reason?: string
  fallback?: boolean
  note?: string
  painsReferenced?: string
  whatsapp?: string
  email?: { subject?: string; body?: string }
  nextStep?: string
  nextStepDate?: string
  logNote?: string
}
