import 'server-only'
import type { JobResult } from '@/lib/jobs/guard'
import { periskopeSender, sendPhoneFromEnv, type TouchSender } from '@/lib/touches/sender'
import {
  claim,
  claimTell,
  CONFIRM_MS,
  dueAt,
  getMessage,
  isEnabled,
  LATE_MS,
  markEnded,
  markNotSent,
  markTold,
  sentTwins,
  tidy,
  toTell,
  type Change,
  type ClientMessageLedger,
  type ClientMessageView,
  type Enabled,
  type NotSentReason,
} from './ledger'
import { JOB } from './sending'
import { changeMessages, supabaseClientMessageStore, type ClientMessageStore } from './store'

// The only place that sends client messages (specs/client-messages.md). Every minute: close old cards, check that sent
// messages arrived, send what is approved and due, and tell the people who wrote them.
// Never twice: a message is claimed (saved as 'sending') before it goes, and a claimed message is never sent again,
// whatever WhatsApp answers. Never logs text, names or numbers.

/** Tells the person how their message ended. Throws when it should be tried again. */
export type TellPerson = (m: ClientMessageView) => Promise<void>

export type ClientMessageJobDeps = {
  store?: ClientMessageStore
  sender?: TouchSender
  tell: TellPerson
  /** PERISKOPE_SEND_PHONE. */
  sendPhone?: () => string | 'invalid' | undefined
  /** For the time budget. */
  clock?: () => number
}

/** No new message is started after this, so a run ends inside the route's 60 s (a send may take 15 s). */
export const SEND_BUDGET_MS = 30_000
/** Look for the message a little before the claim: WhatsApp's clock is not ours. */
const CLOCK_SLACK_MS = 60_000

/** WhatsApp (Periskope) answered that it did not take the message. Anything else may have gone out. */
function clearlyRefused(e: unknown): boolean {
  const status = /send failed with status (\d{3})/.exec(e instanceof Error ? e.message : '')?.[1]
  return !!status && status.startsWith('4') && status !== '408'
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

export async function runClientMessagesJob(o: { write: boolean; now: Date }, deps: ClientMessageJobDeps): Promise<JobResult> {
  const store = deps.store ?? supabaseClientMessageStore()
  const sender = deps.sender ?? periskopeSender()
  const clock = deps.clock ?? Date.now
  const started = clock()
  const { now } = o
  const errors: string[] = []
  const counts = { sent: 0, confirmed: 0, unconfirmed: 0, notSent: 0, told: 0 }
  const result = (processed: number, extra: Partial<JobResult> = {}): JobResult => ({
    job: JOB,
    dryRun: !o.write,
    processed,
    written: counts.sent + counts.confirmed + counts.unconfirmed + counts.notSent + counts.told,
    errors,
    details: counts,
    ...extra,
  })

  const stored = await store.read()
  if (!stored) {
    errors.push('settings client_messages cannot be read, nothing was sent')
    return result(0, { fatal: true })
  }
  let ledger: ClientMessageLedger = stored.ledger
  const withStatus = (status: ClientMessageView['status']) =>
    Object.keys(ledger.messages)
      .map((id) => getMessage(ledger, id)!)
      .filter((m) => m.status === status)
  const due = () =>
    withStatus('approved')
      .filter((m) => dueAt(m) <= now.getTime())
      .sort((a, b) => dueAt(a) - dueAt(b))
  if (!o.write) return result(due().length, { details: { due: due().length, waiting: withStatus('approved').length, sending: withStatus('sending').length } })

  /** Saves one change. False when the message is no longer in a state that allows it (someone else was first). */
  const change = async (c: Change): Promise<boolean> => {
    const next = await changeMessages(store, c)
    if (next) ledger = next
    return next !== null
  }
  /** One message at a time: a problem with one must not stop the others. */
  const each = async (list: ClientMessageView[], step: string, run: (m: ClientMessageView) => Promise<void>) => {
    for (const m of list) {
      try {
        await run(m)
      } catch (e) {
        errors.push(`${step} ${m.id}: ${message(e)}`)
      }
    }
  }

  try {
    await change(tidy(now))
  } catch (e) {
    errors.push(`tidy: ${message(e)}`)
  }
  let processed = 0

  // Messages a run took earlier. Also those whose run stopped, or got no clear answer: the group itself decides.
  const phone = (deps.sendPhone ?? sendPhoneFromEnv)()
  const sentFrom = phone === 'invalid' ? undefined : phone
  await each(withStatus('sending'), 'confirm', async (m) => {
    processed++
    const since = Date.parse(m.claimedAt ?? m.approvedAt ?? m.createdAt)
    const from = since - CLOCK_SLACK_MS
    const inGroup = await store.countInGroup(m.clientId, m.text, new Date(from).toISOString(), sentFrom)
    if (inGroup > sentTwins(ledger, m, from)) {
      if (await change(markEnded(m.id, 'sent', now))) counts.confirmed++
    } else if (now.getTime() - since >= CONFIRM_MS) {
      if (await change(markEnded(m.id, 'unconfirmed', now))) counts.unconfirmed++
    }
  })

  // A problem that would fail every message: leave them approved, they go when it is fixed or end as late.
  const problem = sender.check?.() ?? (phone === 'invalid' ? 'PERISKOPE_SEND_PHONE is not a valid number' : null)
  const todo = due()
  if (problem && todo.length) errors.push(problem)
  let enabled: Enabled | null = null
  await each(todo, 'send', async (m) => {
    processed++
    const stop = async (reason: NotSentReason) => {
      if (await change(markNotSent(m.id, reason, now))) counts.notSent++
    }
    if (now.getTime() - dueAt(m) > LATE_MS) return stop('late')
    if (problem || clock() - started > SEND_BUDGET_MS) return
    enabled ??= await store.enabled()
    if (!isEnabled(enabled, m.clientId)) return stop('switched_off')
    const client = await store.client(m.clientId)
    if (!client?.active) return stop('client_inactive')
    if (client.groupId !== m.groupId) return stop('group_changed')
    const officeNumber = sentFrom ?? (await store.officeNumber(client.vaId))
    if (!officeNumber) throw new Error('no WhatsApp number to send from')

    if (!(await change(claim(m.id, now)))) return // cancelled, or another run took it
    try {
      await sender.send({ clientId: m.clientId, clientName: m.clientName, vaId: client.vaId, groupId: m.groupId, officeNumber, text: m.text, clientText: '' })
      counts.sent++ // shown as Sent only once it is seen in the group (the next run)
    } catch (e) {
      errors.push(`send ${m.id}: ${message(e)}`)
      if (clearlyRefused(e)) await stop('refused')
    }
  })

  await each(toTell(ledger, now), 'tell', async (m) => {
    if (!(await change(claimTell(m.id, now)))) return
    await deps.tell(m)
    counts.told++
    await change(markTold(m.id))
  })

  return result(processed)
}
