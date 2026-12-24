import 'server-only'
import type { JobResult } from '@/lib/jobs/guard'
import { appTimezone } from '@/lib/env'
import { businessMinutesBetween, inBusinessHours } from '@/lib/metrics/business-time'
import { effectiveDirection, getTeamNumbers } from '@/lib/team'
import { isClientFile } from '@/lib/data/documents'
import { followUpCard, followUpGroupCard } from '@/lib/teams/cards'
import { appUserForCards } from '@/lib/teams/identity'
import { sendToTargets } from '@/lib/teams/notify'
import { loadRoutes } from '@/lib/teams/routing'
import { defaultConnector } from '@/lib/teams/connector'
import { siteUrl as defaultSiteUrl } from '@/lib/teams/env'
import { supabaseTeamsStore } from '@/lib/teams/store'
import { isReceiptAck, mentionsItem } from '@/lib/touches/nudge-plan'
import { isAutoTouchText } from '@/lib/touches/templates'
import { lastCardAsk } from '@/lib/touches/nudge-approval'
import { supabaseNudgeStore } from '@/lib/touches/nudge-store'
import { nudgesMode } from '@/lib/touches/reminder-check'
import type { DeliveryTarget, NotificationKind, ResolveUser, TeamsConnector, TeamsStore } from '@/lib/teams/types'
import { defaultDocumentDue, isBusinessDay, istDate, resolveDue } from './dates'
import { createFollowUpAI } from './extract'
import { CONFIRM_RESOLVED_BY, confirmationContext, fileReplyRequest, planConfirmation, promiseContext, type CloseEntry } from './confirm'
import { sameItem } from './dedupe'
import {
  isAckOnly,
  isBareConfirmation,
  isClientConfirmation,
  isHoldingReply,
  looksLikeMeetingNotes,
  mightBeRepeatAsk,
  mightBeTeamFollowUp,
  mightGiveEta,
} from './prefilter'
import { followUpViews, supabaseFollowUpStore } from './store'
import {
  followUpCycle,
  followUpRef,
  isTableMissing,
  TABLE_MISSING_NOTE,
  type ClientScanState,
  type FollowUpAI,
  type FollowUpKind,
  type FollowUpRow,
  type FollowUpStore,
  type FollowUpView,
  type DeliveryEvidence,
  type NewFollowUp,
  type OpenItem,
  type ScanMessage,
} from './types'

// follow-ups job (cron at 5, 20, 35 and 50 past the hour, so it never starts in the same minute as the council).
// The flow is the comment at the top of ./types.ts. Two steps:
//   1. scan: per pilot client, the new messages (by created_at) and files (by uploaded_at, re-read with a 48 h
//      overlap, ids already checked skipped) since its scan state, in message-time order. Team messages are checked
//      for promises and document requests, client messages for repeat asks; later messages and files resolve open
//      or missed items. An item that fails stops that client for this run (its watermark stays before it); if the
//      same item fails again on a later run it is skipped and reported, so one bad item never blocks a client.
//      One client gets at most CLIENT_BUDGET_MS a run, and clients with a backlog go last, so big loads of old
//      messages never block the others.
//   2. alert: statuses (promise past due -> missed, at any hour) and Teams cards (business hours only, one card per client
//      and person listing all its items), claimed in teams_notifications before they are sent (same claim-before-send pattern as lib/teams/notify.ts), at most
//      MAX_SENDS_PER_RUN a run and none after ALERT_BUDGET_MS.
// A dry run writes nothing and calls no model: it lists the messages the prefilter would send to the model and
// the cards existing rows would get.

export const JOB = 'follow-ups'
/** No model call is started after this much time (route maxDuration is 300 s; one call can take 2 x 45 s). */
export const DEFAULT_BUDGET_MS = 100_000
/** No new message or file of a client is started after this much time on that client; the rest waits for the next run. */
export const CLIENT_BUDGET_MS = 40_000
/** No card is sent after this much time from the start of the run, so the run ends well inside 300 s. */
export const ALERT_BUDGET_MS = 230_000
export const MESSAGE_LIMIT = 200
export const UPLOAD_LIMIT = 100
/** Files are re-read this far before the files watermark: va-bot's catch-up logs old files with their WhatsApp time. */
export const UPLOAD_OVERLAP_MS = 48 * 60 * 60_000
/** Rows read from the overlap window at most (one PostgREST page). */
export const OVERLAP_UPLOAD_LIMIT = 1000
/** Checked upload ids are kept this long (and always while inside the overlap window), at most MAX_SEEN_UPLOADS. */
export const SEEN_UPLOADS_MS = 7 * 24 * 60 * 60_000
export const MAX_SEEN_UPLOADS = 1000
export const MAX_FAILURES_KEPT = 50
export const SKIPPED_NOTE = 'skipped after repeated failure'
export const TEAM_CONTEXT = 8
export const CLIENT_CONTEXT = 12
export { FIRST_CHASE_BUSINESS_DAYS } from './dates'
/** An ETA further out than this sets no date (reminders and chases would stay quiet too long). */
export const MAX_ETA_DAYS = 45
/** Chase reminders per document; the escalation follows the last one after the same rest. */
export const MAX_CHASES = 3
/** Business minutes between two chase reminders, and between the last one and the escalation (2 x 10:00 to 19:00). */
export const CHASE_EVERY_BUSINESS_MINUTES = 2 * 9 * 60
/** An item created more than this long after its source message was found in history: never alerted. */
export const HISTORY_MS = 24 * 60 * 60_000
/** Cards sent at most per run. The rest wait for the next run. */
export const MAX_SENDS_PER_RUN = 25
export { DUPLICATE_SIMILARITY, SAME_CONVERSATION_SIMILARITY } from './dedupe'

export const NO_CHANNELS_NOTE = 'Nobody has opened the Shadow chat in Teams yet (and no channels are linked): no follow-up cards were sent.'
export const NO_CONNECTOR_NOTE = 'Teams bot env is not set: no follow-up cards were sent (statuses still updated).'

export type FollowUpsDeps = {
  store?: FollowUpStore
  ai?: FollowUpAI
  teamsStore?: TeamsStore
  /** null means the bot env is not set. */
  connector?: TeamsConnector | null
  /** Role lookup for the stored Teams 1:1 chats (default: lib/teams/identity appUserForCards). */
  resolveUser?: ResolveUser
  views?: (ids: string[]) => Promise<FollowUpView[]>
  siteUrl?: string
  teamNumbers?: Set<string>
  timezone?: string
  /** Documents the team got a reminder approval card for: follow-up id to when (default: approvalAsks). */
  approvalAsks?: () => Promise<Map<string, string>>
  /** Clock for the time budget (ms). Defaults to Date.now. */
  clock?: () => number
}

type NewMessage = Awaited<ReturnType<FollowUpStore['newMessages']>>[number]
type NewUpload = Awaited<ReturnType<FollowUpStore['newUploads']>>[number]
type ScanItem = { type: 'message'; at: number; m: NewMessage } | { type: 'upload'; at: number; u: NewUpload }
/**
 * An open (or missed) item, the time of its source message (-Infinity when unknown) and the source message id.
 * Evidence resolves it only when it is later than sourceMs.
 */
type OpenEntry = { item: OpenItem; sourceMs: number; sourceMessageId: string; dueAt: string | null; conversationId: string | null }

export type ClientScan = {
  client: string
  clientId: string
  messages: number
  uploads: number
  processed: number
  inserted: number
  resolved: number
  /** New promises or documents dropped as the same as an open or missed item from another message. */
  merged: number
  /** Open document requests whose due date was moved to an ETA from a client or team message. */
  etas?: number
  /** Items closed on a client's confirmation ("Done", "Email sent"), by the rule or the model. Counted in resolved too. */
  confirmed?: number
  /** Items skipped after failing on two runs, as 'message <id>' or 'upload <id>'. */
  skipped?: string[]
  /** Dry run: messages the prefilter would send to the model. */
  candidates?: { message_id: string; at: string; check: 'team' | 'client' }[]
  watermark?: { messages?: string; uploads?: string }
  error?: string
}

export type FollowUpCardOutcome = {
  kind: NotificationKind
  what: 'due' | 'missed' | 'chase' | 'repeat'
  ref: string
  followUpId: string
  client: string
  channel: string
  status: 'would_send' | 'sent' | 'already_sent' | 'failed' | 'deferred'
}

const ms = (iso: string) => new Date(iso).getTime()

function message(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).slice(0, 500)
}

/** Thrown by the guarded model before a call when the time budget is spent. Not an item failure. */
class BudgetStop extends Error {}

// Duplicate items: ./dedupe.ts (pure), re-exported for the tests.
export { normaliseItem, sameItem } from './dedupe'

// ---------------------------------------------------------------- scan state helpers

/** JSON with sorted keys, to compare two states. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(v)
}

/** Keeps checked uploads still useful: inside the overlap window or the last SEEN_UPLOADS_MS, newest first, capped. */
function pruneSeen(seen: Record<string, string>, uploadsWm: string | undefined, nowMs: number): Record<string, string> | undefined {
  const cutoff = Math.min(nowMs - SEEN_UPLOADS_MS, (uploadsWm ? ms(uploadsWm) : nowMs) - UPLOAD_OVERLAP_MS)
  const kept = Object.entries(seen)
    .filter(([, at]) => ms(at) >= cutoff)
    .sort((a, b) => ms(b[1]) - ms(a[1]))
    .slice(0, MAX_SEEN_UPLOADS)
  return kept.length ? Object.fromEntries(kept) : undefined
}

function toOpenItem(r: FollowUpRow): OpenItem {
  return { id: r.id, kind: r.kind, item: r.item, created_at: r.created_at, conversation_id: r.conversation_id }
}

function toEntry(r: FollowUpRow, sourceMs: number): OpenEntry {
  return { item: toOpenItem(r), sourceMs, sourceMessageId: r.source_message_id, dueAt: r.due_at, conversationId: r.conversation_id }
}

/** Message time of a message (created_at when the message time is unreadable). */
function messageMs(m: NewMessage): number {
  const t = ms(m.message_timestamp)
  return Number.isNaN(t) ? ms(m.created_at) : t
}

function guardAI(ai: FollowUpAI, overBudget: () => boolean): FollowUpAI {
  const check = () => {
    if (overBudget()) throw new BudgetStop('time budget')
  }
  return {
    team: async (...a) => {
      check()
      return ai.team(...a)
    },
    client: async (...a) => {
      check()
      return ai.client(...a)
    },
    delivered: async (...a) => {
      check()
      return ai.delivered(...a)
    },
    eta: async (...a) => {
      check()
      return ai.eta(...a)
    },
  }
}

export async function runFollowUpsJob(
  o: { write: boolean; now: Date; since: string | null; budgetMs?: number; alertBudgetMs?: number },
  deps: FollowUpsDeps = {},
): Promise<JobResult> {
  try {
    return await runJob(o, deps)
  } catch (e) {
    // The table is a proposal until approved: answer 200 with a note instead of failing every 15 minutes.
    if (!isTableMissing(e)) throw e
    return { job: JOB, dryRun: !o.write, processed: 0, written: 0, errors: [], details: { note: TABLE_MISSING_NOTE } }
  }
}

async function runJob(
  o: { write: boolean; now: Date; since: string | null; budgetMs?: number; alertBudgetMs?: number },
  deps: FollowUpsDeps,
): Promise<JobResult> {
  const result: JobResult = { job: JOB, dryRun: !o.write, processed: 0, written: 0, errors: [] }
  const store = deps.store ?? supabaseFollowUpStore()
  const clock = deps.clock ?? Date.now
  const startedAt = clock()
  const budgetMs = o.budgetMs ?? DEFAULT_BUDGET_MS
  const overBudget = () => clock() - startedAt >= budgetMs
  const alertBudgetMs = o.alertBudgetMs ?? ALERT_BUDGET_MS
  const overAlertBudget = () => clock() - startedAt >= alertBudgetMs
  const notes: string[] = []
  const nowMs = o.now.getTime()

  const clients = await store.pilotClients()
  const scans: ClientScan[] = []
  let stoppedEarly: { remainingClients: number } | undefined

  if (clients.length) {
    const team = deps.teamNumbers ?? (await getTeamNumbers())
    // Never build the model client in a dry run: it needs the OpenRouter env and must not be called.
    const rawAI = o.write ? (deps.ai ?? createFollowUpAI()) : null
    const ai = rawAI ? guardAI(rawAI, overBudget) : null
    const loaded = await store.watermark()
    const state = { version: 2 as const, clients: { ...loaded.clients } }

    const isBehind = (c: { client_id: string }) => state.clients[c.client_id]?.behind === true
    const queue = [...clients.filter((c) => !isBehind(c)), ...clients.filter(isBehind)]
    for (const [i, c] of queue.entries()) {
      if (overBudget()) {
        // Clients not finished, counting one stopped part way.
        stoppedEarly ??= { remainingClients: clients.length - i }
        break
      }
      const scan: ClientScan = { client: c.client_name, clientId: c.client_id, messages: 0, uploads: 0, processed: 0, inserted: 0, resolved: 0, merged: 0 }
      scans.push(scan)
      const clientStartedAt = clock()
      const before: ClientScanState = state.clients[c.client_id] ?? {}
      try {
        const seen: Record<string, string> = { ...(before.seenUploads ?? {}) }
        const uploadsFrom = before.uploads ?? o.since
        // The overlap window (48 h before the files watermark, not before the start date), for files va-bot logged
        // late with an old uploaded_at. Files already checked are skipped without a model call.
        let overlapFrom: string | null = null
        if (before.uploads) {
          const from = ms(before.uploads) - UPLOAD_OVERLAP_MS
          overlapFrom = new Date(o.since ? Math.max(from, ms(o.since)) : from).toISOString()
        }
        const [msgs, ups, overlap] = await Promise.all([
          store.newMessages(c.client_id, before.messages ?? null, o.since, MESSAGE_LIMIT),
          // Files before the start date can resolve nothing (no item is that old), so a first run starts there.
          store.newUploads(c.client_id, uploadsFrom, UPLOAD_LIMIT),
          ai && before.uploads && overlapFrom && ms(overlapFrom) < ms(before.uploads)
            ? store.newUploads(c.client_id, overlapFrom, OVERLAP_UPLOAD_LIMIT, before.uploads)
            : Promise.resolve([] as NewUpload[]),
        ])
        scan.messages = msgs.length
        scan.uploads = ups.length

        // When a read came back full, the other stream waits at its last row, so neither runs far ahead.
        const msgHorizon = ups.length >= UPLOAD_LIMIT ? ms(ups[ups.length - 1].uploaded_at) : Infinity
        const upHorizon = msgs.length >= MESSAGE_LIMIT ? ms(msgs[msgs.length - 1].created_at) : Infinity
        const msgIn = msgs.filter((m) => ms(m.created_at) <= msgHorizon)
        const upIn = ups.filter((u) => ms(u.uploaded_at) <= upHorizon)
        const inRead = new Set(upIn.map((u) => u.upload_id))
        const toCheck = [...overlap.filter((u) => !inRead.has(u.upload_id)), ...upIn].filter((u) => !seen[u.upload_id])
        const doneMessages = new Set(before.seenMessages)
        // Message-time order, so an item exists before the later evidence that resolves it (a message first on a tie).
        const timeline: ScanItem[] = [
          ...msgIn.filter((m) => !doneMessages.has(m.message_id)).map((m) => ({ type: 'message' as const, at: messageMs(m), m })),
          ...toCheck.map((u) => ({ type: 'upload' as const, at: ms(u.uploaded_at), u })),
        ]
        timeline.sort((a, b) => a.at - b.at || (a.type === b.type ? 0 : a.type === 'message' ? -1 : 1))

        if (!ai) {
          scan.candidates = []
          for (const item of timeline) {
            if (item.type !== 'message') continue
            const body = (item.m.body ?? '').trim()
            if (!body) continue
            const dir = effectiveDirection(item.m, team)
            if (dir === 'outgoing' && isAutoTouchText(body)) continue // our automatic touch: not a team reply
            if (dir === 'outgoing' && mightBeTeamFollowUp(body)) {
              scan.candidates.push({ message_id: item.m.message_id, at: item.m.message_timestamp, check: 'team' })
            } else if (dir === 'incoming' && mightBeRepeatAsk(body)) {
              scan.candidates.push({ message_id: item.m.message_id, at: item.m.message_timestamp, check: 'client' })
            }
          }
          scan.processed = timeline.length
          result.processed += timeline.length
          continue
        }

        const open: OpenEntry[] = (await store.open(c.client_id))
          // A missed promise or document can still be delivered late; a repeat ask is answered only while open.
          .filter((r) => r.status === 'open' || (r.status === 'missed' && r.kind !== 'repeat_ask'))
          .map((r) => toEntry(r, r.source_at ? ms(r.source_at) : -Infinity))
        const ctx: ScanCtx = { store, ai, team, clientId: c.client_id, open, scan, result }
        const failures: Record<string, number> = { ...(before.failures ?? {}) }
        let behind = false
        for (const item of timeline) {
          if (overBudget()) {
            behind = true
            stoppedEarly ??= { remainingClients: clients.length - i }
            notes.push(`${c.client_name}: stopped at the time budget, the rest waits for the next run.`)
            break
          }
          // Checked between items only, so a slow message is still finished and the client always moves on.
          if (clock() - clientStartedAt >= CLIENT_BUDGET_MS) {
            behind = true
            notes.push(`${c.client_name}: used its time for this run, the rest waits for the next run.`)
            break
          }
          const key = item.type === 'message' ? `message:${item.m.message_id}` : `upload:${item.u.upload_id}`
          const label = key.replace(':', ' ')
          try {
            if (item.type === 'message') await scanMessage(ctx, item.m)
            else await scanUpload(ctx, item.u)
            delete failures[key]
          } catch (e) {
            if (e instanceof BudgetStop) {
              behind = true
              stoppedEarly ??= { remainingClients: clients.length - i }
              notes.push(`${c.client_name}: stopped at the time budget, the rest waits for the next run.`)
              break
            }
            if (isTableMissing(e)) throw e
            if ((failures[key] ?? 0) >= 1) {
              // Failed on an earlier run too: move past it (reported, never silent) so the client is not blocked.
              delete failures[key]
              ;(scan.skipped ??= []).push(label)
              result.errors.push(`${c.client_name}: ${label}: ${SKIPPED_NOTE}: ${message(e)}`)
            } else {
              failures[key] = 1
              scan.error = `${label}: ${message(e)}`
              result.errors.push(`${c.client_name}: ${scan.error}`)
              break
            }
          }
          if (item.type === 'message') doneMessages.add(item.m.message_id)
          else seen[item.u.upload_id] = item.u.uploaded_at
          scan.processed++
          result.processed++
        }

        // Watermarks move only over a run of done rows, in each read's own order.
        // The next read starts after the watermark, so it never stops on a created_at that a message still to be
        // scanned shares: the first one not done, or one past a full read (unless the whole read is one instant).
        const lastRead = msgs.length >= MESSAGE_LIMIT ? msgs[msgs.length - 1].created_at : undefined
        const holdAt = msgIn.find((m) => !doneMessages.has(m.message_id))?.created_at ?? (lastRead === msgs[0]?.created_at ? undefined : lastRead)
        let messagesWm = before.messages
        let passed = 0
        for (const m of msgIn) {
          if (!doneMessages.has(m.message_id) || m.created_at === holdAt) break
          messagesWm = m.created_at
          passed++
        }
        const seenMessages = msgs.slice(passed).flatMap((m) => (doneMessages.has(m.message_id) ? [m.message_id] : []))
        let uploadsWm = before.uploads
        for (const u of upIn) {
          if (!seen[u.upload_id]) break
          uploadsWm = u.uploaded_at
        }
        const kept = Object.entries(failures).slice(-MAX_FAILURES_KEPT)
        const next: ClientScanState = {
          ...(messagesWm ? { messages: messagesWm } : {}),
          ...(seenMessages.length ? { seenMessages } : {}),
          ...(behind ? { behind: true as const } : {}),
          ...(uploadsWm ? { uploads: uploadsWm } : {}),
        }
        const seenKept = pruneSeen(seen, uploadsWm, nowMs)
        if (seenKept) next.seenUploads = seenKept
        if (kept.length) next.failures = Object.fromEntries(kept)
        if (canonical(next) !== canonical(before)) {
          state.clients[c.client_id] = next
          if (messagesWm !== before.messages || uploadsWm !== before.uploads) scan.watermark = { messages: messagesWm, uploads: uploadsWm }
          try {
            await store.saveWatermark({ version: 2, clients: { ...state.clients } })
          } catch (e) {
            result.errors.push(`save watermark (${c.client_name}): ${message(e)}`)
          }
        }
      } catch (e) {
        if (isTableMissing(e)) throw e
        scan.error = message(e)
        result.errors.push(`${c.client_name}: ${scan.error}`)
      }
    }
  }

  const alerts = await runAlerts(o, deps, store, result, notes, overAlertBudget)

  result.details = {
    clients: clients.length,
    since: o.since,
    scan: scans,
    merged: scans.reduce((n, s) => n + s.merged, 0),
    ...alerts,
    ...(stoppedEarly ? { stoppedEarly } : {}),
    ...(notes.length ? { notes } : {}),
    ...(o.write ? {} : { note: 'Dry run: nothing was written and no model was called.' }),
  }
  return result
}

// ---------------------------------------------------------------- scan

type ScanCtx = {
  store: FollowUpStore
  ai: FollowUpAI
  team: Set<string>
  clientId: string
  open: OpenEntry[]
  scan: ClientScan
  result: JobResult
}

/** Items of a kind whose source message is before the evidence (by message time). */
function openOf(ctx: ScanCtx, kind: FollowUpKind, evidenceMs: number): OpenEntry[] {
  return ctx.open.filter((e) => e.item.kind === kind && e.sourceMs < evidenceMs)
}

async function resolveDone(
  ctx: ScanCtx,
  ids: string[],
  among: OpenEntry[],
  by: { at: string; resolved_message_id?: string; resolved_upload_id?: string },
  resolvedBy = 'ai',
): Promise<number> {
  let n = 0
  const allowed = new Set(among.map((e) => e.item.id))
  for (const id of new Set(ids)) {
    if (!allowed.has(id)) continue // the model may only resolve the items it was shown
    await ctx.store.resolve(id, {
      status: 'done',
      resolved_by: resolvedBy,
      resolved_message_id: by.resolved_message_id ?? null,
      resolved_upload_id: by.resolved_upload_id ?? null,
      at: by.at,
    })
    const at = ctx.open.findIndex((e) => e.item.id === id)
    if (at >= 0) ctx.open.splice(at, 1)
    ctx.scan.resolved++
    ctx.result.written++
    n++
  }
  return n
}

async function insertItem(ctx: ScanCtx, row: NewFollowUp, sourceMs: number): Promise<void> {
  const item = row.item.trim()
  if (!item) return
  // Same conversation: paraphrases of one ask need less word overlap. Documents also match a shorter ask inside a
  // longer one ("Purchase invoices" and "Purchase invoices August to December"). See ./dedupe.ts.
  const same = (e: OpenEntry) =>
    sameItem(e.item.item, item, { sameConversation: !!row.conversation_id && e.conversationId === row.conversation_id, subset: row.kind === 'document' })
  if (row.kind !== 'repeat_ask' && ctx.open.some((e) => e.item.kind === row.kind && e.sourceMessageId !== row.source_message_id && same(e))) {
    ctx.scan.merged++ // the same promise or document asked again in another message: keep the first one
    return
  }
  const saved = await ctx.store.insert({ ...row, item })
  if (!saved) return // duplicate (source_message_id, kind, item): found by an earlier run
  ctx.scan.inserted++
  ctx.result.written++
  if (saved.status === 'open') ctx.open.push(toEntry(saved, sourceMs))
}

async function scanMessage(ctx: ScanCtx, m: NewMessage): Promise<void> {
  const body = (m.body ?? '').trim()
  if (!body) return
  const dir = effectiveDirection(m, ctx.team)
  // A client's "Done", "Sent", "Received" is a confirmation, checked before the acknowledgement drop
  // (specs/followups-closing.md). Any other acknowledgement ("Ok sir", "Thanks") delivers, answers and promises
  // nothing: no model call.
  const confirms = dir === 'incoming' && isClientConfirmation(body)
  if (!confirms && isAckOnly(body)) return
  // Our automatic touch (first touch or holding reply) coming back through va-bot: it answers, delivers and promises
  // nothing, so it neither resolves nor creates a follow-up. No model call.
  if (dir === 'outgoing' && isAutoTouchText(body)) return
  const atMs = messageMs(m)
  const msg: ScanMessage = {
    message_id: m.message_id,
    client_id: m.client_id,
    conversation_id: m.conversation_id,
    body: m.body,
    direction: dir,
    sender_name: m.sender_name,
    message_timestamp: m.message_timestamp,
  }
  const evidence = { kind: 'message' as const, text: body, at: m.message_timestamp }
  const by = { at: m.message_timestamp, resolved_message_id: m.message_id }

  if (dir === 'outgoing') {
    // "Will check and revert" neither answers the client nor delivers anything.
    if (!isHoldingReply(body)) {
      // A later team reply answers a repeat ask: no model call.
      const asks = openOf(ctx, 'repeat_ask', atMs)
      await resolveDone(ctx, asks.map((e) => e.item.id), asks, by)

      const promises = openOf(ctx, 'promise', atMs)
      if (promises.length) {
        const check = await ctx.ai.delivered(await sentAfterPromise(ctx, evidence, promises), promises.map((e) => e.item))
        await resolveDone(ctx, check.delivered_ids, promises, by)
      }

      // "Thanks for sharing the bank statements": our team confirms it received a document, so the request it names
      // closes too (4 Dec 2026, Ayurpet: it stayed open and the client got a reminder for a statement already sent).
      // Same rule as the nudges (isReceiptAck + mentionsItem): a generic "thanks for sharing" closes nothing.
      const docs = isReceiptAck(body) ? openOf(ctx, 'document', atMs).filter((e) => mentionsItem(body, e.item.item)) : []
      if (docs.length) {
        const check = await ctx.ai.delivered({ ...evidence, from: 'team' }, docs.map((e) => e.item))
        await resolveDone(ctx, check.delivered_ids, docs, by)
      }
    }

    if (mightBeTeamFollowUp(body)) {
      const context = await ctx.store.contextBefore(ctx.clientId, m.message_timestamp, TEAM_CONTEXT)
      // Pasted minutes: their action items are our own work; only lines addressed to the client are requests.
      const found = looksLikeMeetingNotes(body)
        ? await ctx.ai.team(msg, context, istDate(m.message_timestamp), { meetingNotes: true })
        : await ctx.ai.team(msg, context, istDate(m.message_timestamp))
      const base = { client_id: ctx.clientId, conversation_id: m.conversation_id, source_message_id: m.message_id }
      for (const p of found.promises) {
        await insertItem(ctx, { ...base, kind: 'promise', item: p.item, due_at: resolveDue(p.due_date, p.due_time, m.message_timestamp) }, atMs)
      }
      if (found.document_requests.length) {
        const firstChase = defaultDocumentDue(m.message_timestamp)
        for (const d of found.document_requests) {
          await insertItem(ctx, { ...base, kind: 'document', item: d.item, due_at: firstChase }, atMs)
        }
      }
    }
    // "As discussed, you'll share it by Friday" (often after a call), or a request with a deadline.
    await recordEtas(ctx, m, msg, body, atMs)
    return
  }

  // "Done", "Shared already", "Email sent": close what the client confirms, read with the request it answers.
  const checked = confirms ? await closeOnConfirmation(ctx, m, body, atMs, by) : new Set<string>()
  // A bare confirmation or an acknowledgement holds nothing more (no document named, no ask, no date).
  if (isAckOnly(body) || isBareConfirmation(body)) return

  const docs = openOf(ctx, 'document', atMs).filter((e) => !checked.has(e.item.id))
  if (docs.length) {
    const check = await ctx.ai.delivered(evidence, docs.map((e) => e.item))
    await resolveDone(ctx, check.delivered_ids, docs, by)
  }
  if (mightBeRepeatAsk(body)) {
    const context = await ctx.store.contextBefore(ctx.clientId, m.message_timestamp, CLIENT_CONTEXT)
    const found = await ctx.ai.client(msg, context, ctx.open.map((e) => e.item))
    if (found.repeat_ask) {
      await insertItem(
        ctx,
        { client_id: ctx.clientId, conversation_id: m.conversation_id, source_message_id: m.message_id, kind: 'repeat_ask', item: found.repeat_ask.item, due_at: null },
        atMs,
      )
    }
  }
  // "Will send it by Friday": the WhatsApp reminders wait until then.
  await recordEtas(ctx, m, msg, body, atMs)
}

/**
 * Moves the due date of open document requests to the ETA a client or team message gives (19:00 IST that day, a
 * Sunday moves to Monday). The latest stated ETA wins, earlier or later. The nudges job (lib/touches/nudge-plan.ts)
 * holds its WhatsApp reminders until that time, and the Teams chase cycle restarts from it (store.extend).
 */
async function recordEtas(ctx: ScanCtx, m: NewMessage, msg: ScanMessage, body: string, atMs: number): Promise<void> {
  if (!mightGiveEta(body)) return
  // Requests asked in this same message count too ("please share the statement by Monday").
  const docs = ctx.open.filter((e) => e.item.kind === 'document' && e.sourceMs <= atMs)
  if (!docs.length) return
  const context = await ctx.store.contextBefore(ctx.clientId, m.message_timestamp, CLIENT_CONTEXT)
  const found = await ctx.ai.eta(msg, context, docs.map((e) => e.item), istDate(m.message_timestamp))
  const byId = new Map(docs.map((e) => [e.item.id, e]))
  for (const eta of found.etas) {
    const entry = byId.get(eta.id)
    if (!entry) continue // the model may only date the items it was shown
    const due = resolveDue(eta.due_date, null, m.message_timestamp)
    // resolveDue falls back to 2 business days when the day's 19:00 IST has already passed ("will send today" at
    // 20:00): that is not what the client said, so no date is set. Only a Sunday may move (to Monday).
    if (istDate(due) !== eta.due_date && isBusinessDay(eta.due_date)) continue
    if (ms(due) - atMs > MAX_ETA_DAYS * 86_400_000) continue // a far-off date would silence reminders for too long
    if (entry.dueAt && ms(entry.dueAt) === ms(due)) continue
    await ctx.store.extend(eta.id, due)
    entry.dueAt = due
    ctx.scan.etas = (ctx.scan.etas ?? 0) + 1
    ctx.result.written++
  }
}

async function scanUpload(ctx: ScanCtx, u: NewUpload): Promise<void> {
  if (!u.file_name.trim()) return
  // Same rule as the client page (lib/data/documents): a file is the team's when its sender is a team number.
  const teamFile = !isClientFile({ sender_phone: u.sender_phone }, ctx.team)
  const targets = openOf(ctx, teamFile ? 'promise' : 'document', ms(u.uploaded_at))
  if (!targets.length) return
  let evidence: DeliveryEvidence = { kind: 'file', text: u.file_name, at: u.uploaded_at }
  if (teamFile) evidence = await sentAfterPromise(ctx, evidence, targets)
  else {
    // A client file right after our request ("can you share the Tally backup?" then "1234 (2).zip") is read with that
    // request, so a generic name can still deliver it (specs/followups-closing.md).
    const context = await ctx.store.contextBefore(ctx.clientId, u.uploaded_at, CLIENT_CONTEXT)
    const requestId = fileReplyRequest(context, targets.map(closeEntry))
    if (requestId) evidence.context = confirmationContext(context, requestId)
  }
  const check = await ctx.ai.delivered(evidence, targets.map((e) => e.item))
  await resolveDone(ctx, check.delivered_ids, targets, { at: u.uploaded_at, resolved_upload_id: u.upload_id })
}

/** Our message or file with the chat from the promise on, when an open promise was made just before it (promiseContext). */
async function sentAfterPromise(ctx: ScanCtx, evidence: DeliveryEvidence, promises: OpenEntry[]): Promise<DeliveryEvidence> {
  const context = promiseContext(await ctx.store.contextBefore(ctx.clientId, evidence.at, CLIENT_CONTEXT), promises.map((e) => ({ ...closeEntry(e), item: e.item.item })), evidence.text)
  return context ? { ...evidence, from: 'team_sent', context } : evidence
}

function closeEntry(e: OpenEntry): CloseEntry {
  return { id: e.item.id, kind: e.item.kind, conversationId: e.conversationId, sourceMessageId: e.sourceMessageId, sourceMs: e.sourceMs }
}

/**
 * A client's confirmation ("Done", "Sent", "Shared already", "Email sent", "Received, thanks"): closes the open
 * documents (and promises) it refers to, by the rule (one document, bare confirmation) or by the model with the
 * request it answers (./confirm.ts). Returns the ids it looked at, so the plain delivery check skips them.
 */
async function closeOnConfirmation(
  ctx: ScanCtx,
  m: NewMessage,
  body: string,
  atMs: number,
  by: { at: string; resolved_message_id: string },
): Promise<Set<string>> {
  const entries = ctx.open.filter((e) => e.item.kind !== 'repeat_ask' && e.sourceMs < atMs)
  if (!entries.length) return new Set()
  const context = await ctx.store.contextBefore(ctx.clientId, m.message_timestamp, CLIENT_CONTEXT)
  const plan = planConfirmation({ body, conversationId: m.conversation_id, atMs, entries: entries.map(closeEntry), context })
  if (plan.path === 'none') return new Set()
  const targets = entries.filter((e) => plan.ids.includes(e.item.id))
  let ids = plan.ids
  if (plan.path === 'ai') {
    const evidence: DeliveryEvidence = { kind: 'message', text: body, at: m.message_timestamp, from: 'client', context: confirmationContext(context, plan.requestId) }
    ids = (await ctx.ai.delivered(evidence, targets.map((e) => e.item))).delivered_ids
  }
  const n = await resolveDone(ctx, ids, targets, by, CONFIRM_RESOLVED_BY)
  if (n) ctx.scan.confirmed = (ctx.scan.confirmed ?? 0) + n
  return new Set(plan.ids)
}

// ---------------------------------------------------------------- alerts

type Candidate = FollowUpRow & { source_at: string }

type PlannedCard = { kind: 'reminder' | 'escalation'; what: FollowUpCardOutcome['what']; ref: string; route: 'first' | 'senior' }

/** One follow-up's cards; `mark` is recorded once every card is out (or was already sent by another run). */
type Task = { row: Candidate; cards: PlannedCard[]; mark: 'reminded' | 'escalated' }

/**
 * The cards a follow-up needs now (business hours only). Refs carry the alert cycle (the due date's day), so the
 * cards after an extend (new due_at, escalated_at and reminder_count reset) are new claims:
 *   due / missed: n = cycle; chase: n = cycle * 10 + k (k = 1..3); repeat: n = 0.
 */
function planTask(row: Candidate, status: FollowUpRow['status'], nowMs: number, today: string, businessHours: boolean, tz: string): Task | null {
  if (!businessHours) return null // every card waits for 10:00 to 19:00 Mon to Sat; statuses are already updated
  const cycle = followUpCycle(row.due_at)
  if (row.kind === 'promise') {
    if (status === 'missed') {
      if (row.escalated_at) return null
      return { row, mark: 'escalated', cards: [{ kind: 'escalation', what: 'missed', ref: followUpRef(row.id, 'missed', cycle), route: 'senior' }] }
    }
    if (status === 'open' && row.due_at && ms(row.due_at) >= nowMs && istDate(row.due_at) === today && row.reminder_count === 0) {
      return { row, mark: 'reminded', cards: [{ kind: 'reminder', what: 'due', ref: followUpRef(row.id, 'due', cycle), route: 'first' }] }
    }
    return null
  }
  if (row.kind === 'document') {
    if (status !== 'open' || !row.due_at || ms(row.due_at) > nowMs) return null
    const rested =
      !row.last_reminded_at || businessMinutesBetween(new Date(row.last_reminded_at), new Date(nowMs), tz) >= CHASE_EVERY_BUSINESS_MINUTES
    if (!rested) return null
    if (row.reminder_count >= MAX_CHASES) {
      if (row.escalated_at) return null
      return { row, mark: 'escalated', cards: [{ kind: 'escalation', what: 'missed', ref: followUpRef(row.id, 'missed', cycle), route: 'senior' }] }
    }
    // k is 1-based: the card shows "reminder k".
    const ref = followUpRef(row.id, 'chase', cycle * 10 + row.reminder_count + 1)
    return { row, mark: 'reminded', cards: [{ kind: 'reminder', what: 'chase', ref, route: 'first' }] }
  }
  // repeat_ask: the senior's escalation and the interns' reminder together (one card when nobody but the senior is reached).
  if (status !== 'open' || row.escalated_at) return null
  const ref = followUpRef(row.id, 'repeat')
  return {
    row,
    mark: 'escalated',
    cards: [
      { kind: 'escalation', what: 'repeat', ref, route: 'senior' },
      { kind: 'reminder', what: 'repeat', ref, route: 'first' },
    ],
  }
}

/** From the nudges ledger. Empty when reminders are off: nobody is asked then, so every chase card is needed. */
async function approvalAsks(): Promise<Map<string, string>> {
  const mode = nudgesMode()
  if (mode === 'off') return new Map()
  const { ledger, readable } = await supabaseNudgeStore().ledger()
  // The nudges job asks nobody while its ledger is damaged.
  if (!readable) throw new Error('settings nudges_sent could not be read whole')
  return lastCardAsk(ledger, mode)
}

/**
 * Drops the chase cards of documents the team was asked about in a reminder approval card within the usual rest between
 * two chases, so nobody gets both (specs/followup-approval.md). Nothing is recorded: once those cards stop, the chase
 * goes out. When the asks cannot be read every chase goes out: a second card is better than a document nobody hears about.
 */
async function withoutAskedChases(tasks: Task[], deps: FollowUpsDeps, nowMs: number, tz: string, notes: string[]): Promise<{ tasks: Task[]; asked: string[] }> {
  const isChase = (t: Task) => t.cards.some((c) => c.what === 'chase')
  if (!tasks.some(isChase)) return { tasks, asked: [] }
  let asks: Map<string, string>
  try {
    asks = await (deps.approvalAsks ?? approvalAsks)()
  } catch (e) {
    notes.push(`Reminder approvals could not be read, chase cards go out as usual: ${message(e)}`)
    return { tasks, asked: [] }
  }
  const asked = tasks.filter((t) => {
    const at = asks.get(t.row.id)
    return isChase(t) && at !== undefined && businessMinutesBetween(new Date(at), new Date(nowMs), tz) < CHASE_EVERY_BUSINESS_MINUTES
  })
  return { tasks: tasks.filter((t) => !asked.includes(t)), asked: asked.map((t) => t.row.id) }
}

async function runAlerts(
  o: { write: boolean; now: Date },
  deps: FollowUpsDeps,
  store: FollowUpStore,
  result: JobResult,
  notes: string[],
  overAlertBudget: () => boolean,
): Promise<{ alerts: Record<string, unknown> }> {
  const tz = deps.timezone ?? appTimezone()
  const nowMs = o.now.getTime()
  const nowIso = o.now.toISOString()
  const today = istDate(nowIso)
  // End of the IST calendar day, so a promise due tonight after 19:00 still gets its reminder today.
  const dueBefore = new Date(`${today}T23:59:59.999+05:30`).toISOString()
  const businessHours = inBusinessHours(o.now, tz)

  const candidates = await store.alertCandidates(dueBefore)
  result.processed += candidates.length
  const missed: string[] = []
  const history: string[] = []
  const planned: Task[] = []
  for (const row of candidates) {
    let status = row.status
    if (row.kind === 'promise' && status === 'open' && row.due_at && ms(row.due_at) < nowMs) {
      if (o.write) {
        try {
          // resolved_by 'ai' records who set it; a missed promise can still be marked done or extended later.
          await store.resolve(row.id, { status: 'missed', resolved_by: 'ai', at: nowIso })
          result.written++
        } catch (e) {
          if (isTableMissing(e)) throw e
          result.errors.push(`mark missed ${row.id}: ${message(e)}`)
          continue
        }
      }
      missed.push(row.id)
      status = 'missed'
    }
    if (ms(row.created_at) - ms(row.source_at) > HISTORY_MS) {
      history.push(row.id)
      // Never alerted: escalated_at (with no card) takes it out of later alertCandidates reads.
      if (o.write && !row.escalated_at) {
        try {
          await store.markEscalated(row.id, nowIso)
          result.written++
        } catch (e) {
          if (isTableMissing(e)) throw e
          result.errors.push(`mark history ${row.id}: ${message(e)}`)
        }
      }
      continue
    }
    const task = planTask(row, status, nowMs, today, businessHours, tz)
    if (task) planned.push(task)
  }
  const { tasks, asked } = await withoutAskedChases(planned, deps, nowMs, tz, notes)

  const summary: Record<string, unknown> = { candidates: candidates.length, missed, history: history.length, businessHours, askedInApproval: asked }
  if (!tasks.length) return { alerts: { ...summary, cards: [] } }

  const teamsStore = deps.teamsStore ?? supabaseTeamsStore()
  const routes = await loadRoutes({ store: teamsStore, resolveUser: deps.resolveUser ?? appUserForCards })
  for (const s of routes.skipped) notes.push(`Teams 1:1 chat skipped: ${s}`)
  if (!routes.any) {
    notes.push(NO_CHANNELS_NOTE)
    return { alerts: { ...summary, cards: [], waiting: tasks.length } }
  }
  const connector = 'connector' in deps ? (deps.connector ?? null) : defaultConnector()
  if (o.write && !connector) {
    notes.push(NO_CONNECTOR_NOTE)
    return { alerts: { ...summary, cards: [], waiting: tasks.length } }
  }

  const views = new Map((await (deps.views ?? followUpViews)(tasks.map((t) => t.row.id))).map((v) => [v.id, v]))
  const site = deps.siteUrl ?? defaultSiteUrl()

  // Routing, as in teams-notify: interns first, the senior accountant for what was missed, else the escalation chats
  // with one error line per accountant who has not opened Shadow yet.
  const unlinked = new Map<string, { name: string; count: number }>()
  const unroutable: string[] = []
  const route = (p: PlannedCard, v: FollowUpView): { targets: DeliveryTarget[]; team: boolean } | 'held' => {
    const senior = routes.accountant(v.vaId)
    const own = p.route === 'first' ? routes.firstLine(v.clientId, v.vaId) : senior ? [senior] : []
    if (p.route === 'first' && routes.internsUnknown(v.clientId)) return 'held' // may be an intern's card: not to the senior yet
    if (own.length) return { targets: own, team: true }
    // A role lookup failed: the missing route may be this accountant's own chat. Wait for the next run (no claim).
    if (v.vaId && routes.lookupFailed) return 'held'
    const key = v.vaId ?? `(no accountant) ${v.clientName}`
    const entry = unlinked.get(key) ?? { name: v.vaId ? `${v.vaName ?? v.vaId} (${v.vaId})` : `no accountant for ${v.clientName}`, count: 0 }
    entry.count++
    unlinked.set(key, entry)
    return { targets: routes.escalations(), team: false }
  }

  // One card per client and person (specs/teams-cards-less-noise.md): everything this run has to tell the same chats about
  // the same client is grouped. Each item keeps its own claim, so nothing is told twice and a failed card is retried whole.
  type GroupItem = { task: Task; card: PlannedCard; view: FollowUpView; outcome: FollowUpCardOutcome }
  type Group = { clientId: string; clientName: string; targets: DeliveryTarget[]; team: boolean; items: GroupItem[] }
  const cards: FollowUpCardOutcome[] = []
  const groups = new Map<string, Group>()
  /** Tasks with a card that did not go out: not marked reminded / escalated, so the next run tries again. */
  const incomplete = new Set<Task>()
  for (const t of tasks) {
    const v = views.get(t.row.id)
    if (!v) {
      result.errors.push(`follow-up ${t.row.id}: not found for its card`)
      incomplete.add(t)
      continue
    }
    // With no intern in Teams both cards of a repeat ask would reach the same person: the escalation alone is enough.
    const cardsToSend = routes.interns(v.clientId).length || routes.internsUnknown(v.clientId) ? t.cards : t.cards.filter((c) => t.cards.length === 1 || c.route === 'senior')
    for (const p of cardsToSend) {
      const to = route(p, v)
      if (to === 'held') {
        incomplete.add(t)
        continue
      }
      const { targets, team } = to
      if (!targets.length) {
        unroutable.push(`${p.kind} ${p.ref} (${v.clientName})`)
        incomplete.add(t)
        continue
      }
      const outcome: FollowUpCardOutcome = {
        kind: p.kind,
        what: p.what,
        ref: p.ref,
        followUpId: t.row.id,
        client: v.clientName,
        channel: targets.map((x) => x.name ?? x.id).join(', '),
        status: 'would_send',
      }
      cards.push(outcome)
      const key = JSON.stringify([v.clientId, ...targets.map((x) => x.id)])
      const group = groups.get(key) ?? { clientId: v.clientId, clientName: v.clientName, targets, team, items: [] }
      group.items.push({ task: t, card: p, view: v, outcome })
      groups.set(key, group)
    }
  }

  let attempts = 0
  let deferred = 0
  let budgetDeferred = 0
  for (const g of groups.values()) {
    const settle = (status: FollowUpCardOutcome['status']) => {
      for (const i of g.items) {
        i.outcome.status = status
        if (status !== 'sent' && status !== 'already_sent') incomplete.add(i.task)
      }
    }
    if (attempts >= MAX_SENDS_PER_RUN) {
      deferred++
      settle('deferred')
      continue
    }
    if (!o.write) {
      attempts++
      continue
    }
    if (overAlertBudget()) {
      budgetDeferred++
      settle('deferred')
      continue
    }
    const status = await sendToTargets(
      {
        claims: g.items.map((i) => ({ kind: i.card.kind, ref: i.card.ref })),
        clientId: g.clientId,
        label: g.clientName,
        targets: g.targets,
        card: (claimed) => {
          const items = g.items.filter((i) => claimed.includes(i.card.ref))
          if (items.length > 1) return followUpGroupCard(items.map((i) => ({ view: i.view, what: i.card.what, ref: i.card.ref })), { siteUrl: site, now: o.now })
          // kind must equal the teams_notifications kind claimed (the card buttons record clicks on that row).
          // To the client's own team: Open in Shadow only. A fallback to the Admins keeps the buttons.
          const { card, view } = items[0]
          return followUpCard(view, { siteUrl: site, what: card.what, ref: card.ref, kind: card.kind, readOnly: g.team })
        },
      },
      teamsStore,
      connector!,
      result.errors,
      () => attempts++,
    )
    settle(status)
    if (status === 'sent') result.written++
  }
  for (const t of o.write ? tasks : []) {
    if (incomplete.has(t)) continue
    try {
      if (t.mark === 'reminded') await store.markReminded(t.row.id, nowIso)
      else await store.markEscalated(t.row.id, nowIso)
    } catch (e) {
      result.errors.push(`mark ${t.mark} ${t.row.id}: ${message(e)}`)
    }
  }

  for (const [, u] of unlinked) {
    result.errors.push(`Accountant ${u.name} has not opened Shadow in Teams: ${u.count} follow-up(s) sent to the escalation chats instead.`)
  }
  if (unroutable.length) {
    result.errors.push(`Nowhere to send in Teams (the person must open the Shadow chat once): ${unroutable.join('; ')}`)
  }
  if (budgetDeferred) notes.push(`Alerts stopped at the time budget: ${budgetDeferred} card(s) wait for the next run.`)
  return {
    alerts: {
      ...summary,
      cardsToSend: groups.size,
      cards,
      ...(deferred ? { deferred } : {}),
      ...(budgetDeferred ? { stoppedAtBudget: budgetDeferred } : {}),
    },
  }
}
