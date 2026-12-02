import { describe, expect, it } from 'vitest'
import { canSeeAllClients, resolveAppUser, type AuthIdentity } from './roles'
import { isAccountantRole, isRole, ROLE_LABELS } from './types'

const id = (over: Partial<AuthIdentity> = {}): AuthIdentity => ({ id: 'u1', email: 'smriti@example.com', name: null, appRole: undefined, ...over })
const smriti = { name: 'Smriti', clientIds: ['c1', 'c1-sub'] }
const va = { va_id: 'va1', va_name: 'Puneeth', email: 'puneeth@example.com' }

describe('intern role resolution', () => {
  it('makes a team_members email an intern scoped to its clients, with no accountant id', () => {
    const u = resolveAppUser(id(), null, smriti)
    expect(u).toEqual({ id: 'u1', email: 'smriti@example.com', name: 'Smriti', role: 'intern', vaId: null, clientIds: ['c1', 'c1-sub'] })
    expect(canSeeAllClients(u!)).toBe(false)
  })

  it('keeps the Microsoft display name when there is one', () => {
    expect(resolveAppUser(id({ name: 'Smriti Vinay' }), null, smriti)?.name).toBe('Smriti Vinay')
  })

  it('lets a vas match win over an intern entry (senior accountant)', () => {
    expect(resolveAppUser(id(), va, smriti)).toMatchObject({ role: 'senior_accountant', vaId: 'va1' })
  })

  it('lets an explicit role win, and gives no clients to an explicit intern with no entry', () => {
    expect(resolveAppUser(id({ appRole: 'admin' }), null, smriti)).toMatchObject({ role: 'admin', vaId: null })
    expect(resolveAppUser(id({ appRole: 'admin' }), null, smriti)?.clientIds).toBeUndefined()
    expect(resolveAppUser(id({ appRole: 'intern' }), va, null)).toMatchObject({ role: 'intern', vaId: null, clientIds: [] })
  })

  it('gives no access to an email that is in neither list', () => {
    expect(resolveAppUser(id(), null, null)).toBeNull()
  })

  it('knows the role and its label', () => {
    expect(isRole('intern')).toBe(true)
    expect(ROLE_LABELS.intern).toBe('Intern')
    expect(isAccountantRole('intern')).toBe(true)
    expect(isAccountantRole('senior_accountant')).toBe(true)
    expect(isAccountantRole('admin')).toBe(false)
  })
})
