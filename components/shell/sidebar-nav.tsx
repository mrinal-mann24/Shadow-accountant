'use client'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import {
  BookOpen,
  Building,
  Building2,
  Megaphone,
  CalendarRange,
  Funnel,
  Handshake,
  HeartPulse,
  House,
  Inbox,
  MessagesSquare,
  Server,
  Sparkles,
  SquareKanban,
  Ticket,
  TrendingUp,
  UserCog,
  UserRoundCheck,
  UsersRound,
  type LucideIcon,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { GTM_HOME, isActive, workspaceOf, type NavIcon, type NavItem, type Workspace } from './nav'

const ICONS: Record<NavIcon, LucideIcon> = {
  home: House,
  clients: Building,
  tickets: Ticket,
  ask: Sparkles,
  team: UsersRound,
  assignment: UserRoundCheck,
  users: UserCog,
  system: Server,
  issues: Inbox,
  board: SquareKanban,
  funnel: Funnel,
  weekly: CalendarRange,
  likely: TrendingUp,
  partners: Handshake,
  nonrest: Building2,
  social: Megaphone,
  chat: MessagesSquare,
  sentiment: HeartPulse,
  stages: BookOpen,
}

/**
 * Left nav. Admins and Engineers also get gtmItems: a Shadow OPS / Shadow GTM switch on top, and the menu of
 * whichever workspace the current page belongs to.
 */
export function SidebarNav({
  items,
  gtmItems = null,
  orientation = 'vertical',
}: {
  items: NavItem[]
  gtmItems?: NavItem[] | null
  orientation?: 'vertical' | 'horizontal'
}) {
  const pathname = usePathname()
  const workspace: Workspace = gtmItems ? workspaceOf(pathname) : 'ops'
  const shown = workspace === 'gtm' && gtmItems ? gtmItems : items
  const vertical = orientation === 'vertical'
  return (
    <div className="flex flex-col gap-3">
      {gtmItems && <WorkspaceSwitch current={workspace} />}
      <nav aria-label={workspace === 'gtm' ? 'Shadow GTM' : 'Main'} className={cn('flex gap-0.5', vertical ? 'flex-col' : 'overflow-x-auto')}>
        {shown.map((item) => {
          const Icon = ICONS[item.icon]
          const active = isActive(pathname, item.href, shown)
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex h-10 shrink-0 items-center gap-2.5 rounded-[10px] px-2.5 text-sm whitespace-nowrap transition-colors duration-200',
                active ? 'bg-primary-soft font-medium text-accent-foreground' : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
              )}
            >
              <Icon className="size-[17px]" aria-hidden />
              {item.label}
            </Link>
          )
        })}
      </nav>
    </div>
  )
}

function WorkspaceSwitch({ current }: { current: Workspace }) {
  const opts: { key: Workspace; label: string; href: string; hint: string }[] = [
    { key: 'ops', label: 'Shadow OPS', href: '/home', hint: 'VA practice: clients, tickets, team' },
    { key: 'gtm', label: 'Shadow GTM', href: GTM_HOME, hint: 'Restaurant sales pipeline (Neo CRM)' },
  ]
  return (
    <div role="group" aria-label="Workspace" className="grid grid-cols-2 gap-1 rounded-xl bg-secondary p-1">
      {opts.map((o) => {
        const on = o.key === current
        return (
          <Link
            key={o.key}
            href={o.href}
            title={o.hint}
            aria-current={on ? 'true' : undefined}
            className={cn(
              'flex h-8 items-center justify-center rounded-[9px] px-2 text-[13px] whitespace-nowrap transition-colors duration-200',
              on ? 'bg-card font-semibold text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {o.label}
          </Link>
        )
      })}
    </div>
  )
}
