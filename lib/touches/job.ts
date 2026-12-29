import 'server-only'
import type { JobResult } from '@/lib/jobs/guard'
import { classifyMessages, CONTEXT_MAX_AGE_MS, CONTEXT_MESSAGES, type ClassifyItem } from './classify'
import { ruleLabel } from './classify-rules'
import { claimTouch, pruneLedger, recordResult } from './ledger'
import { buildAsks, confirmTouches, entryForOpenAsk, planTouches, type TouchSkip } from './plan'
import { periskopeSender, sendPhoneFromEnv, teamsShadowSender, type TouchSender } from './sender'
import { supabaseTouchesStore, type StoredLedger, type TouchClient, type TouchesStore } from './store'
import {
  LABEL_WINDOW_MS,
  MAX_AGE_MS,
  MAX_SENDS_PER_RUN,
  WAIT_MS,
  type Ledger,
  type PlannedTouch,
  type TouchLabel,
  type TouchMessage,
  type TouchMode,
} from './types'

// The touches job (cron every minute): first touch and holding reply on WhatsApp. Spec: specs/touches-v1.md.
// Reads enabled clients, their main-group messages of the last 24 hours and the ledger; labels the client messages
// that could get a touch now; plans; then, only in write mode with TOUCHES_MODE shadow or live, claims each touch in
// the ledger (compare-and-swap) BEFORE sending, sends, and records the result. A claimed touch is never sent again.
// details never hold phone numbers or client message text.

export const JOB = 'touches'
/**
 * Messages read per run: the last 24 hours. Long enough to see the last human team reply for most open asks, so an
 * ask that began hours ago keeps its ledger entry (plan.ts entryForOpenAsk) and never gets a second first touch.
 */
export const READ_WINDOW_MS = 24 * 60 * 60_000
/** Tries to record a send result when another run wrote the ledger in between. */
const RECORD_ATTEMPTS = 3
/**
 * No new claim starts after this long into the run (real clock), so the last send (Periskope timeout 15 s) and its
 * record finish inside the route's 60 seconds. What is left is planned again on the next run.
 */
export const CLAIM_BUDGET_MS = 40_000

/** TOUCHES_MODE, read at call time. Only 'shadow' and 'live' count; anything else (or unset) is 'off'. */
export function touchesMode(value: string | undefined = process.env.TOUCHES_MODE): TouchMode {
  const v = value?.trim().toLowerCase()
  return v === 'shadow' || v === 'live' ? v : 'off'
}

export type TouchesJobDeps = {
  store?: TouchesStore
  /** Rules + model labeller. Default classifyMessages (never throws). */
  classify?: (items: ClassifyItem[]) => Promise<Map<string, TouchLabel>>
  senders?: { shadow?: TouchSender; live?: TouchSender }
  /** Real clock in ms for the run budget (tests). Default Date.now. */
  clock?: () => number
}

type PlannedView = Pick<PlannedTouch, 'kind' | 'askId' | 'messageId' | 'label' | 'text'>
type SentView = Pick<PlannedTouch, 'kind' | 'askId' | 'messageId'> & {
  status: 'sent' | 'shadow' | 'failed'
  providerId?: string
  error?: string
}
type ClientDetail = {
  clientId: string
  clientName: string
  counts: { client: number; team: number; touch: number; labelled: number }
  planned: PlannedView[]
  sent: SentView[]
  skipped: TouchSkip[]
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function timeOf(m: TouchMessage): number {
  const t = Date.parse(m.at)
  return Number.isNaN(t) ? -Infinity : t
}

function sortByTime(messages: TouchMessage[]): TouchMessage[] {
  return [...messages].sort((a, b) => timeOf(a) - timeOf(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/**
 * The client messages of one group that could get a touch this run, so only these are labelled (each run labels
 * again, so labelling less keeps model calls down): the latest ask while it is open, only the part a touch may still
 * answer (all of it before a first touch; after a sent first touch, what came after it), and only messages that have
 * waited WAIT_MS, are at most MAX_AGE_MS old and not before enabledAt. Older ones stay unlabelled and get no touch.
 * Once one message is due, the ones still waiting are labelled too, so the planner sees a question sent after a file.
 */
export function messagesToLabel(
  messages: TouchMessage[],
  ledger: Ledger,
  now: Date,
  enabledAt: string,
  readFrom?: string,
): TouchMessage[] {
  const ask = buildAsks(messages).at(-1)
  if (!ask || ask.closed) return []
  const entry = entryForOpenAsk({ now, messages, ledger, readFrom }, ask)
  let pool = ask.clientMessages
  if (entry?.first) {
    if (entry.holding) return []
    if (entry.first.status !== 'sent' && entry.first.status !== 'shadow') return []
    const firstAt = Date.parse(entry.first.at)
    if (Number.isNaN(firstAt)) return []
    pool = pool.filter((m) => Date.parse(m.at) > firstAt)
  }
  const enabledAtMs = Date.parse(enabledAt)
  if (Number.isNaN(enabledAtMs)) return []
  const nowMs = now.getTime()
  const inWindow = pool.filter((m) => {
    const at = Date.parse(m.at)
    return !Number.isNaN(at) && at >= enabledAtMs && nowMs - at <= Math.min(MAX_AGE_MS, WAIT_MS + LABEL_WINDOW_MS)
  })
  return inWindow.some((m) => nowMs - Date.parse(m.at) >= WAIT_MS) ? inWindow : []
}

/**
 * ClassifyItems with up to CONTEXT_MESSAGES messages before each one in the group as context: client and human team
 * messages only (our automatic touches would crowd out the real ones), and none older than CONTEXT_MAX_AGE_MS before
 * it. Raw text: classify masks it.
 */
export function classifyItems(groupSorted: TouchMessage[], targets: TouchMessage[]): ClassifyItem[] {
  const index = new Map(groupSorted.map((m, i) => [m.id, i]))
  return targets.map((m) => {
    const i = index.get(m.id) ?? 0
    const at = Date.parse(m.at)
    const recent = (b: TouchMessage) => {
      const t = Date.parse(b.at)
      return Number.isNaN(at) || (!Number.isNaN(t) && at - t <= CONTEXT_MAX_AGE_MS)
    }
    // Who sent each earlier message, so the labeller can tell a client answering our team from a new ask.
    const before = groupSorted
      .slice(0, i)
      .filter((b) => b.from !== 'touch' && recent(b))
      .slice(-CONTEXT_MESSAGES)
      .map((b) => `${b.from === 'client' ? 'Client' : 'Our team'}: ${b.body}`)
    return { id: m.id, body: m.body, messageType: m.messageType, before }
  })
}

export async function runTouchesJob(
  /** sendPhone: the raw PERISKOPE_SEND_PHONE value (read from the env when omitted). */
  o: { write: boolean; now: Date; mode?: TouchMode; classify?: boolean; sendPhone?: string },
  deps: TouchesJobDeps = {},
): Promise<JobResult> {
  const clock = deps.clock ?? Date.now
  const startedMs = clock()
  const mode = o.mode ?? touchesMode()
  const sending = o.write && mode !== 'off'
  const useModel = sending || o.classify === true
  const result: JobResult = { job: JOB, dryRun: !sending, processed: 0, written: 0, errors: [] }
  const notes: string[] = []
  const warnings: string[] = []
  const summary: Record<string, unknown> = { mode, sending, labels: useModel ? 'rules and model' : 'rules only' }
  const perClient: ClientDetail[] = []
  result.details = { ...summary, notes, warnings, clients: perClient }

  const store = deps.store ?? supabaseTouchesStore()
  const now = o.now

  let enabled: Awaited<ReturnType<TouchesStore['enabled']>>
  let clients: TouchClient[]
  let messages: TouchMessage[]
  let stored: StoredLedger
  const since = new Date(now.getTime() - READ_WINDOW_MS).toISOString()
  try {
    enabled = await store.enabled()
    if (!enabled || enabled.clientIds.length === 0) {
      notes.push(enabled ? 'touches_enabled lists no clients: nothing to do' : 'settings touches_enabled is missing or unreadable: no client is enabled')
      return result
    }
    clients = await store.clients(enabled.clientIds)
    const found = new Set(clients.map((c) => c.clientId))
    for (const id of enabled.clientIds) if (!found.has(id)) notes.push(`client ${id} in touches_enabled was not found`)
    ;[messages, stored] = await Promise.all([
      store.messages(
        clients.map((c) => c.clientId),
        since,
        { warn: (line) => warnings.push(line) },
      ),
      store.ledger(),
    ])
  } catch (e) {
    result.errors.push(message(e))
    result.fatal = true
    return result
  }
  // A typed "Thank you" or "Noted" from the team is a team reply, not our automatic message (see confirmTouches).
  messages = confirmTouches(messages, stored.ledger)
  summary.enabledAt = enabled.enabledAt
  summary.messages = messages.length
  result.processed = clients.length

  // Group, label, plan.
  const byClient = new Map<string, TouchMessage[]>()
  for (const m of messages) {
    const list = byClient.get(m.clientId) ?? []
    list.push(m)
    byClient.set(m.clientId, list)
  }
  const groups = clients.map((c) => ({ client: c, sorted: sortByTime(byClient.get(c.clientId) ?? []) }))
  // Live mode ignores what was only posted to Teams during the trial: a client never gets a holding reply without
  // having had a real first touch.
  const planLedger = mode === 'live' ? withoutShadow(stored.ledger) : stored.ledger
  const items: ClassifyItem[] = []
  for (const g of groups) items.push(...classifyItems(g.sorted, messagesToLabel(g.sorted, planLedger, now, enabled.enabledAt, since)))

  let labels = new Map<string, TouchLabel>()
  if (items.length) {
    if (useModel) {
      try {
        labels = await (deps.classify ?? ((it: ClassifyItem[]) => classifyMessages(it)))(items)
      } catch (e) {
        result.errors.push(`classify: ${message(e)}`)
      }
    } else {
      for (const it of items) {
        const label = ruleLabel(it.body, it.messageType)
        if (label) labels.set(it.id, label)
      }
    }
  }
  summary.toLabel = items.length
  summary.labelled = labels.size

  const planned: { p: PlannedTouch; client: TouchClient; detail: ClientDetail; at: number; clientText: string }[] = []
  for (const g of groups) {
    const plan = planTouches({ now, messages: g.sorted, labels, ledger: planLedger, enabledAt: enabled.enabledAt, readFrom: since })
    const detail: ClientDetail = {
      clientId: g.client.clientId,
      clientName: g.client.clientName,
      counts: {
        client: g.sorted.filter((m) => m.from === 'client').length,
        team: g.sorted.filter((m) => m.from === 'team').length,
        touch: g.sorted.filter((m) => m.from === 'touch').length,
        labelled: g.sorted.filter((m) => labels.has(m.id)).length,
      },
      planned: plan.planned.map(({ kind, askId, messageId, label, text }) => ({ kind, askId, messageId, label, text })),
      sent: [],
      skipped: plan.skipped,
    }
    perClient.push(detail)
    for (const p of plan.planned) {
      const m = g.sorted.find((x) => x.id === p.messageId)
      planned.push({ p, client: g.client, detail, at: m ? timeOf(m) : Infinity, clientText: m?.body ?? '' })
    }
  }
  summary.planned = planned.length
  result.details = { ...summary, notes, warnings, clients: perClient }
  if (!sending || planned.length === 0) return result

  // Send: oldest waiting message first, at most MAX_SENDS_PER_RUN claims per run.
  if (!stored.readable) {
    result.errors.push('settings touches_sent could not be read whole: nothing is claimed or sent until it is fixed or cleared by hand')
    result.fatal = true
    return result
  }
  const sender = mode === 'live' ? (deps.senders?.live ?? periskopeSender()) : (deps.senders?.shadow ?? teamsShadowSender())
  // One fixed sending number (PERISKOPE_SEND_PHONE) replaces the per-senior office number when set.
  const sendPhone = mode === 'live' ? sendPhoneFromEnv(o.sendPhone) : undefined
  const problem = sender.check?.() ?? (sendPhone === 'invalid' ? 'PERISKOPE_SEND_PHONE is not a valid mobile number' : null)
  if (problem) {
    result.errors.push(`${mode}: ${problem}; nothing was claimed or sent`)
    result.fatal = true
    return result
  }
  planned.sort((a, b) => a.at - b.at)

  const readIds = new Set(messages.map((m) => m.id))
  let state = stored
  let attempts = 0
  let lostRace = false
  for (const { p, client, detail, clientText, at } of planned) {
    if (attempts >= MAX_SENDS_PER_RUN) {
      detail.skipped.push({ messageId: p.messageId, reason: 'run limit' })
      continue
    }
    if (clock() - startedMs > CLAIM_BUDGET_MS) {
      detail.skipped.push({ messageId: p.messageId, reason: 'run time limit' })
      continue
    }
    let officeNumber: string | null = null
    if (mode === 'live') {
      if (!client.whatsappGroupId) {
        detail.skipped.push({ messageId: p.messageId, reason: 'no WhatsApp group id' })
        continue
      }
      try {
        officeNumber = sendPhone ?? (await store.officeNumber(client.vaId))
      } catch (e) {
        result.errors.push(`office number for ${client.clientName}: ${message(e)}`)
        continue
      }
      if (!officeNumber) {
        detail.skipped.push({ messageId: p.messageId, reason: 'no office number for the accountant' })
        continue
      }
    }

    // Last check just before claiming: the model call can take tens of seconds, so look again for a human team reply
    // in this group since the client message. If an intern answered meanwhile, no automatic message goes out.
    if (Number.isFinite(at)) {
      try {
        const fresh = confirmTouches(await store.messages([client.clientId], new Date(at).toISOString()), state.ledger)
        if (fresh.some((m) => m.from === 'team' && Date.parse(m.at) >= at)) {
          detail.skipped.push({ messageId: p.messageId, reason: 'team replied just now' })
          continue
        }
        // Anything new from the client may be a question about the file: the next run labels it and decides.
        if (p.label === 'data' && fresh.some((m) => m.from === 'client' && !readIds.has(m.id))) {
          detail.skipped.push({ messageId: p.messageId, reason: 'client wrote more just now' })
          continue
        }
      } catch (e) {
        result.errors.push(`re-check before ${p.kind} touch for ask ${p.askId}: ${message(e)}`)
        continue
      }
    }

    // Claim first. A lost race means another run is writing: stop, the next run plans again from the stored ledger.
    let saved: StoredLedger | null
    try {
      const base = mode === 'live' ? withoutShadow(state.ledger) : state.ledger
      saved = await store.saveLedger(pruneLedger(claimTouch(base, p, now, mode), now), state)
    } catch (e) {
      result.errors.push(`claim ${p.kind} touch for ask ${p.askId}: ${message(e)}`)
      break
    }
    if (!saved) {
      lostRace = true
      notes.push('another run changed settings touches_sent first: stopped this run before sending')
      break
    }
    state = saved
    attempts++

    let outcome: { status: 'sent' | 'shadow' | 'failed'; providerId?: string; error?: string }
    try {
      outcome = await sender.send({
        clientId: client.clientId,
        clientName: client.clientName,
        vaId: client.vaId,
        groupId: client.whatsappGroupId ?? '',
        officeNumber,
        text: p.text,
        clientText,
      })
    } catch (e) {
      outcome = { status: 'failed', error: message(e) }
      result.errors.push(`${p.kind} touch for ask ${p.askId} (${client.clientName}): ${outcome.error}`)
    }
    if (outcome.status !== 'failed') result.written++
    detail.sent.push({ kind: p.kind, askId: p.askId, messageId: p.messageId, ...outcome })

    // Record. The claim stays even if this fails, so the touch is never sent twice.
    try {
      state = await recordOutcome(store, state, p, outcome)
    } catch (e) {
      result.errors.push(`record ${p.kind} touch for ask ${p.askId}: ${message(e)}`)
      break
    }
  }
  summary.claimed = attempts
  summary.lostRace = lostRace
  result.details = { ...summary, notes, warnings, clients: perClient }
  return result
}

async function recordOutcome(
  store: TouchesStore,
  state: StoredLedger,
  p: PlannedTouch,
  outcome: { status: 'sent' | 'shadow' | 'failed'; providerId?: string; error?: string },
): Promise<StoredLedger> {
  let current = state
  for (let i = 0; i < RECORD_ATTEMPTS; i++) {
    const saved = await store.saveLedger(recordResult(current.ledger, p.askId, p.kind, outcome), current)
    if (saved) return saved
    current = await store.ledger()
    if (!current.readable) throw new Error('settings touches_sent could not be read whole')
    if (!current.ledger.asks[p.askId]?.[p.kind]) throw new Error('the claim is no longer in the ledger')
  }
  throw new Error(`another run kept changing the ledger (${RECORD_ATTEMPTS} tries)`)
}

/** The ledger without touches that were only posted to Teams (trial). Entries left with no touch are dropped. */
export function withoutShadow(ledger: Ledger): Ledger {
  const asks: Ledger['asks'] = {}
  for (const [id, e] of Object.entries(ledger.asks)) {
    const first = e.first && e.first.mode !== 'shadow' ? e.first : undefined
    const holding = e.holding && e.holding.mode !== 'shadow' ? e.holding : undefined
    if (first || holding) asks[id] = { ...e, first, holding }
  }
  return { version: 1, asks }
}
