// Server only. Where Shadow GTM gets its data. The real source is not chosen yet, so for now the pages show a fixed,
// made-up sample set (lib/gtm/sample.ts), clearly marked as sample. Changes made on screen stay in that browser tab
// until it reloads, and nothing is sent anywhere: no outside app, no password, no database.
import 'server-only'
import { normaliseCrmData } from './logic'
import { SAMPLE_CRM } from './sample'
import type { CrmData } from './types'

export const GTM_NOT_CONNECTED = 'Shadow GTM is not connected to real data yet, so this does not work yet. The screens show sample data.'

export async function getGtmData(): Promise<CrmData> {
  return normaliseCrmData({ ...SAMPLE_CRM, sample: true, live: false, snapshot: new Date().toISOString() })
}
