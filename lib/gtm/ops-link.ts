// Shadow GTM and Shadow Ops link (spec: specs/gtm-ops-link.md). Pure and browser-safe.
// A Pilot lead in the GTM Sheet is set up in Shadow Ops by Admin: linked to the Ops client that already exists, or a new
// Ops client is created. The links live in one settings row, key `gtm_ops_links` (no new table):
//   links:  Ops client id -> the lead (by brand, because Sheet rows move), how, who, when, and when the Sheet was told
//   notGtm: Ops clients Admin marked as "Not a GTM lead", so they leave the "New in Ops" list
// A client has at most one lead; a lead may have several clients (a brand with two WhatsApp groups).
import { similarNames } from '@/lib/hubspot/mapping'
import type { Lead } from './types'

export const LINKS_SETTING_KEY = 'gtm_ops_links'
/** Ops clients created by hand on or after this date, with no lead, show under "New in Ops". */
export const NEW_IN_OPS_SINCE = '2026-11-01'
/** GTM statuses that belong in Shadow Ops: Pilot, and Paid (added 7 Dec 2026). */
export const OPS_READY_STATUSES = ['Pilot', 'Paid'] as const
export const OPS_DEAL_STAGE = 'Pilot'

export type OpsLink = { lead: string; how: 'created' | 'linked'; by: string; at: string; loggedAt: string | null }
export type NotGtm = { by: string; at: string }
export type LinkStore = { links: Record<string, OpsLink>; notGtm: Record<string, NotGtm> }

/** What GTM shows about an Ops client (read for Admins and Engineers only). */
export type OpsClient = {
  id: string
  name: string
  createdAt: string | null
  onboardingDate: string | null
  status: string | null
  vaName: string | null
  hasGroup: boolean
  /** A sub-group of another client (parent_client_id set). It belongs to its parent's lead. */
  hasParent: boolean
  /** True when the HubSpot sync made it (a paid deal). */
  fromHubspot: boolean
  serviceScore: number | null
  moodScore: number | null
  scoredAt: string | null
}

export type OpsVa = { id: string; name: string }

/** Everything the GTM screens need about Ops, from GET /api/gtm/ops. */
export type OpsLinkData = { clients: OpsClient[]; vas: OpsVa[]; store: LinkStore }

// ---------------------------------------------------------------- Stored value

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

function entries(v: unknown): [string, Record<string, unknown>][] {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return []
  return Object.entries(v as Record<string, unknown>).map(([k, r]) => [k, (r && typeof r === 'object' ? r : {}) as Record<string, unknown>])
}

/** The stored value, or an empty store when missing. Throws on a value that is there but unreadable (never overwrite it). */
export function parseLinkStore(value: string | null | undefined): LinkStore {
  if (value === null || value === undefined || !value.trim()) return { links: {}, notGtm: {} }
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error('The saved GTM links could not be read.')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('The saved GTM links could not be read.')
  const p = parsed as { links?: unknown; notGtm?: unknown }
  const links: Record<string, OpsLink> = {}
  for (const [id, r] of entries(p.links)) {
    const lead = str(r.lead)
    if (!lead) continue
    links[id] = { lead, how: r.how === 'created' ? 'created' : 'linked', by: str(r.by) ?? '', at: str(r.at) ?? '', loggedAt: str(r.loggedAt) }
  }
  const notGtm: Record<string, NotGtm> = {}
  for (const [id, r] of entries(p.notGtm)) notGtm[id] = { by: str(r.by) ?? '', at: str(r.at) ?? '' }
  return { links, notGtm }
}

export function serializeLinkStore(s: LinkStore): string {
  return JSON.stringify({ links: s.links, notGtm: s.notGtm })
}

// ---------------------------------------------------------------- Changes

export type LinkChange =
  | { kind: 'link'; clientId: string; lead: string; how: 'created' | 'linked' }
  | { kind: 'unlink'; clientId: string }
  | { kind: 'not_gtm'; clientId: string }
  /** The Sheet line was written on this lead. Ignored when the client is now linked to another lead. */
  | { kind: 'logged'; clientId: string; lead: string }

export class LinkInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LinkInputError'
  }
}

/** Returns a new store, or the same object when nothing changes. The input is never changed. */
export function applyLinkChange(s: LinkStore, change: LinkChange, by: string, nowIso: string): LinkStore {
  const existing = s.links[change.clientId]
  const links = { ...s.links }
  const notGtm = { ...s.notGtm }
  switch (change.kind) {
    case 'link': {
      const lead = change.lead.trim()
      if (!lead) throw new LinkInputError('Pick a lead.')
      if (existing && sameBrand(existing.lead, lead)) return s
      if (existing) throw new LinkInputError(`This client is already linked to ${existing.lead}. Unlink it first.`)
      links[change.clientId] = { lead, how: change.how, by, at: nowIso, loggedAt: null }
      delete notGtm[change.clientId]
      break
    }
    case 'unlink':
      if (!existing) return s
      delete links[change.clientId]
      break
    case 'not_gtm':
      if (existing) throw new LinkInputError(`This client is linked to ${existing.lead}. Unlink it first.`)
      if (s.notGtm[change.clientId]) return s
      notGtm[change.clientId] = { by, at: nowIso }
      break
    case 'logged':
      if (!existing) throw new LinkInputError('This client is not linked to a lead.')
      if (!sameBrand(existing.lead, change.lead) || existing.loggedAt) return s
      links[change.clientId] = { ...existing, loggedAt: nowIso }
      break
  }
  return { links, notGtm }
}

// ---------------------------------------------------------------- Lists

const norm = (s: string | null | undefined): string => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

export function sameBrand(a: string, b: string): boolean {
  return !!norm(a) && norm(a) === norm(b)
}

/** A Pilot or Paid lead: it should have a client in Shadow Ops. */
export const readyForOps = (l: Pick<Lead, 'status'>): boolean => OPS_READY_STATUSES.some((s) => norm(l.status) === norm(s))

/** Ops client ids linked to this lead. */
export function clientsOfLead(brand: string, s: LinkStore): string[] {
  return Object.entries(s.links)
    .filter(([, l]) => sameBrand(l.lead, brand))
    .map(([id]) => id)
}

/** Pilot and Paid leads with no Ops client yet, in Sheet order. */
export function pilotsToSetUp(leads: readonly Lead[], s: LinkStore): Lead[] {
  return leads.filter((l) => readyForOps(l) && clientsOfLead(l.brand, s).length === 0)
}

/**
 * Ops clients made by hand since NEW_IN_OPS_SINCE, active, not a sub-group of another client, not linked and not
 * marked "Not a GTM lead". Newest first.
 */
export function newInOps(clients: readonly OpsClient[], s: LinkStore, since = NEW_IN_OPS_SINCE): OpsClient[] {
  return clients
    .filter((c) => !c.fromHubspot && !c.hasParent && !!c.createdAt && c.createdAt.slice(0, 10) >= since)
    .filter((c) => norm(c.status) !== 'inactive' && !s.links[c.id] && !s.notGtm[c.id])
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
}

// ---------------------------------------------------------------- Name matching

/** Words that say nothing about which business it is. */
const NOISE = new Set([
  'pvt', 'private', 'ltd', 'limited', 'llp', 'company', 'and', 'the', 'india', 'enterprises', 'enterprise', 'foods', 'food',
  'restaurant', 'restaurants', 'cafe', 'kitchen', 'group', 'admin', 'hospitality', 'ventures', 'brands', 'accounts',
  'bengaluru', 'bangalore', 'mumbai', 'delhi', 'hyderabad', 'chennai', 'pune', 'kolkata', 'gurgaon', 'gurugram', 'noida',
  'jayanagar', 'indiranagar', 'koramangala', 'whitefield', 'hsr', 'outlet', 'store', 'branch',
])

/** Meaningful words of a business name: lower case, letters and digits, noise dropped, 3+ characters. */
export function nameWords(name: string): string[] {
  return [...new Set(norm(name).replace(/[^a-z0-9 ]/g, ' ').split(' '))].filter((w) => w.length >= 3 && !NOISE.has(w))
}

/** 0 (no match) to 1. Same name, or one inside the other, is 1; otherwise the share of the shorter name's words found. */
export function nameScore(a: string, b: string): number {
  if (similarNames(a, b)) return 1
  const x = nameWords(a)
  const y = nameWords(b)
  if (!x.length || !y.length) return 0
  const close = (w: string, v: string) => w === v || (w.length >= 5 && v.length >= 5 && (v.startsWith(w) || w.startsWith(v)))
  const shared = x.filter((w) => y.some((v) => close(w, v)))
  return Math.min(1, shared.length / Math.min(x.length, y.length))
}

/** Up to `max` Ops clients whose name looks like the brand (score 0.5 or more), best first, then newest. */
export function suggestClients(brand: string, clients: readonly OpsClient[], max = 3): OpsClient[] {
  return clients
    .map((c) => ({ c, s: nameScore(brand, c.name) }))
    .filter((x) => x.s >= 0.5)
    .sort((a, b) => b.s - a.s || String(b.c.createdAt).localeCompare(String(a.c.createdAt)))
    .slice(0, max)
    .map((x) => x.c)
}

/** Up to `max` leads whose brand looks like the Ops client's name, best first (Pilot leads first on a tie). */
export function suggestLeads(clientName: string, leads: readonly Lead[], max = 3): Lead[] {
  return leads
    .map((l) => ({ l, s: nameScore(clientName, l.brand) }))
    .filter((x) => x.s >= 0.5)
    .sort((a, b) => b.s - a.s || Number(readyForOps(b.l)) - Number(readyForOps(a.l)))
    .slice(0, max)
    .map((x) => x.l)
}

/** The Ops client a new client would duplicate (same rule as the HubSpot sync), or null. */
export function duplicateOf<T extends { name: string }>(name: string, clients: readonly T[]): T | null {
  return clients.find((c) => similarNames(c.name, name)) ?? null
}

/** The line added to the top of the lead's "Latest update" (after the date). */
export function sheetLine(clientName: string, vaName: string | null): string {
  return `Set up in Shadow Ops as ${clientName}${vaName ? ` (accountant ${vaName})` : ''}.`
}
