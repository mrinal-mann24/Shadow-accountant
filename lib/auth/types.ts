// Shared auth types. Safe to import from client and server code.

export type Role = 'senior_accountant' | 'intern' | 'admin' | 'engineer'

export const ROLES: readonly Role[] = ['senior_accountant', 'intern', 'admin', 'engineer']

export const ROLE_LABELS: Record<Role, string> = {
  senior_accountant: 'Senior Accountant',
  intern: 'Intern',
  admin: 'Admin',
  engineer: 'Engineer',
}

export type AppUser = {
  id: string
  email: string
  name: string
  role: Role
  vaId: string | null
  /**
   * Interns only: the clients they may see (their clients from settings 'team_members' plus those clients'
   * sub-groups). Interns have no vaId, so this list is their whole scope; empty means no clients.
   */
  clientIds?: string[]
  /** Set only while an engineer is using "view as". The user is then scoped as that accountant and is read-only. */
  viewingAs?: { vaId: string; name: string }
}

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value)
}

/** Senior accountants and interns: people who work their own clients (as opposed to admins and engineers). */
export function isAccountantRole(role: Role): role is 'senior_accountant' | 'intern' {
  return role === 'senior_accountant' || role === 'intern'
}
