import 'server-only'
import { withOneRetry } from '@/lib/council/vote'
import type { JobResult } from '@/lib/jobs/guard'
import { createAdminSupabase } from '@/lib/supabase/admin'
import { getTeamNumbers } from '@/lib/team'
import { decide, safeLine } from './decide'
import { closeNote, summaryWithNote } from './note'
import { buildCheckPrompt } from './prompt'
import { supabaseTicketCheckStore, type TicketCheckStore } from './store'
import type { CheckDecision, CheckedTicket, OpenTicket } from './types'
import { askCheckModel, type CheckVoteFn } from './vote'

/** Tickets checked at the same time. Each one is two model calls. */
export const CONCURRENCY = 6
/** No new ticket is started after this: one can take about 125 s (60 s timeout, one retry), inside maxDuration 300. */
export const BUDGET_MS = 160_000
const TITLE_MAX = 200

export type TicketCheckDetails = {
  tickets: CheckedTicket[]
  /** Open tickets this run could not check: a failure, or the time budget ran out. They stay open. */
  notChecked: string[]
  /** Monthly bills, left out: they close when the payment is recorded. */
  bills: string[]
}

export type TicketCheckDeps = { store?: TicketCheckStore; vote?: CheckVoteFn; teamNumbers?: Set<string>; now?: () => Date }

function errorText(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).slice(0, 300)
}

/** Both models' decision on one ticket. Reads only. Shared with the test set (scripts/ticket-check-eval.ts). */
export async function checkTicket(
  ticket: OpenTicket,
  otherTickets: string[],
  d: { store: TicketCheckStore; vote: CheckVoteFn; team: Set<string>; now: string; until?: string },
): Promise<CheckDecision & { readUpTo: string | null }> {
  const chat = await d.store.chat(ticket, d.team, d.until)
  if (!chat.messages.length) return { status: 'not_sure', reason: 'No messages found for this ticket', proof: null, readUpTo: null }
  const ctx = { ticket, messages: chat.messages, trimmed: chat.trimmed, otherTickets, now: d.now }
  const prompt = buildCheckPrompt(ctx)
  const [a, b] = await Promise.all([withOneRetry(() => d.vote('A', prompt)), withOneRetry(() => d.vote('B', prompt))])
  return { ...decide(a, b, ctx), readUpTo: chat.readUpTo }
}

/**
 * Evening ticket check. Re-reads every open ticket and, only when `write` is true, closes the ones both models call
 * done with a real message as proof. Everything else stays open. Safe to run again: a closed ticket is not read again.
 */
export async function runTicketCheckJob(o: { write: boolean; clientIds?: string[] }, deps: TicketCheckDeps = {}): Promise<JobResult> {
  const store = deps.store ?? supabaseTicketCheckStore(createAdminSupabase())
  const vote = deps.vote ?? askCheckModel
  const now = deps.now ?? (() => new Date())
  const started = now().getTime()
  const result: JobResult = { job: 'ticket-check', dryRun: !o.write, processed: 0, written: 0, errors: [] }

  const [all, team] = await Promise.all([store.openTickets(o.clientIds), deps.teamNumbers ?? getTeamNumbers()])
  let billIds = new Set<string>()
  let billsKnown = true
  try {
    billIds = await store.billTicketIds([...new Set(all.map((t) => t.clientId))])
  } catch (e) {
    // A bill could then look like any other ticket, and "Paid" in the chat is not the payment. Bill tickets are always
    // opened by our side, so those are left out of this run and reported as not checked.
    billsKnown = false
    result.errors.push(`bills: ${errorText(e)}`)
  }
  const todo = all.filter((t) => !billIds.has(t.id) && (billsKnown || t.openedBy !== 'outgoing'))
  const done = new Map<string, CheckedTicket>()

  const one = async (t: OpenTicket): Promise<void> => {
    result.processed++
    try {
      const others = all.filter((x) => x.clientId === t.clientId && x.id !== t.id).map((x) => x.title ?? 'Untitled ticket')
      const d = await checkTicket(t, others, { store, vote, team, now: now().toISOString() })
      const line: CheckedTicket = {
        id: t.id,
        client: t.clientName,
        title: safeLine(t.title ?? 'Untitled ticket', TITLE_MAX),
        status: d.status,
        reason: d.reason,
        proof: d.proof?.quote ?? null,
        closed: false,
      }
      if (o.write && d.status === 'done' && d.proof && d.readUpTo) {
        const closedAt = now().toISOString()
        line.closed = await store.close(t, { closedAt, readUpTo: d.readUpTo, summary: summaryWithNote(t.summary, closeNote(closedAt, d.proof)) })
        if (line.closed) result.written++
        else {
          line.status = 'not_sure'
          line.reason = 'The ticket or its chat changed during the check'
          line.proof = null
        }
      }
      done.set(t.id, line)
    } catch (e) {
      result.errors.push(`${t.id}: ${errorText(e)}`)
    }
  }

  let next = 0
  const worker = async (): Promise<void> => {
    while (next < todo.length && now().getTime() - started < BUDGET_MS) await one(todo[next++])
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker))
  if (next < todo.length) result.errors.push(`time budget used: ${todo.length - next} tickets not checked`)
  if (todo.length > 0 && done.size === 0) result.fatal = true

  const details: TicketCheckDetails = {
    tickets: todo.flatMap((t) => done.get(t.id) ?? []),
    notChecked: all.filter((t) => !billIds.has(t.id) && !done.has(t.id)).map((t) => t.id),
    bills: all.filter((t) => billIds.has(t.id)).map((t) => t.id),
  }
  result.details = details
  return result
}
