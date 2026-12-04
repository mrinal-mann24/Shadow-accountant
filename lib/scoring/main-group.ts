// Which clients are a "main group" for the daily health score. Pure, so it is unit tested.
// Rule (3 Dec 2026): tickets and scores belong to each client's main WhatsApp group only. Sub-groups (store, expense,
// payment groups) are collected but not scored. A sub-group is a main group when its ticket council is on.
// The parent is scored unless its own council is off and one of its sub-groups is on (Leapmile: only the Accounting
// Group is main). A client can have two main groups (4 Dec 2026: A and F, parent and its Mysore group): both are scored.

export type GroupRow = { client_id: string; parent_client_id: string | null; council_enabled: boolean }

/** The rows that are main groups, in the order given. */
export function mainGroupsOnly<T extends GroupRow>(rows: readonly T[]): T[] {
  const parentsWithMainChild = new Set(rows.filter((r) => r.parent_client_id && r.council_enabled).map((r) => r.parent_client_id))
  return rows.filter((r) => {
    if (r.parent_client_id) return r.council_enabled
    return r.council_enabled || !parentsWithMainChild.has(r.client_id)
  })
}
