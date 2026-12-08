import { describe, expect, it } from 'vitest'
import type { AppUser } from '@/lib/auth/types'
import { gtmNavForUser, isActive, navForUser, workspaceOf } from './nav'

const base: AppUser = { id: '1', email: 'a@x.com', name: 'A', role: 'senior_accountant', vaId: 'va-1' }
const labels = (u: AppUser) => navForUser(u).map((i) => i.label)

describe('navForUser', () => {
  it('senior accountant: Home, Clients, Tickets, Ask Shadow, My issues', () => {
    expect(labels(base)).toEqual(['Home', 'Clients', 'Tickets', 'Ask Shadow', 'My issues'])
  })
  it('intern gets the same, with My issues', () => {
    expect(labels({ ...base, role: 'intern', vaId: null })).toEqual(['Home', 'Clients', 'Tickets', 'Ask Shadow', 'My issues'])
  })
  it('admin adds Team, Assignment, Users and roles and Issues', () => {
    expect(labels({ ...base, role: 'admin' })).toEqual(['Home', 'Clients', 'Tickets', 'Ask Shadow', 'Team', 'Assignment', 'Users and roles', 'Issues'])
  })
  it('engineer adds Team, Issues and System', () => {
    expect(labels({ ...base, role: 'engineer' })).toEqual(['Home', 'Clients', 'Tickets', 'Ask Shadow', 'Team', 'Issues', 'System'])
  })
  it('engineer viewing as an accountant gets the accountant nav', () => {
    const viewing: AppUser = { ...base, role: 'senior_accountant', viewingAs: { vaId: 'va-1', name: 'P' } }
    expect(labels(viewing)).toEqual(['Home', 'Clients', 'Tickets', 'Ask Shadow', 'My issues'])
  })
  it('Issues and My issues both open /issues', () => {
    expect(navForUser(base).at(-1)?.href).toBe('/issues')
    expect(navForUser({ ...base, role: 'engineer' }).find((i) => i.label === 'Issues')?.href).toBe('/issues')
  })
})

describe('Shadow GTM', () => {
  it('only Admins and Engineers get the GTM pages', () => {
    expect(gtmNavForUser({ ...base, role: 'admin' })?.[0].href).toBe('/gtm/board')
    expect(gtmNavForUser({ ...base, role: 'engineer' })).toHaveLength(10)
    expect(gtmNavForUser(base)).toBeNull()
    expect(gtmNavForUser({ ...base, role: 'intern' })).toBeNull()
  })
  it('none while an engineer views as an accountant', () => {
    expect(gtmNavForUser({ ...base, role: 'engineer', viewingAs: { vaId: 'va-1', name: 'P' } })).toBeNull()
  })
  it('workspace follows the path', () => {
    expect(workspaceOf('/gtm/board')).toBe('gtm')
    expect(workspaceOf('/gtm')).toBe('gtm')
    expect(workspaceOf('/gtmx')).toBe('ops')
    expect(workspaceOf('/home')).toBe('ops')
  })
})

describe('isActive', () => {
  const items = navForUser({ ...base, role: 'admin' })
  it('matches the page and its children', () => {
    expect(isActive('/clients', '/clients', items)).toBe(true)
    expect(isActive('/clients/abc', '/clients', items)).toBe(true)
    expect(isActive('/clientsx', '/clients', items)).toBe(false)
  })
  it('does not mark Team active on Assignment or Users and roles', () => {
    expect(isActive('/admin/users', '/admin', items)).toBe(false)
    expect(isActive('/admin/assignment', '/admin', items)).toBe(false)
    expect(isActive('/admin/assignment', '/admin/assignment', items)).toBe(true)
    expect(isActive('/admin/users', '/admin/users', items)).toBe(true)
    expect(isActive('/admin', '/admin', items)).toBe(true)
  })
})
