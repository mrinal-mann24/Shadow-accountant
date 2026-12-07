// Fixtures are made up, except the Amore pair named in the spec (brand and Ops client names only).
import { describe, expect, it } from 'vitest'
import {
  applyLinkChange,
  clientsOfLead,
  duplicateOf,
  LinkInputError,
  nameScore,
  nameWords,
  newInOps,
  parseLinkStore,
  pilotsToSetUp,
  serializeLinkStore,
  sheetLine,
  suggestClients,
  suggestLeads,
  type LinkStore,
  type OpsClient,
} from './ops-link'
import type { Lead } from './types'

const T1 = '2026-12-07T10:00:00.000Z'
const T2 = '2026-12-08T10:00:00.000Z'
const EMPTY: LinkStore = { links: {}, notGtm: {} }

function lead(brand: string, status = 'Pilot', row = 2): Lead {
  return {
    row,
    brand,
    status,
    stage: '',
    bucket: '',
    bucketConf: 0,
    bucketReason: '',
    score: 0,
    verdict: '',
    confidence: '',
    scoreParts: {},
    eta: null,
    areas: [],
  } as unknown as Lead
}

function client(id: string, name: string, over: Partial<OpsClient> = {}): OpsClient {
  return {
    id,
    name,
    createdAt: '2026-11-20T08:00:00.000Z',
    onboardingDate: null,
    status: 'Active',
    vaName: 'Asha',
    hasGroup: true,
    hasParent: false,
    fromHubspot: false,
    serviceScore: null,
    moodScore: null,
    scoredAt: null,
    ...over,
  }
}

describe('applyLinkChange', () => {
  it('links a client to a lead and clears "Not a GTM lead"', () => {
    const marked = applyLinkChange(EMPTY, { kind: 'not_gtm', clientId: 'c1' }, 'a@x.in', T1)
    expect(marked.notGtm.c1).toEqual({ by: 'a@x.in', at: T1 })
    const s = applyLinkChange(marked, { kind: 'link', clientId: 'c1', lead: ' Alpha Diner ', how: 'linked' }, 'b@x.in', T2)
    expect(s.links.c1).toEqual({ lead: 'Alpha Diner', how: 'linked', by: 'b@x.in', at: T2, loggedAt: null })
    expect(s.notGtm.c1).toBeUndefined()
    expect(marked.notGtm.c1).toBeDefined() // input not changed
  })

  it('linking to the same lead again changes nothing; to another lead is refused', () => {
    const s = applyLinkChange(EMPTY, { kind: 'link', clientId: 'c1', lead: 'Alpha Diner', how: 'created' }, 'a', T1)
    expect(applyLinkChange(s, { kind: 'link', clientId: 'c1', lead: 'alpha  diner', how: 'linked' }, 'b', T2)).toBe(s)
    expect(() => applyLinkChange(s, { kind: 'link', clientId: 'c1', lead: 'Beta Bakes', how: 'linked' }, 'b', T2)).toThrow(/already linked to Alpha Diner/)
    expect(() => applyLinkChange(s, { kind: 'link', clientId: 'c2', lead: '  ', how: 'linked' }, 'b', T2)).toThrow(LinkInputError)
  })

  it('a lead can have several clients', () => {
    let s = applyLinkChange(EMPTY, { kind: 'link', clientId: 'c1', lead: 'Alpha Diner', how: 'created' }, 'a', T1)
    s = applyLinkChange(s, { kind: 'link', clientId: 'c2', lead: 'Alpha Diner', how: 'linked' }, 'a', T1)
    expect(clientsOfLead('ALPHA DINER', s).sort()).toEqual(['c1', 'c2'])
  })

  it('unlink removes only the link; unlinking an unlinked client changes nothing', () => {
    const s = applyLinkChange(EMPTY, { kind: 'link', clientId: 'c1', lead: 'Alpha Diner', how: 'created' }, 'a', T1)
    expect(applyLinkChange(s, { kind: 'unlink', clientId: 'c1' }, 'a', T2).links).toEqual({})
    expect(applyLinkChange(s, { kind: 'unlink', clientId: 'c9' }, 'a', T2)).toBe(s)
  })

  it('"Not a GTM lead" is refused for a linked client and is idempotent', () => {
    const s = applyLinkChange(EMPTY, { kind: 'link', clientId: 'c1', lead: 'Alpha Diner', how: 'created' }, 'a', T1)
    expect(() => applyLinkChange(s, { kind: 'not_gtm', clientId: 'c1' }, 'a', T2)).toThrow(/Unlink it first/)
    const m = applyLinkChange(EMPTY, { kind: 'not_gtm', clientId: 'c2' }, 'a', T1)
    expect(applyLinkChange(m, { kind: 'not_gtm', clientId: 'c2' }, 'b', T2)).toBe(m)
  })

  it('logged sets loggedAt on a link only', () => {
    const s = applyLinkChange(EMPTY, { kind: 'link', clientId: 'c1', lead: 'Alpha Diner', how: 'created' }, 'a', T1)
    const logged = applyLinkChange(s, { kind: 'logged', clientId: 'c1', lead: 'alpha diner' }, 'a', T2)
    expect(logged.links.c1.loggedAt).toBe(T2)
    expect(applyLinkChange(logged, { kind: 'logged', clientId: 'c1', lead: 'Alpha Diner' }, 'a', T1)).toBe(logged)
    // Relinked to another lead while the line was being written: not marked.
    expect(applyLinkChange(s, { kind: 'logged', clientId: 'c1', lead: 'Beta Bakes' }, 'a', T2)).toBe(s)
    expect(() => applyLinkChange(s, { kind: 'logged', clientId: 'c9', lead: 'X' }, 'a', T2)).toThrow(LinkInputError)
  })
})

describe('stored value', () => {
  it('round-trips and treats a missing row as empty', () => {
    let s = applyLinkChange(EMPTY, { kind: 'link', clientId: 'c1', lead: 'Alpha Diner', how: 'created' }, 'a', T1)
    s = applyLinkChange(s, { kind: 'not_gtm', clientId: 'c2' }, 'a', T1)
    expect(parseLinkStore(serializeLinkStore(s))).toEqual(s)
    expect(parseLinkStore(null)).toEqual(EMPTY)
    expect(parseLinkStore('  ')).toEqual(EMPTY)
  })

  it('throws on a value it cannot read, so it is never overwritten', () => {
    expect(() => parseLinkStore('{oops')).toThrow(/could not be read/)
    expect(() => parseLinkStore('[]')).toThrow(/could not be read/)
    expect(() => parseLinkStore('7')).toThrow(/could not be read/)
  })

  it('drops links with no lead and unknown "how"', () => {
    const v = parseLinkStore(JSON.stringify({ links: { a: { lead: '' }, b: { lead: 'X', how: 'magic' } }, notGtm: 5 }))
    expect(Object.keys(v.links)).toEqual(['b'])
    expect(v.links.b.how).toBe('linked')
    expect(v.notGtm).toEqual({})
  })
})

describe('lists', () => {
  it('pilotsToSetUp: Pilot and Paid leads with no client, in Sheet order', () => {
    const leads = [lead('Alpha Diner'), lead('Beta Bakes', 'Demo conducted'), lead('Gamma Grill', ' pilot '), lead('Delta Dosa', 'Paid'), lead('Eta Eats', 'Parked')]
    const s = applyLinkChange(EMPTY, { kind: 'link', clientId: 'c1', lead: 'Alpha Diner', how: 'linked' }, 'a', T1)
    expect(pilotsToSetUp(leads, s).map((l) => l.brand)).toEqual(['Gamma Grill', 'Delta Dosa'])
    expect(pilotsToSetUp(leads, EMPTY).map((l) => l.brand)).toEqual(['Alpha Diner', 'Gamma Grill', 'Delta Dosa'])
  })

  it('newInOps: hand-made since the date, active, not a sub-group, unlinked, not marked; newest first', () => {
    const clients = [
      client('old', 'Old Cafe Co', { createdAt: '2026-10-31T23:00:00.000Z' }),
      client('hub', 'Paid One', { fromHubspot: true }),
      client('gone', 'Gone One', { status: 'Inactive' }),
      client('child', 'Alpha Diner - Payroll Group', { hasParent: true }),
      client('linked', 'Linked One'),
      client('marked', 'Marked One'),
      client('a', 'First New', { createdAt: '2026-11-02T08:00:00.000Z' }),
      client('b', 'Second New', { createdAt: '2026-12-01T08:00:00.000Z' }),
      client('nodate', 'No Date', { createdAt: null }),
    ]
    let s = applyLinkChange(EMPTY, { kind: 'link', clientId: 'linked', lead: 'X', how: 'linked' }, 'a', T1)
    s = applyLinkChange(s, { kind: 'not_gtm', clientId: 'marked' }, 'a', T1)
    expect(newInOps(clients, s).map((c) => c.id)).toEqual(['b', 'a'])
  })
})

describe('name matching', () => {
  it('Amore Gelato ranks Amore Jayanagar first', () => {
    const clients = [
      client('x', 'Gelato Mio', { createdAt: '2026-12-01T00:00:00.000Z' }),
      client('amore', 'Amore Jayanagar'),
      client('y', 'Brew House'),
    ]
    expect(suggestClients('Amore Gelato', clients)[0]?.id).toBe('amore')
  })

  it('drops noise words and short words', () => {
    expect(nameWords('The Alpha Foods Pvt. Ltd, Bengaluru')).toEqual(['alpha'])
    expect(nameWords('Cafe & Kitchen')).toEqual([])
  })

  it('scores', () => {
    expect(nameScore('Alpha Diner', 'alpha diner pvt ltd')).toBe(1)
    expect(nameScore('Beta Bakes', 'Gamma Grill')).toBe(0)
    expect(nameScore('Cafe Delhi', 'Cafe Mumbai')).toBe(0) // only noise words
    expect(nameScore('Royal Chocolates', 'Chocolate Queens')).toBe(0.5) // prefix match on a long word
  })

  it('suggestClients keeps only real matches, at most 3', () => {
    const clients = ['Alpha One', 'Alpha Two', 'Alpha Three', 'Alpha Four', 'Zeta'].map((n, i) => client(`c${i}`, n))
    expect(suggestClients('Alpha', clients)).toHaveLength(3)
    expect(suggestClients('Omega', clients)).toEqual([])
  })

  it('suggestLeads puts Pilot leads first on a tie', () => {
    const leads = [lead('Alpha Diner', 'Parked', 2), lead('Alpha Grill', 'Pilot', 3)]
    expect(suggestLeads('Alpha Diner', leads).map((l) => l.row)).toEqual([2, 3])
    expect(suggestLeads('Alpha', leads).map((l) => l.row)).toEqual([3, 2])
  })

  it('duplicateOf uses the HubSpot sync rule', () => {
    const clients = [client('c1', 'Alpha Diner Koramangala'), client('c2', 'Beta')]
    expect(duplicateOf('alpha diner', clients)?.id).toBe('c1')
    expect(duplicateOf('Amore Gelato', [client('a', 'Amore Jayanagar')])).toBeNull()
  })

  it('sheetLine', () => {
    expect(sheetLine('Alpha Diner', 'Asha')).toBe('Set up in Shadow Ops as Alpha Diner (accountant Asha).')
    expect(sheetLine('Alpha Diner', null)).toBe('Set up in Shadow Ops as Alpha Diner.')
  })
})
