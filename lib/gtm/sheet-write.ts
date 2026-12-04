// Shadow GTM: works out which Sheet1 cells to write for a lead edit or a new lead. Pure: it takes the current grid
// (header row included) and a validated edit from parseUpdateRequest, and returns cells or a row to append.
// Another module sends them to Google Sheets with valueInputOption RAW. Columns are always found by header name.
import type { EditableField, LeadUpdates } from './types'

/** One cell to write. `row` is the 1-based Sheet row, `col` is the 0-based column. */
export type CellWrite = { row: number; col: number; value: string }

export type EditPlan = { ok: true; row: number; cells: CellWrite[] } | { ok: false; status: 409 | 500; error: string }

/**
 * 'edit' when the firm already has a row (or when the Sheet cannot take the new lead: then plan.ok is false),
 * 'append' with a full row otherwise.
 */
export type CreatePlan = { mode: 'edit'; plan: EditPlan } | { mode: 'append'; values: string[] }

export const LEAD_MOVED_ERROR = 'This lead has moved or was deleted in the Sheet. Refresh and try again.'
export const DEFAULT_STATUS = 'Yet to be connected'

const FIRM = 'Firm'
const STATUS = 'Status'
const OWNER = 'Owner'
const LEAD_SOURCE = 'Lead source'
const LATEST = 'Latest update'
const EARLIER = 'Earlier: '
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** '2026-12-04' -> '4-Dec-26'. Throws on anything that is not a YYYY-MM-DD date. */
export function sheetDate(todayIso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(todayIso ?? '').trim())
  const mon = m ? MONTHS[Number(m[2]) - 1] : undefined
  const day = m ? Number(m[3]) : 0
  if (!m || !mon || day < 1 || day > 31) throw new Error(`sheetDate: expected YYYY-MM-DD, got "${todayIso}"`)
  return `${day}-${mon}-${m[1].slice(2)}`
}

/** `4-Dec-26: text` */
export function logEntry(todayIso: string, text: string): string {
  return `${sheetDate(todayIso)}: ${text}`
}

/** Newest first: the new entry, then ' | Earlier: ' and the old text. A blank old text gives the entry alone. */
export function prependUpdate(old: string, entry: string): string {
  const prev = String(old ?? '').trim()
  if (!prev) return entry
  const tagged = prev.toLowerCase().startsWith(EARLIER.toLowerCase()) ? prev : EARLIER + prev
  return `${entry} | ${tagged}`
}

const norm = (s: string | undefined): string => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

/** 0-based column of a header (trimmed, case-insensitive), or -1. */
export function headerIndex(header: string[], name: string): number {
  const want = norm(name)
  return header.findIndex((h) => norm(h) === want)
}

const cell = (grid: string[][], sheetRow: number, col: number): string => String(grid[sheetRow - 1]?.[col] ?? '')

/** Sheet rows (1-based, data rows only) whose Firm matches. */
function firmRows(grid: string[][], firmCol: number, firm: string): number[] {
  const want = norm(firm)
  const out: number[] = []
  for (let i = 1; i < grid.length; i++) if (want && norm(grid[i]?.[firmCol]) === want) out.push(i + 1)
  return out
}

/**
 * The Sheet row for this lead: the one row whose Firm matches (so a sorted or inserted Sheet still finds it).
 * No match, two or more matches, or no Firm column give null.
 */
export function findLeadRow(grid: string[][], row: number, firm: string): number | null {
  const header = grid[0] ?? []
  const firmCol = headerIndex(header, FIRM)
  if (firmCol < 0 || !norm(firm)) return null
  // Two rows with the same Firm: a sort between read and write could swap them, so refuse rather than guess.
  const rows = firmRows(grid, firmCol, firm)
  if (rows.length !== 1) return null
  if (Number.isInteger(row) && row === rows[0]) return row
  return rows[0]
}

function missingHeaders(header: string[], names: string[]): string[] {
  return names.filter((n) => headerIndex(header, n) < 0)
}

function missingError(missing: string[]): { ok: false; status: 500; error: string } {
  return { ok: false, status: 500, error: `Sheet1 is missing the column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}.` }
}

const updateKeys = (updates: LeadUpdates): EditableField[] =>
  (Object.keys(updates) as EditableField[]).filter((k) => typeof updates[k] === 'string')

const logText = (log: string, note: string): string => [log, note].map((s) => String(s ?? '').trim()).filter(Boolean).join('. ')

/**
 * Cells for an edit: one per changed field, plus Latest update (always written) with the signed log and note
 * prepended. 500 when Sheet1 lacks a needed column, 409 when the lead cannot be found.
 */
export function planLeadEdit(a: {
  grid: string[][]
  row: number
  firm: string
  updates: LeadUpdates
  note: string
  log: string
  todayIso: string
}): EditPlan {
  const header = a.grid[0] ?? []
  const keys = updateKeys(a.updates)
  const missing = missingHeaders(header, [FIRM, LATEST, ...keys])
  if (missing.length) return missingError(missing)

  const row = findLeadRow(a.grid, a.row, a.firm)
  if (row === null) return { ok: false, status: 409, error: LEAD_MOVED_ERROR }

  const cells: CellWrite[] = []
  for (const k of keys) {
    const col = headerIndex(header, k)
    const value = String(a.updates[k] ?? '').trim()
    if (cell(a.grid, row, col).trim() === value) continue
    cells.push({ row, col, value })
  }
  const latestCol = headerIndex(header, LATEST)
  const entry = logEntry(a.todayIso, logText(a.log, a.note))
  cells.push({ row, col: latestCol, value: prependUpdate(cell(a.grid, row, latestCol), entry) })
  return { ok: true, row, cells }
}

/**
 * A new lead. If the firm already has a row, an edit on that row (Owner and Lead source are left alone). Otherwise
 * a full row to append, with Status defaulting to 'Yet to be connected'. A missing column, or a firm that appears
 * on two or more rows, comes back as mode 'edit' with a failed plan so the caller shows the error.
 */
export function planLeadCreate(a: {
  grid: string[][]
  firm: string
  updates: LeadUpdates
  note: string
  log: string
  owner: string
  leadSource?: string
  todayIso: string
}): CreatePlan {
  const header = a.grid[0] ?? []
  const keys = updateKeys(a.updates)
  const missingBase = missingHeaders(header, [FIRM, LATEST])
  if (missingBase.length) return { mode: 'edit', plan: missingError(missingBase) }

  const existing = firmRows(a.grid, headerIndex(header, FIRM), a.firm)
  if (existing.length > 1) {
    return {
      mode: 'edit',
      plan: { ok: false, status: 409, error: 'This firm is on more than one row in the Sheet. Open the right lead and edit it there.' },
    }
  }
  if (existing.length === 1) {
    return {
      mode: 'edit',
      plan: planLeadEdit({ grid: a.grid, row: existing[0], firm: a.firm, updates: a.updates, note: a.note, log: a.log, todayIso: a.todayIso }),
    }
  }

  const leadSource = String(a.leadSource ?? '').trim()
  const needed = [STATUS, OWNER, ...keys, ...(leadSource ? [LEAD_SOURCE] : [])]
  const missing = missingHeaders(header, needed)
  if (missing.length) return { mode: 'edit', plan: missingError(missing) }

  const values: string[] = header.map(() => '')
  const put = (name: string, value: string) => {
    values[headerIndex(header, name)] = value
  }
  put(FIRM, a.firm.trim())
  for (const k of keys) put(k, String(a.updates[k] ?? '').trim())
  if (!String(a.updates.Status ?? '').trim()) put(STATUS, DEFAULT_STATUS)
  put(OWNER, String(a.owner ?? '').trim())
  if (leadSource) put(LEAD_SOURCE, leadSource)
  put(LATEST, logEntry(a.todayIso, logText(a.log, a.note)))
  return { mode: 'append', values }
}
