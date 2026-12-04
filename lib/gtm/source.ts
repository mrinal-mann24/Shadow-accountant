// Server only. Shadow GTM's data comes straight from the "Restaurant Neo CRM (master)" Google Sheet, the source of
// truth (lib/gtm/google.ts reads it with a service account). Every page load and Refresh reads the Sheet again; Shadow
// keeps no copy. lib/gtm/sheet-read.ts turns the raw tabs into what the screens show.
import 'server-only'
import { readTabs } from './google'
import { crmFromSheet, TAB_NAMES } from './sheet-read'
import type { CrmData } from './types'

/** Chat and Draft need an AI over the Sheet, which is planned separately. */
export const GTM_AI_LATER = 'Chat and Draft are not switched on yet in Shadow GTM. The rest of the CRM works on the live Sheet.'

export async function getGtmData(): Promise<CrmData> {
  const [leads, partners, sentiment, nonRestaurant, social] = await readTabs([TAB_NAMES.leads, TAB_NAMES.partners, TAB_NAMES.sentiment, TAB_NAMES.nonRestaurant, TAB_NAMES.social])
  return crmFromSheet({ leads, partners, sentiment, nonRestaurant, social }, new Date())
}

/** Sheet1 as a raw grid (header row first), read fresh just before a write. */
export async function getLeadGrid(): Promise<string[][]> {
  const [leads] = await readTabs([TAB_NAMES.leads])
  return leads
}
