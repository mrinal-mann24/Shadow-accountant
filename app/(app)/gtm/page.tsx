import { redirect } from 'next/navigation'
import { GTM_HOME } from '@/components/shell/nav'

// /gtm opens the Kanban, Shadow GTM's first page. The layout checks the role first.
export default function GtmIndex() {
  redirect(GTM_HOME)
}
