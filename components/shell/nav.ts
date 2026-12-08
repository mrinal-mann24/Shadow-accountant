// Left nav per role. Pure, so it is unit tested. Routes belong to the UI agents (see docs/agents/notes/auth.md).
import type { AppUser } from '@/lib/auth/types'

export type NavIcon =
  | 'home' | 'clients' | 'tickets' | 'ask' | 'team' | 'assignment' | 'users' | 'system' | 'issues'
  | 'board' | 'funnel' | 'weekly' | 'likely' | 'partners' | 'nonrest' | 'social' | 'chat' | 'sentiment' | 'stages'
export type NavItem = { href: string; label: string; icon: NavIcon }

/** Shadow OPS is the VA practice (the main app). Shadow GTM is the restaurant sales CRM, for Admins and Engineers. */
export type Workspace = 'ops' | 'gtm'
export const GTM_HOME = '/gtm/board'

const GTM: NavItem[] = [
  { href: '/gtm/board', label: 'Kanban', icon: 'board' },
  { href: '/gtm/funnel', label: 'Funnel', icon: 'funnel' },
  { href: '/gtm/weekly', label: 'Weekly', icon: 'weekly' },
  { href: '/gtm/likely', label: 'Likely to convert', icon: 'likely' },
  { href: '/gtm/partners', label: 'Channel partners', icon: 'partners' },
  { href: '/gtm/non-restaurant', label: 'Non-restaurant', icon: 'nonrest' },
  { href: '/gtm/social', label: 'Social agitation', icon: 'social' },
  { href: '/gtm/chat', label: 'Chat', icon: 'chat' },
  { href: '/gtm/sentiment', label: 'Sentiment', icon: 'sentiment' },
  { href: '/gtm/stages', label: 'Stage guide', icon: 'stages' },
]

/** GTM pages, or null when the user may not see Shadow GTM (also null while viewing as an accountant). */
export function gtmNavForUser(user: AppUser): NavItem[] | null {
  return !user.viewingAs && (user.role === 'admin' || user.role === 'engineer') ? GTM : null
}

export function workspaceOf(pathname: string): Workspace {
  return pathname === '/gtm' || pathname.startsWith('/gtm/') ? 'gtm' : 'ops'
}

const ACCOUNTANT: NavItem[] = [
  { href: '/home', label: 'Home', icon: 'home' },
  { href: '/clients', label: 'Clients', icon: 'clients' },
  { href: '/tickets', label: 'Tickets', icon: 'tickets' },
  { href: '/ask', label: 'Ask Shadow', icon: 'ask' },
]
const TEAM: NavItem = { href: '/admin', label: 'Team', icon: 'team' }
const ASSIGNMENT: NavItem = { href: '/admin/assignment', label: 'Assignment', icon: 'assignment' }
const USERS: NavItem = { href: '/admin/users', label: 'Users and roles', icon: 'users' }
const SYSTEM: NavItem = { href: '/engineer', label: 'System', icon: 'system' }
// Shadow Issues (bugs and ideas about Shadow itself): Admins and Engineers see all, everyone else what they raised.
const ISSUES: NavItem = { href: '/issues', label: 'Issues', icon: 'issues' }
const MY_ISSUES: NavItem = { href: '/issues', label: 'My issues', icon: 'issues' }

/** An engineer viewing as an accountant has role senior_accountant, so gets the accountant nav. */
export function navForUser(user: AppUser): NavItem[] {
  switch (user.role) {
    case 'admin':
      return [...ACCOUNTANT, TEAM, ASSIGNMENT, USERS, ISSUES]
    case 'engineer':
      return [...ACCOUNTANT, TEAM, ISSUES, SYSTEM]
    default:
      return [...ACCOUNTANT, MY_ISSUES]
  }
}

/** Active when on the item's page or below it; '/admin' is not active on '/admin/users' (its own item). */
export function isActive(pathname: string, href: string, items: readonly NavItem[]): boolean {
  if (pathname !== href && !pathname.startsWith(href + '/')) return false
  return !items.some((i) => i.href !== href && i.href.startsWith(href + '/') && (pathname === i.href || pathname.startsWith(i.href + '/')))
}
