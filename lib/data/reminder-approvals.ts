import 'server-only'
import { ForbiddenError } from '@/lib/auth/roles'
import type { AppUser } from '@/lib/auth/types'
import { createAdminSupabase } from '@/lib/supabase/admin'
import {
  APPROVAL_NOT_FOUND,
  APPROVAL_NOT_SAVED,
  approvalOver,
  TRIAL_OVER,
  approveNudge,
  closeApproval,
  latestApproval,
  removeReceived,
  type ApprovalRefusal,
  type ApprovalResult,
  type NudgeApproval,
} from '@/lib/touches/nudge-approval'
import type { ApprovalView } from '@/lib/touches/nudge-job'
import type { NudgeLedger } from '@/lib/touches/nudge-plan'
import { supabaseNudgeStore } from '@/lib/touches/nudge-store'
import { nudgesMode, REMINDERS_OFF } from '@/lib/touches/reminder-check'
import type { FollowUpAction } from '@/lib/followups/types'
import { followUpAction, setFollowUpReminder } from './followups'
import { assertCanMutate, canAccessClient } from './scope'

// The answers to "may Shadow send this reminder?" (Teams card and client page). Scoped by the signed-in user: the
// senior accountant or intern of that client, or an Admin. These only record the answer in settings 'nudges_sent';
// the nudges job sends (lib/touches/nudge-job.ts). Spec: specs/followup-approval.md.

export { APPROVAL_NOT_FOUND, APPROVAL_NOT_SAVED }

/**
 * `view` is the reminder as it is now, also after a refusal, so the caller can show the current card. `also`: the client's
 * newer reminder, when the answer changed that one too (its cards need an update as well). `notDone`: "Already received" was
 * recorded, but the follow-up could not be closed (RECEIVED_NOT_DONE).
 */
export type ApprovalAnswer = { ok: true; view: ApprovalView; also?: ApprovalView; notDone?: true } | { ok: false; refusal: ApprovalRefusal; view: ApprovalView }

/** What the client page shows. No emails or Teams ids, so it can go to the browser. */
export type OpenReminderApproval = {
  id: string
  rev: number
  text: string
  status: 'waiting' | 'approved'
  /** Asked in the trial (shadow mode): nothing goes to the client. */
  trial: boolean
  approvedBy: string | null
  items: { followUpId: string; name: string }[]
}

type Db = ReturnType<typeof createAdminSupabase>
/** The job and other people write the same row, so a save can lose the race a few times. */
const SAVE_ATTEMPTS = 5

/** Reads the approval and checks the user may act for its client. Throws ForbiddenError or Error(APPROVAL_NOT_*). */
async function loadForUser(db: Db, user: AppUser, id: string) {
  const store = supabaseNudgeStore(db)
  const read = async () => {
    const stored = await store.ledger()
    // Never save over a ledger that could not be read whole: the lost entries would allow a second send.
    if (!stored.readable) throw new Error(APPROVAL_NOT_SAVED)
    const approvals = stored.ledger.approvals ?? {}
    if (!Object.hasOwn(approvals, id)) throw new Error(APPROVAL_NOT_FOUND)
    return { stored, approval: approvals[id] }
  }
  const first = await read()
  const { clientId } = first.approval
  if (!(await canAccessClient(db, user, clientId))) throw new ForbiddenError()
  const { data, error } = await db.from('clients').select('client_name, va_id').eq('client_id', clientId).maybeSingle()
  if (error) throw new Error(`reminder approval client: ${error.message}`)
  const view = (approval: NudgeApproval): ApprovalView => ({ id, clientName: data?.client_name ?? '', vaId: data?.va_id ?? null, approval })
  return { store, first, read, view }
}

/** Applies one answer and saves it, reading again when someone else saved first. */
async function answer(l: Awaited<ReturnType<typeof loadForUser>>, change: (ledger: NudgeLedger) => ApprovalResult): Promise<ApprovalAnswer> {
  let current = l.first
  for (let i = 0; i < SAVE_ATTEMPTS; i++) {
    if (i > 0) current = await l.read()
    const r = change(current.stored.ledger)
    if (!r.ok) return { ok: false, refusal: r.refusal, view: l.view(current.approval) }
    if (await l.store.saveLedger(r.ledger, current.stored)) return { ok: true, view: l.view(r.approval) }
  }
  throw new Error(APPROVAL_NOT_SAVED)
}

/**
 * "Approve and send": records who approved the text version `rev`. The nudges job sends it within a few minutes.
 * Throws ForbiddenError, Error(APPROVAL_NOT_FOUND), Error(APPROVAL_NOT_SAVED), or, when the job
 * would never send it, Error(REMINDERS_OFF) or Error(TRIAL_OVER) (asked in the trial, and reminders are now live).
 */
export async function approveReminder(user: AppUser, id: string, rev: number, now = new Date()): Promise<ApprovalAnswer> {
  assertCanMutate(user, ['senior_accountant', 'intern', 'admin'])
  const l = await loadForUser(createAdminSupabase(), user, id)
  const mode = nudgesMode()
  if (mode === 'off') throw new Error(REMINDERS_OFF)
  if (l.first.approval.mode !== mode) throw new Error(mode === 'live' ? TRIAL_OVER : REMINDERS_OFF)
  return answer(l, (ledger) => approveNudge(ledger, id, rev, { email: user.email, name: user.name }, now))
}

/**
 * "Already received" on one document: takes it out of the message, then marks the follow-up done. In that order: a job
 * run in between must not find the document closed but still in the message. When the message can no longer change
 * (sent, or its day is over) the follow-up is still marked done, because the data did come in: `ok` is true and the view
 * still lists the document under `items`. An old card also takes it out of the client's current reminder. When the second
 * save fails, the answer has `notDone`: the reminder did change, and Done in the follow-up list finishes it.
 * Throws like approveReminder (never REMINDERS_OFF or TRIAL_OVER).
 */
export async function markReminderReceived(user: AppUser, id: string, followUpId: string, now = new Date()): Promise<ApprovalAnswer> {
  assertCanMutate(user, ['senior_accountant', 'intern', 'admin'])
  const db = createAdminSupabase()
  const by = { email: user.email, name: user.name }
  const l = await loadForUser(db, user, id)
  const r = await answer(l, (ledger) => removeReceived(ledger, id, followUpId, by, now))
  const { items, received, clientId } = r.view.approval
  if (![...items, ...received].some((x) => x.followUpId === followUpId)) return r
  let also: ApprovalView | undefined
  const mode = nudgesMode()
  const current = mode === 'off' ? null : latestApproval((await l.read()).stored.ledger, clientId, mode)
  if (current && current.id !== id && current.approval.items.some((x) => x.followUpId === followUpId)) {
    // Refused when it is already being sent or over: nothing to change then.
    const newer = await answer(await loadForUser(db, user, current.id), (ledger) => removeReceived(ledger, current.id, followUpId, by, now))
    if (newer.ok) also = newer.view
  }
  let notDone: true | undefined
  try {
    await followUpAction(user, followUpId, 'done', now)
  } catch (e) {
    if (!(e instanceof Error) || !/already closed/i.test(e.message)) {
      console.error('[reminders] received, but the follow-up could not be closed:', e instanceof Error ? e.message : String(e))
      notDone = true
    }
  }
  return { ok: true, view: r.view, ...(also ? { also } : {}), ...(notDone ? { notDone } : {}) }
}

/** The open (waiting or approved) reminder that lists this document, or null. Ids only: the callers check access. */
async function openApprovalWith(db: Db, followUpId: string, now: Date): Promise<string | null> {
  const mode = nudgesMode()
  if (mode === 'off') return null
  const { ledger } = await supabaseNudgeStore(db).ledger()
  const found = Object.entries(ledger.approvals ?? {}).find(
    ([, a]) => a.mode === mode && (a.status === 'waiting' || a.status === 'approved') && !approvalOver(a, now) && a.items.some((x) => x.followUpId === followUpId),
  )
  return found?.[0] ?? null
}

/** Ends the open reminder that lists this document, as the job would on its next run. Best effort: the job still checks. */
async function stopReminderWith(user: AppUser, followUpId: string, reason: 'follow_up_closed' | 'no_longer_due', now: Date): Promise<ApprovalView[]> {
  try {
    const db = createAdminSupabase()
    const id = await openApprovalWith(db, followUpId, now)
    if (!id) return []
    const r = await answer(await loadForUser(db, user, id), (ledger) => {
      const a = ledger.approvals?.[id]
      if (!a || (a.status !== 'waiting' && a.status !== 'approved') || !a.items.some((x) => x.followUpId === followUpId)) {
        return { ok: false, refusal: 'already_answered' }
      }
      const next = closeApproval(ledger, id, reason)
      return { ok: true, ledger: next, approval: next.approvals![id] }
    })
    return r.ok ? [r.view] : []
  } catch (e) {
    console.error('[reminders] could not stop the open reminder:', e instanceof Error ? e.message : String(e))
    return []
  }
}

/**
 * followUpAction for the client page, which also keeps the open reminder true. Done takes the document out of it (like
 * "Already received"), so the other documents can still be sent; Not needed and Extend stop it for today.
 * Returns the reminders that changed, so their Teams cards can be updated. Throws like followUpAction.
 */
export async function followUpActionInReminder(user: AppUser, followUpId: string, action: FollowUpAction, now = new Date()): Promise<ApprovalView[]> {
  assertCanMutate(user, ['senior_accountant', 'intern', 'admin'])
  if (action === 'done') {
    try {
      const id = await openApprovalWith(createAdminSupabase(), followUpId, now)
      const r = id ? await markReminderReceived(user, id, followUpId, now) : null
      if (r?.ok) {
        if (r.notDone) await followUpAction(user, followUpId, action, now) // Once more.
        return r.also ? [r.view, r.also] : [r.view]
      }
    } catch (e) {
      // The follow-up itself matters most: close it below, which also throws the right error for this user.
      console.error('[reminders] could not take the document out of the reminder:', e instanceof Error ? e.message : String(e))
    }
  }
  await followUpAction(user, followUpId, action, now)
  return action === 'done' ? [] : stopReminderWith(user, followUpId, action === 'cancel' ? 'follow_up_closed' : 'no_longer_due', now)
}

/** setFollowUpReminder for the client page: the new date also stops an open reminder that lists the document. */
export async function moveReminderDate(user: AppUser, followUpId: string, date: string, time: string, now = new Date()): Promise<ApprovalView[]> {
  await setFollowUpReminder(user, followUpId, date, time, now)
  return stopReminderWith(user, followUpId, 'no_longer_due', now)
}

/** The client's reminder that waits for an approval, or is approved and not sent yet. Null when none or out of scope. */
export async function openReminderApproval(user: AppUser, clientId: string, now = new Date()): Promise<OpenReminderApproval | null> {
  const mode = nudgesMode()
  if (mode === 'off') return null
  const db = createAdminSupabase()
  if (!(await canAccessClient(db, user, clientId))) return null
  const stored = await supabaseNudgeStore(db).ledger()
  if (!stored.readable) return null
  const latest = latestApproval(stored.ledger, clientId, mode)
  if (!latest || approvalOver(latest.approval, now)) return null
  const { id, approval: a } = latest
  if (a.status !== 'waiting' && a.status !== 'approved') return null
  return {
    id,
    rev: a.rev,
    text: a.text,
    status: a.status,
    trial: a.mode === 'shadow',
    approvedBy: a.approvedBy?.name.split('@')[0] ?? null, // The name is the email when someone has no display name.
    items: a.items.map((x) => ({ followUpId: x.followUpId, name: x.phrase })),
  }
}
