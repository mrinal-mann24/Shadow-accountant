import 'server-only'
import { randomUUID } from 'node:crypto'
import type { JobResult } from '@/lib/jobs/guard'
import { nudgeClientIds } from './ledger'
import {
  approvalOver,
  askApproval,
  closeApproval,
  finishApprovedNudge,
  latestApproval,
  sendUnconfirmed,
  setApprovalCards,
  startApprovedNudge,
  type ApprovalCard,
  type NotSentReason,
  type NudgeApproval,
} from './nudge-approval'
import {
  claimEscalation,
  nudgesWithoutShadow,
  pruneNudgeLedger,
  recordEscalation,
  type NudgeOutcome,
} from './nudge-ledger'
import { phraseItems, type ModelPhraser } from './nudge-phrase'
import { istDay, MAX_NUDGES_PER_ITEM, mentionsItem, planNudges, type NudgeItem, type NudgeLedger, type NudgeSkip, type PlannedNudge } from './nudge-plan'
import { supabaseNudgeStore, type NudgeStore, type StoredNudgeLedger } from './nudge-store'
import { GENERIC_PHRASE, nudgeText } from './nudge-text'
import { nudgesMode } from './reminder-check'
import { periskopeSender, sendPhoneFromEnv, teamsShadowSender, type TouchSender } from './sender'
import { supabaseTouchesStore, type TouchClient, type TouchesStore } from './store'
import { MAX_SENDS_PER_RUN, type TouchMessage, type TouchMode } from './types'

// The nudges job (cron every 5 minutes): a polite WhatsApp reminder in the client's main group when the client has
// not responded 24 hours after our team asked for (or chased) a document (follow_ups kind 'document', still open). At
// most 2 per item, 24 hours apart, then a Teams alert to the client's interns and senior.
// Nothing goes out without a person's approval of that exact text (22 Dec 2026, specs/followup-approval.md). A due
// reminder is first asked about (a waiting approval and its Teams cards); the click only records the answer, and a
// later run sends the approved text after checking again. This job is the only sender, and startApprovedNudge its only
// claim. Shadow mode does the same, but its "send" is a trial note in Teams.
// Same groups as touches (settings touches_enabled, optionally fewer: nudgesClientIds), from nudgesFrom (missing: nudges
// are off). Sends only in write mode with NUDGES_MODE shadow or live. Claims in settings 'nudges_sent' (compare-and-
// swap) BEFORE sending; a claimed nudge is never sent again. details never hold phone numbers or client message text.

export const JOB = 'nudges'
/** No new claim starts after this long into the run (real clock), as in the touches job. */
export const CLAIM_BUDGET_MS = 40_000
/** Messages are read from the client's oldest open ask, at most this far back. */
export const NUDGE_READ_WINDOW_MS = 14 * 24 * 60 * 60_000
const RECORD_ATTEMPTS = 3

// NUDGES_MODE lives in reminder-check.ts, so the "can Shadow remind?" check reads the same switch as this job.
export { nudgesMode }

/** The Teams note in shadow mode: the reminder the client would get. */
export function nudgeShadowNote(clientName: string, n: number, text: string): string {
  return `Trial (not sent to the client). Shadow would send ${clientName} reminder ${n} of ${MAX_NUDGES_PER_ITEM}: "${text}"`
}

/** The Teams alert to the interns and senior when 2 reminders got no response. */
export function escalationText(clientName: string, phrase: string, mode: TouchMode): string {
  const alert = `${clientName} has not responded to ${MAX_NUDGES_PER_ITEM} reminders on ${phrase}. Please follow up with the client directly.`
  return mode === 'live' ? `Reminder alert: ${alert}` : `Trial (nothing was sent to the client). Shadow would alert you: ${alert}`
}

/** An approval as the Teams card shows it. */
export type ApprovalView = { id: string; clientName: string; vaId: string | null; approval: NudgeApproval }

/** Posts and updates the approval cards in the client's senior's and interns' Teams chats. */
export interface ApprovalCards {
  /** A run-level problem that would fail every card, or null. */
  check(): string | null
  /** Posts a copy to each person. No cards when nobody is reachable. `errors`: the copies that failed. */
  post(v: ApprovalView): Promise<{ cards: ApprovalCard[]; errors: string[] }>
  /** Shows the approval's current state on every posted copy. Returns the copies that failed. */
  update(v: ApprovalView): Promise<string[]>
}

export type NudgesJobDeps = {
  /** Missing: no one can be asked, so no new reminder starts (fail closed). */
  cards?: ApprovalCards
  touches?: TouchesStore
  store?: NudgeStore
  /** Item wording. Default: the model (OPENROUTER_MODEL_A). A dry run uses the items' own wording unless phrase is set. */
  phraser?: ModelPhraser
  senders?: { shadow?: TouchSender; live?: TouchSender }
  /** Teams alert to the senior and interns. Default: the Teams shadow sender. */
  alerter?: TouchSender
  clock?: () => number
}

type SentView = { followUpIds: string[]; n: number; status: 'sent' | 'shadow' | 'failed'; providerId?: string; error?: string }
type ClientDetail = {
  clientId: string
  clientName: string
  openItems: number
  /** Reminders a person is asked to approve in this run. */
  planned: { followUpIds: string[]; n: number; text: string }[]
  /** Approvals that ended without a message in this run. */
  closed: { followUpIds: string[]; reason: NotSentReason }[]
  asked: { followUpIds: string[]; approvalId: string }[]
  sent: SentView[]
  escalated: SentView[]
  skipped: NudgeSkip[]
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function time(iso: string): number {
  const t = Date.parse(iso)
  return Number.isNaN(t) ? NaN : t
}

/** Why an approval for this item must not be sent any more, from the planner's skip reason. Null: still due. */
function stopReason(skip: string | undefined): NotSentReason | null {
  switch (skip) {
    case undefined:
    case 'item limit, next day':
    case 'too old': // Asked on its last day: the answer still counts until office close.
      return null
    case 'client replied':
      return 'client_replied'
    case 'team chased it':
    case 'team confirmed received':
      return 'team_chased'
    case 'already nudged today':
      return 'already_messaged'
    default:
      return 'no_longer_due'
  }
}

export async function runNudgesJob(
  /** phrase: let a dry run call the model for the wording too (still sends nothing). sendPhone: raw PERISKOPE_SEND_PHONE. */
  o: { write: boolean; now: Date; mode?: TouchMode; phrase?: boolean; sendPhone?: string },
  deps: NudgesJobDeps = {},
): Promise<JobResult> {
  const clock = deps.clock ?? Date.now
  const startedMs = clock()
  const mode = o.mode ?? nudgesMode()
  const sending = o.write && mode !== 'off'
  const useModel = sending || o.phrase === true
  const result: JobResult = { job: JOB, dryRun: !sending, processed: 0, written: 0, errors: [] }
  const notes: string[] = []
  const warnings: string[] = []
  const summary: Record<string, unknown> = { mode, sending, wording: useModel ? 'model' : "items' own wording" }
  const perClient: ClientDetail[] = []
  const setDetails = () => {
    result.details = { ...summary, notes, warnings, clients: perClient }
  }
  setDetails()

  const touches = deps.touches ?? supabaseTouchesStore()
  const store = deps.store ?? supabaseNudgeStore()
  const now = o.now
  const nowMs = now.getTime()

  let startAt: string
  let clients: TouchClient[]
  let items: NudgeItem[]
  let stored: StoredNudgeLedger
  const messages: TouchMessage[] = []
  const unread = new Set<string>()
  try {
    const enabled = await touches.enabled()
    const enabledIds = enabled ? nudgeClientIds(enabled) : []
    if (!enabled || enabledIds.length === 0) {
      notes.push(enabled ? 'touches_enabled lists no clients for nudges: nothing to do' : 'settings touches_enabled is missing or unreadable: no client is enabled')
      return result
    }
    if (!enabled.nudgesFrom) {
      notes.push('touches_enabled has no nudgesFrom: nudges are off')
      return result
    }
    startAt = enabled.nudgesFrom
    clients = await touches.clients(enabledIds)
    const found = new Set(clients.map((c) => c.clientId))
    for (const id of enabledIds) if (!found.has(id)) notes.push(`client ${id} in touches_enabled was not found`)
    ;[items, stored] = await Promise.all([store.items(clients.map((c) => c.clientId)), store.ledger()])
    items = items.filter((it) => found.has(it.clientId))

    // Each group's messages from its oldest open ask (not before nudgesFrom, at most NUDGE_READ_WINDOW_MS back).
    const floor = Math.max(time(startAt), nowMs - NUDGE_READ_WINDOW_MS)
    for (const c of clients) {
      const asks = items.filter((it) => it.clientId === c.clientId).map((it) => time(it.askedAt)).filter((t) => !Number.isNaN(t))
      if (asks.length === 0) continue
      const since = new Date(Math.max(floor, Math.min(...asks))).toISOString()
      let truncated = false
      const got = await touches.messages([c.clientId], since, { warn: () => (truncated = true) })
      if (truncated) {
        // A client reply could be among the rows left out: safer to send nothing to this group this run.
        warnings.push(`${c.clientName}: too many messages to read in full, no nudge or alert this run`)
        unread.add(c.clientId)
        continue
      }
      messages.push(...got)
    }
  } catch (e) {
    result.errors.push(message(e))
    result.fatal = true
    return result
  }
  summary.nudgesFrom = startAt
  summary.openItems = items.length
  result.processed = clients.length

  const usable = items.filter((it) => !unread.has(it.clientId))
  // Live mode ignores what was only posted to Teams during the trial: counting starts again from the first real nudge.
  const planLedger: NudgeLedger = mode === 'live' ? nudgesWithoutShadow(stored.ledger) : stored.ledger
  const askedHold = new Map(
    Object.values(planLedger.approvals ?? {})
      .filter((a) => a.mode === mode && (a.status === 'waiting' || a.status === 'approved') && !approvalOver(a, now))
      .flatMap((a) => a.items.flatMap((x) => (x.holdUntil ? [[x.followUpId, x.holdUntil] as const] : []))),
  )
  const plan = planNudges({ now, startAt, items: usable, messages, ledger: planLedger, askedHold })

  const details = new Map<string, ClientDetail>()
  for (const c of clients) {
    const d: ClientDetail = {
      clientId: c.clientId,
      clientName: c.clientName,
      openItems: items.filter((it) => it.clientId === c.clientId).length,
      planned: [],
      closed: [],
      asked: [],
      sent: [],
      escalated: [],
      skipped: [],
    }
    details.set(c.clientId, d)
    perClient.push(d)
  }
  const clientOf = new Map(items.map((it) => [it.followUpId, it.clientId]))
  for (const s of plan.skipped) details.get(clientOf.get(s.followUpId) ?? '')?.skipped.push(s)

  const byId = new Map(clients.map((c) => [c.clientId, c]))
  const itemText = new Map(items.map((it) => [it.followUpId, it.item]))
  const holdOf = new Map(items.map((it) => [it.followUpId, it.holdUntil]))
  const skipReason = new Map(plan.skipped.map((x) => [x.followUpId, x.reason]))
  const skipAll = (detail: ClientDetail, ids: string[], reason: string) => {
    for (const followUpId of ids) detail.skipped.push({ followUpId, reason })
  }
  const idsOf = (list: { followUpId: string }[]) => list.map((x) => x.followUpId)

  // Open approvals: end the ones whose day is over or whose reminder is no longer due; the approved rest is sent.
  type OpenApproval = { id: string; approval: NudgeApproval; client: TouchClient; detail: ClientDetail }
  const toClose: (OpenApproval & { reason: NotSentReason })[] = []
  const toSend: OpenApproval[] = []
  for (const [id, approval] of Object.entries(planLedger.approvals ?? {})) {
    const client = byId.get(approval.clientId)
    const detail = details.get(approval.clientId)
    if (!client || !detail || approval.mode !== mode) continue
    const open = { id, approval, client, detail }
    if (sendUnconfirmed(approval, now)) {
      warnings.push(`${client.clientName}: nobody knows if the approved reminder went out, please check the group`)
      toClose.push({ ...open, reason: 'unconfirmed' })
    }
    if (approval.status !== 'waiting' && approval.status !== 'approved') continue
    if (approvalOver(approval, now)) {
      toClose.push({ ...open, reason: 'expired' })
      continue
    }
    if (unread.has(client.clientId)) continue
    const reason = approval.items
      .map((x) => (itemText.has(x.followUpId) ? stopReason(skipReason.get(x.followUpId)) : 'follow_up_closed'))
      .find((x) => x !== null)
    if (reason) toClose.push({ ...open, reason })
    else if (approval.status === 'approved') toSend.push(open)
  }

  // Due reminders nobody was asked about today. One question per client per day, whatever its answer.
  const toAsk = plan.planned.filter((p) => {
    const detail = details.get(p.clientId)
    if (!detail) return false
    const last = latestApproval(planLedger, p.clientId, mode)?.approval
    if (!last || istDay(time(last.askedAt)) !== istDay(nowMs)) return true
    skipAll(detail, idsOf(p.items), last.status === 'waiting' || last.status === 'approved' ? `approval ${last.status}` : 'already asked today')
    return false
  })

  const toWord = [
    ...toAsk.flatMap((p) => p.items.map((x) => ({ id: x.followUpId, item: x.item }))),
    ...plan.escalate.map((e) => ({ id: e.followUpId, item: e.item })),
  ]
  const phrases = await phraseItems(toWord, useModel ? { phraser: deps.phraser } : { phraser: async () => [] })
  const phraseOf = (id: string) => phrases.get(id) ?? GENERIC_PHRASE

  const asks: { p: PlannedNudge; client: TouchClient; detail: ClientDetail }[] = []
  for (const p of toAsk) {
    const client = byId.get(p.clientId)
    const detail = details.get(p.clientId)
    if (!client || !detail) continue
    const n = Math.max(...p.items.map((x) => x.n))
    const text = nudgeText(
      p.items.map((x) => phraseOf(x.followUpId)),
      n,
    )
    detail.planned.push({ followUpIds: idsOf(p.items), n, text })
    asks.push({ p, client, detail })
  }
  summary.planned = asks.length
  summary.toSend = toSend.length
  summary.toClose = toClose.length
  summary.toEscalate = plan.escalate.length
  setDetails()
  if (!sending || asks.length + toSend.length + toClose.length + plan.escalate.length === 0) return result

  if (!stored.readable) {
    result.errors.push('settings nudges_sent could not be read whole: nothing is claimed or sent until it is fixed or cleared by hand')
    result.fatal = true
    return result
  }
  const sender = mode === 'live' ? (deps.senders?.live ?? periskopeSender()) : (deps.senders?.shadow ?? teamsShadowSender())
  const alerter = deps.alerter ?? (mode === 'shadow' ? sender : teamsShadowSender())
  const sendPhone = mode === 'live' ? sendPhoneFromEnv(o.sendPhone) : undefined
  const problem = sender.check?.() ?? (sendPhone === 'invalid' ? 'PERISKOPE_SEND_PHONE is not a valid mobile number' : null)
  if (problem) {
    result.errors.push(`${mode}: ${problem}; nothing was claimed or sent`)
    result.fatal = true
    return result
  }

  let state = stored
  let claims = 0
  let lostRace = false
  const base = () => (mode === 'live' ? nudgesWithoutShadow(state.ledger) : state.ledger)
  const cards = deps.cards

  /** Saves one change before anything goes out. False: stop this run (the error or note is recorded). */
  const claim = async (what: string, change: (l: NudgeLedger) => NudgeLedger): Promise<boolean> => {
    try {
      const saved = await store.saveLedger(pruneNudgeLedger(change(base()), now), state)
      if (saved) {
        state = saved
        return true
      }
      lostRace = true
      notes.push(`settings nudges_sent changed meanwhile: stopped this run before it could ${what}`)
    } catch (e) {
      lostRace = true
      result.errors.push(`${what}: ${message(e)}`)
    }
    return false
  }
  /** Shows an approval's stored state on its cards. A card that cannot be updated never fails the run. */
  const refreshCards = async (id: string, client: TouchClient) => {
    const approval = state.ledger.approvals?.[id]
    if (!cards || !approval || approval.cards.length === 0) return
    try {
      const failed = await cards.update({ id, clientName: client.clientName, vaId: client.vaId, approval })
      for (const f of failed) warnings.push(`card update for ${client.clientName}: ${f}`)
    } catch (e) {
      warnings.push(`card update for ${client.clientName}: ${message(e)}`)
    }
  }
  const overLimit = () => (claims >= MAX_SENDS_PER_RUN ? 'run limit' : clock() - startedMs > CLAIM_BUDGET_MS ? 'run time limit' : null)
  /** The office number to send from (null in shadow mode), or why this client cannot be sent to. */
  const sendRoute = async (client: TouchClient): Promise<{ officeNumber: string | null } | { skip: string }> => {
    if (mode !== 'live') return { officeNumber: null }
    if (!client.whatsappGroupId) return { skip: 'no WhatsApp group id' }
    const officeNumber = sendPhone ?? (await touches.officeNumber(client.vaId))
    return officeNumber ? { officeNumber } : { skip: 'no office number for the accountant' }
  }
  /** The client wrote, or the team chased one of the items itself, after `since`: read again just before acting. */
  const answeredSince = async (client: TouchClient, since: string, ids: string[]): Promise<'client_replied' | 'team_chased' | null> => {
    const fresh = (await touches.messages([client.clientId], since)).filter((m) => time(m.at) > time(since))
    if (fresh.some((m) => m.from === 'client')) return 'client_replied'
    return fresh.some((m) => m.from === 'team' && ids.some((id) => mentionsItem(m.body, itemText.get(id) ?? ''))) ? 'team_chased' : null
  }

  /** A document closed, or its date moved, since the start of this run: read again just before sending. */
  const changedSince = async (client: TouchClient, ids: string[]): Promise<'follow_up_closed' | 'no_longer_due' | null> => {
    const fresh = new Map((await store.items([client.clientId])).map((it) => [it.followUpId, it]))
    if (ids.some((id) => !fresh.has(id))) return 'follow_up_closed'
    return ids.some((id) => fresh.get(id)?.holdUntil !== holdOf.get(id)) ? 'no_longer_due' : null
  }

  const endApproval = async (x: OpenApproval, reason: NotSentReason): Promise<void> => {
    if (!(await claim(`end the approval for ${x.client.clientName}`, (l) => closeApproval(l, x.id, reason)))) return
    x.detail.closed.push({ followUpIds: idsOf(x.approval.items), reason })
    await refreshCards(x.id, x.client)
  }

  for (const x of toClose) {
    if (lostRace || overLimit() === 'run time limit') break
    await endApproval(x, x.reason)
  }

  // Approved reminders, the longest approved first.
  toSend.sort((x, y) => time(x.approval.approvedAt ?? '') - time(y.approval.approvedAt ?? ''))
  for (const x of toSend) {
    if (lostRace) break
    const { client, detail } = x
    const ids = idsOf(x.approval.items)
    // Recording an earlier send may have read the ledger again, with newer clicks on this one: the next run looks at it.
    const latest = state.ledger.approvals?.[x.id]
    if (latest?.status !== 'approved' || latest.rev !== x.approval.rev) {
      skipAll(detail, ids, 'answered again meanwhile')
      continue
    }
    const limit = overLimit()
    if (limit) {
      skipAll(detail, ids, limit)
      continue
    }
    let officeNumber: string | null
    try {
      const route = await sendRoute(client)
      if ('skip' in route) {
        warnings.push(`${client.clientName}: the approved reminder cannot be sent, ${route.skip}`)
        skipAll(detail, ids, route.skip)
        continue
      }
      officeNumber = route.officeNumber
      const answered = (await answeredSince(client, x.approval.since, ids)) ?? (await changedSince(client, ids))
      if (answered) {
        await endApproval(x, answered)
        continue
      }
    } catch (e) {
      result.errors.push(`check before the nudge for ${client.clientName}: ${message(e)}`)
      continue
    }

    // A click since the ledger was read (a document marked received) makes this save fail: nothing is sent.
    if (!(await claim(`send the nudge for ${client.clientName}`, (l) => startApprovedNudge(l, x.id, x.approval.rev, mode, now)))) break
    claims++
    const { text } = x.approval
    const n = Math.max(...x.approval.items.map((i) => i.n))
    let outcome: NudgeOutcome
    try {
      outcome = await sender.send({
        clientId: client.clientId,
        clientName: client.clientName,
        vaId: client.vaId,
        groupId: client.whatsappGroupId ?? '',
        officeNumber,
        text,
        clientText: '',
        shadowText: nudgeShadowNote(client.clientName, n, text),
      })
    } catch (e) {
      outcome = { status: 'failed', error: message(e) }
      result.errors.push(`nudge for ${client.clientName}: ${outcome.error}`)
    }
    if (outcome.status !== 'failed') result.written++
    detail.sent.push({ followUpIds: ids, n, ...outcome })

    // Record. The claim stays even if this fails, so the nudge is never sent twice.
    try {
      state = await saveOutcome(
        store,
        state,
        (l) => finishApprovedNudge(l, x.id, outcome),
        (l) => l.approvals?.[x.id]?.status === 'sending',
      )
    } catch (e) {
      result.errors.push(`record the nudge for ${client.clientName}: ${message(e)}`)
      lostRace = true
      break
    }
    await refreshCards(x.id, client)
  }

  // New questions, the longest waiting first. The approval is saved before its cards go out, so a click always finds it.
  const cardProblem = asks.length === 0 ? null : cards ? cards.check() : 'approval cards are not set up'
  if (cardProblem) result.errors.push(`approvals: ${cardProblem}; nobody was asked`)
  asks.sort((x, y) => time(x.p.since) - time(y.p.since))
  for (const { p, client, detail } of cards && !cardProblem ? asks : []) {
    if (lostRace) break
    const ids = idsOf(p.items)
    const limit = overLimit()
    if (limit) {
      skipAll(detail, ids, limit)
      continue
    }
    try {
      // Nobody is asked to approve a message that could not be sent, or that was answered while it was worded.
      const route = await sendRoute(client)
      if ('skip' in route) {
        skipAll(detail, ids, route.skip)
        continue
      }
      const answered = await answeredSince(client, p.since, ids)
      if (answered) {
        skipAll(detail, ids, answered === 'client_replied' ? 'client replied just now' : 'team chased it just now')
        continue
      }
    } catch (e) {
      result.errors.push(`check before asking about ${client.clientName}: ${message(e)}`)
      continue
    }

    const id = randomUUID()
    const items = p.items.map((x) => {
      const holdUntil = holdOf.get(x.followUpId)
      return { followUpId: x.followUpId, n: x.n, phrase: phraseOf(x.followUpId), ...(holdUntil ? { holdUntil } : {}) }
    })
    const asked = await claim(`ask about ${client.clientName}`, (l) => askApproval(l, id, { clientId: client.clientId, mode, items, since: p.since }, now))
    const approval = asked ? state.ledger.approvals?.[id] : undefined
    if (!cards || !approval) break
    claims++
    result.written++
    detail.asked.push({ followUpIds: ids, approvalId: id })

    try {
      const posted = await cards.post({ id, clientName: client.clientName, vaId: client.vaId, approval })
      for (const f of posted.errors) result.errors.push(`approval card for ${client.clientName}: ${f}`)
      if (posted.cards.length === 0) {
        warnings.push(`${client.clientName}: no approval card could be posted, the reminder waits on the client page`)
        continue
      }
      state = await saveOutcome(
        store,
        state,
        (l) => setApprovalCards(l, id, posted.cards),
        (l) => !!l.approvals?.[id],
      )
    } catch (e) {
      result.errors.push(`approval card for ${client.clientName}: ${message(e)}`)
      continue
    }
    // Answered between posting and saving the card ids: the other copies still show the question.
    const latest = state.ledger.approvals?.[id]
    if (latest && (latest.status !== 'waiting' || latest.rev !== approval.rev)) await refreshCards(id, client)
  }

  // Escalations: one Teams alert per item to the client's interns and senior, at any hour.
  if (!lostRace && plan.escalate.length) {
    const alertProblem = alerter.check?.() ?? null
    if (alertProblem) result.errors.push(`escalation: ${alertProblem}; no alert was claimed`)
    else {
      for (const e of plan.escalate) {
        const client = byId.get(e.clientId)
        const detail = details.get(e.clientId)
        if (!client || !detail) continue
        if (claims >= MAX_SENDS_PER_RUN) {
          skipAll(detail, [e.followUpId], 'run limit')
          continue
        }
        if (clock() - startedMs > CLAIM_BUDGET_MS) {
          skipAll(detail, [e.followUpId], 'run time limit')
          continue
        }
        const text = escalationText(client.clientName, phraseOf(e.followUpId), mode)
        let saved: StoredNudgeLedger | null
        try {
          saved = await store.saveLedger(pruneNudgeLedger(claimEscalation(base(), e.clientId, e.followUpId, text, now, mode), now), state)
        } catch (err) {
          result.errors.push(`claim the alert for ${client.clientName}: ${message(err)}`)
          break
        }
        if (!saved) {
          lostRace = true
          notes.push('another run changed settings nudges_sent first: stopped this run before alerting')
          break
        }
        state = saved
        claims++

        let outcome: NudgeOutcome
        try {
          await alerter.send({
            clientId: client.clientId,
            clientName: client.clientName,
            vaId: client.vaId,
            groupId: '',
            officeNumber: null,
            text,
            clientText: '',
            shadowText: text,
          })
          outcome = { status: 'sent' }
          result.written++
        } catch (err) {
          outcome = { status: 'failed', error: message(err) }
          result.errors.push(`alert for ${client.clientName}: ${outcome.error}`)
        }
        detail.escalated.push({ followUpIds: [e.followUpId], n: 0, ...outcome })
        try {
          state = await saveOutcome(
            store,
            state,
            (l) => recordEscalation(l, e.followUpId, outcome),
            (l) => !!l.items[e.followUpId]?.escalation,
          )
        } catch (err) {
          result.errors.push(`record the alert for ${client.clientName}: ${message(err)}`)
          break
        }
      }
    }
  }

  summary.claimed = claims
  summary.lostRace = lostRace
  setDetails()
  return result
}

async function saveOutcome(
  store: NudgeStore,
  state: StoredNudgeLedger,
  apply: (l: NudgeLedger) => NudgeLedger,
  stillClaimed: (l: NudgeLedger) => boolean,
): Promise<StoredNudgeLedger> {
  let current = state
  for (let i = 0; i < RECORD_ATTEMPTS; i++) {
    const saved = await store.saveLedger(apply(current.ledger), current)
    if (saved) return saved
    current = await store.ledger()
    if (!current.readable) throw new Error('settings nudges_sent could not be read whole')
    if (!stillClaimed(current.ledger)) throw new Error('the claim is no longer in the ledger')
  }
  throw new Error(`another run kept changing the ledger (${RECORD_ATTEMPTS} tries)`)
}
