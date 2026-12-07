import 'server-only'
import type { JobResult } from '@/lib/jobs/guard'
import {
  claimEscalation,
  claimNudge,
  nudgesWithoutShadow,
  pruneNudgeLedger,
  recordEscalation,
  recordNudge,
  type NudgeOutcome,
} from './nudge-ledger'
import { phraseItems, type ModelPhraser } from './nudge-phrase'
import { MAX_NUDGES_PER_ITEM, mentionsItem, planNudges, type NudgeItem, type NudgeLedger, type NudgeSkip, type PlannedNudge } from './nudge-plan'
import { supabaseNudgeStore, type NudgeStore, type StoredNudgeLedger } from './nudge-store'
import { GENERIC_PHRASE, nudgeText } from './nudge-text'
import { periskopeSender, sendPhoneFromEnv, teamsShadowSender, type TouchSender } from './sender'
import { supabaseTouchesStore, type TouchClient, type TouchesStore } from './store'
import { MAX_SENDS_PER_RUN, type TouchMessage, type TouchMode } from './types'

// The nudges job (cron every 5 minutes): a polite WhatsApp reminder in the client's main group when the client has
// not responded 24 hours after our team asked for (or chased) a document (follow_ups kind 'document', still open). At
// most 2 per item, 24 hours apart, then a Teams alert to the client's interns and senior. Same groups as touches (settings touches_enabled),
// from touches_enabled.nudgesFrom (missing: nudges are off). Sends only in write mode with NUDGES_MODE shadow or live.
// Claims in settings 'nudges_sent' (compare-and-swap) BEFORE sending; a claimed nudge is never sent again.
// details never hold phone numbers or client message text. Plan: specs/pilot-changes-2026-12-03.md part 4.

export const JOB = 'nudges'
/** No new claim starts after this long into the run (real clock), as in the touches job. */
export const CLAIM_BUDGET_MS = 40_000
/** Messages are read from the client's oldest open ask, at most this far back. */
export const NUDGE_READ_WINDOW_MS = 14 * 24 * 60 * 60_000
const RECORD_ATTEMPTS = 3

/** NUDGES_MODE, read at call time. Only 'shadow' and 'live' count; anything else (or unset) is 'off'. */
export function nudgesMode(value: string | undefined = process.env.NUDGES_MODE): TouchMode {
  const v = value?.trim().toLowerCase()
  return v === 'shadow' || v === 'live' ? v : 'off'
}

/** The Teams note in shadow mode: the reminder the client would get. */
export function nudgeShadowNote(clientName: string, n: number, text: string): string {
  return `Trial (not sent to the client). Shadow would send ${clientName} reminder ${n} of ${MAX_NUDGES_PER_ITEM}: "${text}"`
}

/** The Teams alert to the interns and senior when 2 reminders got no response. */
export function escalationText(clientName: string, phrase: string, mode: TouchMode): string {
  const alert = `${clientName} has not responded to ${MAX_NUDGES_PER_ITEM} reminders on ${phrase}. Please follow up with the client directly.`
  return mode === 'live' ? `Reminder alert: ${alert}` : `Trial (nothing was sent to the client). Shadow would alert you: ${alert}`
}

export type NudgesJobDeps = {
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
  planned: { followUpIds: string[]; n: number; text: string }[]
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
    if (!enabled || enabled.clientIds.length === 0) {
      notes.push(enabled ? 'touches_enabled lists no clients: nothing to do' : 'settings touches_enabled is missing or unreadable: no client is enabled')
      return result
    }
    if (!enabled.nudgesFrom) {
      notes.push('touches_enabled has no nudgesFrom: nudges are off')
      return result
    }
    startAt = enabled.nudgesFrom
    clients = await touches.clients(enabled.clientIds)
    const found = new Set(clients.map((c) => c.clientId))
    for (const id of enabled.clientIds) if (!found.has(id)) notes.push(`client ${id} in touches_enabled was not found`)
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
  const plan = planNudges({ now, startAt, items: usable, messages, ledger: planLedger })

  const toWord = [
    ...plan.planned.flatMap((p) => p.items.map((x) => ({ id: x.followUpId, item: x.item }))),
    ...plan.escalate.map((e) => ({ id: e.followUpId, item: e.item })),
  ]
  const phrases = await phraseItems(toWord, useModel ? { phraser: deps.phraser } : { phraser: async () => [] })
  const phraseOf = (id: string) => phrases.get(id) ?? GENERIC_PHRASE

  const details = new Map<string, ClientDetail>()
  for (const c of clients) {
    const d: ClientDetail = {
      clientId: c.clientId,
      clientName: c.clientName,
      openItems: items.filter((it) => it.clientId === c.clientId).length,
      planned: [],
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
  const jobs: { p: PlannedNudge; client: TouchClient; detail: ClientDetail; n: number; text: string }[] = []
  for (const p of plan.planned) {
    const client = byId.get(p.clientId)
    const detail = details.get(p.clientId)
    if (!client || !detail) continue
    const n = Math.max(...p.items.map((x) => x.n))
    const text = nudgeText(
      p.items.map((x) => phraseOf(x.followUpId)),
      n,
    )
    detail.planned.push({ followUpIds: p.items.map((x) => x.followUpId), n, text })
    jobs.push({ p, client, detail, n, text })
  }
  summary.planned = jobs.length
  summary.toEscalate = plan.escalate.length
  setDetails()
  if (!sending || (jobs.length === 0 && plan.escalate.length === 0)) return result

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
  const skipAll = (detail: ClientDetail, ids: string[], reason: string) => {
    for (const followUpId of ids) detail.skipped.push({ followUpId, reason })
  }
  const base = () => (mode === 'live' ? nudgesWithoutShadow(state.ledger) : state.ledger)

  // Nudges: the longest waiting first.
  jobs.sort((a, b) => time(a.p.since) - time(b.p.since))
  for (const j of jobs) {
    const ids = j.p.items.map((x) => x.followUpId)
    if (claims >= MAX_SENDS_PER_RUN) {
      skipAll(j.detail, ids, 'run limit')
      continue
    }
    if (clock() - startedMs > CLAIM_BUDGET_MS) {
      skipAll(j.detail, ids, 'run time limit')
      continue
    }
    let officeNumber: string | null = null
    if (mode === 'live') {
      if (!j.client.whatsappGroupId) {
        skipAll(j.detail, ids, 'no WhatsApp group id')
        continue
      }
      try {
        officeNumber = sendPhone ?? (await touches.officeNumber(j.client.vaId))
      } catch (e) {
        result.errors.push(`office number for ${j.client.clientName}: ${message(e)}`)
        continue
      }
      if (!officeNumber) {
        skipAll(j.detail, ids, 'no office number for the accountant')
        continue
      }
    }

    // Last check just before claiming (the wording call can take seconds): the client wrote, or the team chased one
    // of the items itself, since the plan was made. Then no reminder goes out.
    try {
      const sinceMs = time(j.p.since)
      const fresh = (await touches.messages([j.client.clientId], j.p.since)).filter((m) => time(m.at) > sinceMs)
      if (fresh.some((m) => m.from === 'client')) {
        skipAll(j.detail, ids, 'client replied just now')
        continue
      }
      if (fresh.some((m) => m.from === 'team' && j.p.items.some((x) => mentionsItem(m.body, x.item)))) {
        skipAll(j.detail, ids, 'team chased it just now')
        continue
      }
    } catch (e) {
      result.errors.push(`re-check before the nudge for ${j.client.clientName}: ${message(e)}`)
      continue
    }

    const keys = j.p.items.map((x) => ({ followUpId: x.followUpId, n: x.n }))
    let saved: StoredNudgeLedger | null
    try {
      saved = await store.saveLedger(pruneNudgeLedger(claimNudge(base(), j.client.clientId, keys, j.text, now, mode), now), state)
    } catch (e) {
      result.errors.push(`claim the nudge for ${j.client.clientName}: ${message(e)}`)
      break
    }
    if (!saved) {
      lostRace = true
      notes.push('another run changed settings nudges_sent first: stopped this run before sending')
      break
    }
    state = saved
    claims++

    let outcome: NudgeOutcome
    try {
      outcome = await sender.send({
        clientId: j.client.clientId,
        clientName: j.client.clientName,
        vaId: j.client.vaId,
        groupId: j.client.whatsappGroupId ?? '',
        officeNumber,
        text: j.text,
        clientText: '',
        shadowText: nudgeShadowNote(j.client.clientName, j.n, j.text),
      })
    } catch (e) {
      outcome = { status: 'failed', error: message(e) }
      result.errors.push(`nudge for ${j.client.clientName}: ${outcome.error}`)
    }
    if (outcome.status !== 'failed') result.written++
    j.detail.sent.push({ followUpIds: ids, n: j.n, ...outcome })

    // Record. The claim stays even if this fails, so the nudge is never sent twice.
    try {
      state = await saveOutcome(
        store,
        state,
        (l) => recordNudge(l, keys, outcome),
        (l) => keys.every((k) => l.items[k.followUpId]?.nudges.some((x) => x.n === k.n)),
      )
    } catch (e) {
      result.errors.push(`record the nudge for ${j.client.clientName}: ${message(e)}`)
      break
    }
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
