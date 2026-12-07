// Shadow GTM channel partner boards (VA EOD meeting, 7 Dec 2026). Pure and browser-safe.
// Partner journey: one card per partner, column from the partner's Stage (else Status) in the Channel partners tab.
// Leads by stage: the meeting's three stages for referred leads, plus Dropped so the totals add up.
//   Shared = they gave us a contact (Yet to be connected, Introduction, Follow up)
//   Connected = intent verified or further (Intent verified, Evaluating, Demo scheduled / completed / conducted)
//   Committed = Pilot (the Sheet has no Paying stage yet)
//   Dropped = Parked, Discard
// What is owed comes from Sheet1 "Counts for fee" ("Owed..."), which Raghav confirms per lead, not from the current
// stage: a lead can be owed and later parked. Same fee rule and default rate as partnerSummary in logic.ts, but a lead
// belongs only to its matched referrer (set when the Sheet is read), so no lead is counted for two partners.
import { DEFAULT_REFERRAL_RATE } from './constants'
import type { Lead, Partner } from './types'

export const LEAD_COLUMNS = ['Shared', 'Connected', 'Committed', 'Dropped'] as const
export type LeadColumn = (typeof LEAD_COLUMNS)[number]

export const LEAD_COLUMN_DESC: Record<LeadColumn, string> = {
  Shared: 'Yet to connect, Introduction, Follow up',
  Connected: 'Intent verified to Demo',
  Committed: 'Pilot',
  Dropped: 'Parked, Discard',
}

export const PARTNER_COLUMNS = ['Contacted', 'Intro call / meeting', 'Terms agreed', 'Referring', 'Producing', 'Parked / Discard'] as const
export type PartnerColumn = (typeof PARTNER_COLUMNS)[number]

const norm = (s: unknown): string => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

const STATUS_COLUMN: Record<string, LeadColumn> = {
  'yet to be connected': 'Shared',
  introduction: 'Shared',
  'follow up': 'Shared',
  nurture: 'Shared',
  'intent verified': 'Connected',
  evaluating: 'Connected',
  'demo scheduled': 'Connected',
  'demo completed': 'Connected',
  'demo conducted': 'Connected',
  pilot: 'Committed',
  parked: 'Dropped',
  discard: 'Dropped',
}

/** A lead's column on the Leads by stage board. A status we do not know counts as Shared. */
export function leadColumn(status: string): LeadColumn {
  return STATUS_COLUMN[norm(status)] ?? 'Shared'
}

/** A partner's column on the Partner journey board, from Stage (free text in the Sheet), else Status. */
export function partnerColumn(p: Pick<Partner, 'stage' | 'status'>): PartnerColumn {
  const s = norm(p.stage || p.status)
  if (/discard|not interested|park/.test(s)) return 'Parked / Discard'
  if (/produc/.test(s)) return 'Producing'
  if (/referring/.test(s)) return 'Referring'
  if (/terms/.test(s)) return 'Terms agreed'
  if (/intro|meeting|call/.test(s)) return 'Intro call / meeting'
  return 'Contacted'
}

export type FeeStatus = 'Owed' | 'No' | 'Potential'

/** "Counts for fee" read as Owed, No or Potential; undefined when blank. */
export function feeStatus(l: Pick<Lead, 'countsForFee'>): FeeStatus | undefined {
  const cf = String(l.countsForFee ?? '').trim()
  if (!cf) return undefined
  if (/^owed/i.test(cf)) return 'Owed'
  if (/^no\b/i.test(cf)) return 'No'
  return 'Potential'
}

export type StageCounts = Record<LeadColumn, number>

const emptyCounts = (): StageCounts => ({ Shared: 0, Connected: 0, Committed: 0, Dropped: 0 })

export type PartnerStats = {
  partner: Partner
  column: PartnerColumn
  leads: Lead[]
  counts: StageCounts
  owedLeads: number
  /** Rupees per owed lead: from Terms, else the default rate. */
  rate: number
  owed: number
  /** From the optional "Paid (Rs)" column; undefined when not tracked. */
  paid?: number
  balance?: number
}

/** Leads a partner brought in (Sheet1 rows matched to them when the Sheet is read). */
export function referredBy(p: Pick<Partner, 'name'>, leads: readonly Lead[]): Lead[] {
  return leads.filter((l) => !!p.name && l.referrer === p.name)
}

export function partnerStats(p: Partner, leads: readonly Lead[]): PartnerStats {
  const mine = referredBy(p, leads)
  const counts = emptyCounts()
  for (const l of mine) counts[leadColumn(l.status)] += 1
  const owedLeads = mine.filter((l) => feeStatus(l) === 'Owed').length
  const rate = p.rate || DEFAULT_REFERRAL_RATE
  const owed = owedLeads * rate
  const paid = typeof p.paid === 'number' && Number.isFinite(p.paid) ? p.paid : undefined
  return { partner: p, column: partnerColumn(p), leads: mine, counts, owedLeads, rate, owed, paid, balance: paid === undefined ? undefined : owed - paid }
}

export type ChannelTotals = { counts: StageCounts; leads: number; owed: number; paid?: number; balance?: number }

/** Totals across partners. Paid and balance only when at least one partner has a paid amount. */
export function channelTotals(stats: readonly PartnerStats[]): ChannelTotals {
  const counts = emptyCounts()
  let owed = 0
  let paid: number | undefined
  for (const s of stats) {
    for (const c of LEAD_COLUMNS) counts[c] += s.counts[c]
    owed += s.owed
    if (s.paid !== undefined) paid = (paid ?? 0) + s.paid
  }
  const leads = LEAD_COLUMNS.reduce((n, c) => n + counts[c], 0)
  return { counts, leads, owed, paid, balance: paid === undefined ? undefined : owed - paid }
}
