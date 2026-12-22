import type { User } from '@supabase/supabase-js'
import { describe, expect, it } from 'vitest'
import type { InternRecord } from '@/lib/team/members'
import { appUserByEmailWith, type IdentityDeps } from './identity'

const interns: InternRecord[] = [{ name: 'Sofiya', email: 'sofiya@example.com', seniorVaId: 'va1', clientIds: ['c4'] }]

function deps(users: User[] = [], withInterns = true): IdentityDeps {
  return {
    loadVas: async () => [{ va_id: 'va1', va_name: 'Ajith', email: 'ajith@example.com' }],
    listUsers: async () => users,
    ...(withInterns ? { loadInterns: async () => interns, expandClients: async (ids: readonly string[]) => [...ids, 'c4-sub'] } : {}),
  }
}

describe('appUserByEmailWith for interns', () => {
  it('resolves an intern by Teams email, with their clients and sub-groups', async () => {
    expect(await appUserByEmailWith(deps(), 'Sofiya@Example.com')).toMatchObject({
      role: 'intern',
      vaId: null,
      name: 'Sofiya',
      clientIds: ['c4', 'c4-sub'],
    })
  })

  it('gives no intern access without the intern lookup, and keeps seniors as before', async () => {
    expect(await appUserByEmailWith(deps([], false), 'sofiya@example.com')).toBeNull()
    expect(await appUserByEmailWith(deps(), 'ajith@example.com')).toMatchObject({ role: 'senior_accountant', vaId: 'va1' })
  })

  it('a failed intern read means no access in the bot, but an error for the card jobs (strictInterns)', async () => {
    const broken: IdentityDeps = { ...deps(), loadInterns: async () => { throw new Error('settings down') } }
    expect(await appUserByEmailWith(broken, 'sofiya@example.com')).toBeNull()
    await expect(appUserByEmailWith({ ...broken, strictInterns: true }, 'sofiya@example.com')).rejects.toThrow('settings down')
    const noFamily: IdentityDeps = { ...deps(), expandClients: async () => { throw new Error('clients down') }, strictInterns: true }
    await expect(appUserByEmailWith(noFamily, 'sofiya@example.com')).rejects.toThrow('clients down')
  })
})
