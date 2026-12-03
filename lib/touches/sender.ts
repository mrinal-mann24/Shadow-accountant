import 'server-only'
import { maskForModel } from './classify'
import { defaultConnector } from '@/lib/teams/connector'
import { appUserByEmail } from '@/lib/teams/identity'
import { loadRoutes, type RoutingDeps, type Routes } from '@/lib/teams/routing'
import { supabaseTeamsStore } from '@/lib/teams/store'
import type { ResolveUser, TeamsConnector } from '@/lib/teams/types'

// Where an automatic touch goes. live: the client's WhatsApp group through Periskope, from the senior's office number.
// shadow: a plain note to the client's senior accountant in Teams (trial; nothing reaches the client).
// Errors never carry the API key, phone numbers or response bodies. Spec: specs/touches-v1.md (Modes and switches).

export type TouchSend = {
  clientId: string
  clientName: string
  vaId: string | null
  /** clients.whatsapp_group_id, without or with the '@g.us' suffix. */
  groupId: string
  /** The senior's office number, digits with country code 91. */
  officeNumber: string | null
  /** The automatic message. */
  text: string
  /** The client message it answers (raw). Only the shadow note shows it, masked. */
  clientText: string
}

export interface TouchSender {
  send(t: TouchSend): Promise<{ status: 'sent' | 'shadow'; providerId?: string }>
  /** A run-level problem that would fail every send (missing key, bot not configured), or null. Checked before claiming. */
  check?(): string | null
}

export const PERISKOPE_SEND_URL = 'https://api.periskope.app/v1/message/send'
export const PERISKOPE_TIMEOUT_MS = 15_000
/** Characters of the client message shown in the shadow note. */
export const SHADOW_CLIENT_CHARS = 200

const OFFICE_NUMBER = /^91\d{10}$/
const GROUP_ID = /^[0-9][0-9-]{5,60}$/

function periskopeKey(explicit?: string): string {
  return (explicit ?? process.env.PERISKOPE_API_KEY ?? '').trim()
}

/** The WhatsApp chat id Periskope expects for a group. Throws on anything that does not look like a group id. */
export function groupChatId(groupId: string): string {
  const id = groupId.trim().replace(/@g\.us$/i, '')
  if (!GROUP_ID.test(id)) throw new Error('periskope: the client has no valid WhatsApp group id')
  return `${id}@g.us`
}

export function periskopeSender(o: { apiKey?: string; fetch?: typeof fetch; timeoutMs?: number } = {}): TouchSender {
  const doFetch = o.fetch ?? fetch
  const timeoutMs = o.timeoutMs ?? PERISKOPE_TIMEOUT_MS
  return {
    check() {
      return periskopeKey(o.apiKey) ? null : 'PERISKOPE_API_KEY is not set'
    },

    async send(t) {
      const key = periskopeKey(o.apiKey)
      if (!key) throw new Error('periskope: PERISKOPE_API_KEY is not set')
      if (!t.officeNumber || !OFFICE_NUMBER.test(t.officeNumber)) {
        throw new Error('periskope: no office number for the client\'s senior accountant (settings team_members.office_numbers)')
      }
      if (!t.groupId) throw new Error('periskope: the client has no WhatsApp group id')
      const chatId = groupChatId(t.groupId)
      if (!t.text.trim()) throw new Error('periskope: empty message')

      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      let res: Response
      try {
        res = await doFetch(PERISKOPE_SEND_URL, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${key}`,
            'x-phone': t.officeNumber,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ chat_id: chatId, message: t.text }),
          signal: controller.signal,
        })
      } catch (e) {
        const timedOut = controller.signal.aborted || (e instanceof Error && e.name === 'AbortError')
        throw new Error(timedOut ? `periskope: no answer within ${timeoutMs / 1000} s` : 'periskope: network error')
      } finally {
        clearTimeout(timer)
      }
      if (!res.ok) throw new Error(`periskope: send failed with status ${res.status}`)
      const json = (await res.json().catch(() => ({}))) as { unique_id?: unknown }
      const providerId = typeof json.unique_id === 'string' && json.unique_id ? json.unique_id : undefined
      return providerId ? { status: 'sent', providerId } : { status: 'sent' }
    },
  }
}

/** The client's words for the shadow note: credentials and tax ids hidden, one line, at most SHADOW_CLIENT_CHARS. */
export function shadowClientText(text: string): string {
  // Same masking as model input: credentials, tax ids, phone numbers, emails, codes and long numbers.
  const masked = maskForModel(text).replace(/\s+/g, ' ').trim()
  return masked.length > SHADOW_CLIENT_CHARS ? `${masked.slice(0, SHADOW_CLIENT_CHARS).trimEnd()}...` : masked
}

export function shadowNote(t: Pick<TouchSend, 'clientName' | 'clientText' | 'text'>): string {
  return `Trial (not sent to the client). ${t.clientName} wrote: "${shadowClientText(t.clientText)}". Shadow would reply: "${t.text}"`
}

export type TeamsShadowDeps = {
  store?: RoutingDeps['store']
  resolveUser?: ResolveUser
  /** null: the bot is not configured. Omitted: defaultConnector(). */
  connector?: TeamsConnector | null
}

/** Posts the would-be WhatsApp message to the senior accountant's Teams 1:1 chat (or linked channel). */
export function teamsShadowSender(deps: TeamsShadowDeps = {}): TouchSender {
  const connector = (): TeamsConnector | null => ('connector' in deps ? (deps.connector ?? null) : defaultConnector())
  let routes: Promise<Routes> | null = null
  const getRoutes = () => {
    if (!routes) {
      routes = loadRoutes({ store: deps.store ?? supabaseTeamsStore(), resolveUser: deps.resolveUser ?? appUserByEmail })
      routes.catch(() => {
        routes = null
      })
    }
    return routes
  }
  return {
    check() {
      return connector() ? null : 'the Teams bot is not configured (TEAMS_BOT_*)'
    },

    async send(t) {
      const c = connector()
      if (!c) throw new Error('teams: the Teams bot is not configured')
      const r = await getRoutes()
      const target = r.accountant(t.vaId)
      if (!target) {
        throw new Error(
          r.lookupFailed ? 'teams: a Teams role lookup failed, no chat for the accountant' : 'teams: no Teams chat for the client\'s accountant',
        )
      }
      await c.send(target.serviceUrl, target.id, { type: 'message', text: shadowNote(t), textFormat: 'plain' })
      return { status: 'shadow' }
    },
  }
}
