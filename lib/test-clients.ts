// Test clients: real rows in `clients` used by the team to try Shadow end to end (WhatsApp touches, the ticket council,
// Teams cards). They stay Active with a paid HubSpot deal, so status cannot mark them: the HubSpot sync would set it
// back. Pure and browser-safe.
//
// Rule: test clients keep running through the pipelines we test on them (council, touches, Teams notify), but they are
// left out of every count, score and follow-up a person reads as real work (Home, Admin, Team, scoring, follow-ups).
// Add an id here to mark another client as a test client.

export const TEST_CLIENT_IDS: ReadonlySet<string> = new Set([
  'ffe4fb80-28d6-4954-9591-e8a5b01833c0', // Test <> VA Automations
])

export function isTestClient(clientId: string | null | undefined): boolean {
  return !!clientId && TEST_CLIENT_IDS.has(clientId)
}

/** The rows that are real client work: test clients removed. */
export function withoutTestClients<T>(rows: readonly T[], idOf: (row: T) => string | null | undefined): T[] {
  return rows.filter((r) => !isTestClient(idOf(r)))
}
