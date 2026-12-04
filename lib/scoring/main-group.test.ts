import { describe, expect, it } from 'vitest'
import { mainGroupsOnly } from './main-group'

const row = (client_id: string, parent_client_id: string | null, council_enabled: boolean) => ({ client_id, parent_client_id, council_enabled })

describe('mainGroupsOnly', () => {
  it('keeps parents and drops their sub-groups', () => {
    const rows = [row('nave', null, true), row('br-sales', 'nave', false), row('br-admin', 'nave', false), row('solo', null, false)]
    expect(mainGroupsOnly(rows).map((r) => r.client_id)).toEqual(['nave', 'solo'])
  })

  it('scores a sub-group that is the main group (Leapmile) instead of its parent', () => {
    const rows = [row('leapmile', null, false), row('leapmile-accounting', 'leapmile', true)]
    expect(mainGroupsOnly(rows).map((r) => r.client_id)).toEqual(['leapmile-accounting'])
  })

  it('scores both groups when the parent and a sub-group are main groups (A and F)', () => {
    const rows = [row('anf', null, true), row('anf-mysore', 'anf', true), row('anf-other', 'anf', false)]
    expect(mainGroupsOnly(rows).map((r) => r.client_id)).toEqual(['anf', 'anf-mysore'])
  })
})
