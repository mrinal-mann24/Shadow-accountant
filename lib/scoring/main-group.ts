// Which clients are a "main group" for the daily health score. Pure, so it is unit tested.
// Rule (3 Dec 2026): tickets and scores belong to each client's main WhatsApp group only. Sub-groups (store, expense,
// payment groups) are collected but not scored. The main group is the parent client, unless one of its sub-groups is
// the main group (ticket council on, e.g. Leapmile's Accounting Group): then that sub-group is scored, not the parent.

export type GroupRow = { client_id: string; parent_client_id: string | null; council_enabled: boolean }

/** The rows that are main groups, in the order given. */
export function mainGroupsOnly<T extends GroupRow>(rows: readonly T[]): T[] {
  const parentsWithMainChild = new Set(rows.filter((r) => r.parent_client_id && r.council_enabled).map((r) => r.parent_client_id))
  return rows.filter((r) => {
    if (r.parent_client_id) return r.council_enabled
    return !parentsWithMainChild.has(r.client_id)
  })
}
