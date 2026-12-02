// Pure helpers for the settings row 'team_members' (interns and office numbers). Safe for client and server code.
//
// Shape (specs/communication-layer-v1.md, "Team map"):
//   { "office_numbers": [...], "interns": [{ "name", "senior_va_id", "client_ids": [uuid], "teams_email" }] }
// An intern signs in with the Microsoft email saved as teams_email (or email). client_ids are top-level clients;
// their sub-groups are added at sign-in (lib/team expandClientFamily), not stored here.

export const TEAM_MEMBERS_SETTING_KEY = 'team_members'

export type InternRecord = {
  name: string
  /** Login email, lower case, or null when not filled in yet (then the intern cannot sign in). */
  email: string | null
  seniorVaId: string | null
  /** Top-level client ids, valid uuids only, no duplicates. */
  clientIds: string[]
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

function normEmail(v: unknown): string | null {
  const s = text(v)?.toLowerCase() ?? null
  return s && s.includes('@') ? s : null
}

/** Interns from the settings value. Bad JSON or a bad entry is skipped, never thrown: sign-in must keep working. */
export function parseInterns(value: string | null | undefined): InternRecord[] {
  if (!value) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return []
  }
  const list = (parsed as { interns?: unknown } | null)?.interns
  if (!Array.isArray(list)) return []
  const out: InternRecord[] = []
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const name = text(r.name)
    if (!name) continue
    const ids = Array.isArray(r.client_ids) ? r.client_ids : []
    const clientIds = [
      ...new Set(
        ids
          .filter((x): x is string => typeof x === 'string' && UUID.test(x.trim()))
          .map((x) => x.trim().toLowerCase()),
      ),
    ]
    out.push({ name, email: normEmail(r.teams_email) ?? normEmail(r.email), seniorVaId: text(r.senior_va_id), clientIds })
  }
  return out
}

/**
 * The intern with this login email, or null. When the same email is on two entries their clients are merged, so a
 * duplicate never hides clients.
 */
export function findInternByEmail(interns: readonly InternRecord[], email: string | null | undefined): InternRecord | null {
  const target = (email ?? '').trim().toLowerCase()
  if (!target) return null
  const matches = interns.filter((i) => i.email === target)
  if (matches.length === 0) return null
  if (matches.length === 1) return matches[0]
  return { ...matches[0], clientIds: [...new Set(matches.flatMap((m) => m.clientIds))] }
}
