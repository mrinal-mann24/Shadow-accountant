// Shadow GTM: checks what the browser sends before it is passed to the CRM app. Only the Sheet columns the CRM screen
// edits are allowed, every text has a size cap, and each change is signed with the Shadow user's name.
import { z } from 'zod'
import { NOTE_DATE_MAX_DAYS_BACK, STAGES } from './constants'
import { EDITABLE_FIELDS } from './types'

const STATUSES = [...STAGES, 'Demo scheduled', 'Demo completed'] as const
const text = (max: number) => z.string().trim().max(max)

const updatesSchema = z
  .object({
    Status: z.enum(STATUSES).optional(),
    'Person we met': text(500).optional(),
    'Accounting software and POS': text(300).optional(),
    'Next step': text(1000).optional(),
    'Pending with': text(200).optional(),
    ETA: z
      .string()
      .trim()
      .regex(/^$|^\d{1,2}-[A-Z][a-z]{2}-\d{2}$/, 'ETA must look like 4-Dec-26')
      .optional(),
  })
  .strict()

const editSchema = z.object({
  row: z.number().int().min(2).max(100_000),
  firm: text(200).min(1),
  updates: updatesSchema,
  note: text(4000).optional().default(''),
  log: text(500).optional().default(''),
  /** The day the note is about (a call or meeting on an earlier day). Blank: today. */
  noteDate: z
    .string()
    .trim()
    .regex(/^$|^\d{4}-\d{2}-\d{2}$/, 'noteDate must look like 2026-12-07')
    .optional(),
})

/** The note's date (YYYY-MM-DD), or an error: a real day, not after today, at most NOTE_DATE_MAX_DAYS_BACK back. */
export function checkNoteDate(noteDate: string | undefined, todayIso: string): { ok: true; date: string } | { ok: false; error: string } {
  const d = (noteDate ?? '').trim()
  if (!d) return { ok: true, date: todayIso }
  const ms = Date.parse(`${d}T00:00:00Z`)
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== d) return { ok: false, error: 'The note date is not a real date.' }
  if (d > todayIso) return { ok: false, error: 'The note date cannot be in the future.' }
  const oldest = new Date(Date.parse(`${todayIso}T00:00:00Z`) - NOTE_DATE_MAX_DAYS_BACK * 86_400_000).toISOString().slice(0, 10)
  if (d < oldest) return { ok: false, error: `The note date can be at most ${NOTE_DATE_MAX_DAYS_BACK} days back.` }
  return { ok: true, date: d }
}

const createSchema = z.object({
  create: z.literal(true),
  firm: text(200).min(1),
  updates: updatesSchema,
  note: text(4000).optional().default(''),
  leadSource: text(300).optional(),
})

export type GtmUser = { name: string }

/** The body for the CRM's /api/update, or an error to show. Adds who made the change to the Sheet log. */
export function parseUpdateRequest(body: unknown, user: GtmUser): { ok: true; upstream: Record<string, unknown> } | { ok: false; error: string } {
  const by = `by ${user.name} in Shadow GTM`
  if (body && typeof body === 'object' && (body as { create?: unknown }).create === true) {
    const p = createSchema.safeParse(body)
    if (!p.success) return { ok: false, error: firstIssue(p.error) }
    const { firm, updates, note, leadSource } = p.data
    return {
      ok: true,
      upstream: { create: true, firm, updates, note, log: `Created ${by}`, owner: 'Gagan', ...(leadSource ? { leadSource } : {}) },
    }
  }
  const p = editSchema.safeParse(body)
  if (!p.success) return { ok: false, error: firstIssue(p.error) }
  const { row, firm, updates, note, log, noteDate } = p.data
  if (!Object.keys(updates).length && !note) return { ok: false, error: 'Nothing to save.' }
  // Every change is signed, even one sent with no log line.
  const signed = log ? `${log} (${by})` : Object.keys(updates).length ? `Updated ${Object.keys(updates).join(', ')} ${by}` : `Note added ${by}`
  return { ok: true, upstream: { row, firm, updates, note, log: signed, ...(noteDate ? { noteDate } : {}) } }
}

const chatSchema = z.object({
  messages: z
    .array(z.object({ role: z.enum(['user', 'assistant']), content: text(4000).min(1) }))
    .min(1)
    .max(40),
})

export function parseChatRequest(body: unknown): { ok: true; upstream: z.infer<typeof chatSchema> } | { ok: false; error: string } {
  const p = chatSchema.safeParse(body)
  return p.success ? { ok: true, upstream: p.data } : { ok: false, error: firstIssue(p.error) }
}

const draftSchema = z.object({ row: z.number().int().min(2).max(100_000), situation: text(2000).min(1) })

export function parseDraftRequest(body: unknown): { ok: true; upstream: z.infer<typeof draftSchema> } | { ok: false; error: string } {
  const p = draftSchema.safeParse(body)
  return p.success ? { ok: true, upstream: p.data } : { ok: false, error: firstIssue(p.error) }
}

function firstIssue(e: z.ZodError): string {
  const i = e.issues[0]
  return i ? `${i.path.join('.') || 'request'}: ${i.message}` : 'Invalid request.'
}

/** Kept in step with types.ts: every editable field has a rule above. */
export const VALIDATED_FIELDS: readonly string[] = Object.keys(updatesSchema.shape)
export const ALL_EDITABLE_FIELDS: readonly string[] = EDITABLE_FIELDS
