import 'server-only'
import type { ClientMessageView } from '@/lib/client-messages/ledger'
import type { TellPerson } from '@/lib/client-messages/job'
import { cardAttachment, clientMessageCard, formatSendAt, MESSAGE_NOT_SENT, MESSAGE_UNCONFIRMED } from './cards'
import { defaultConnector } from './connector'
import { siteUrl } from './env'
import type { TeamsConnector } from './types'

// Tells the person who wrote a client message how it ended: updates their card and sends a short note in the same 1:1
// chat (specs/client-messages.md). The clicks are handled in bot.ts (handleClientMessageAction).

const NOTE_CHARS = 80

/** The note for the person, or null when the card alone is enough (an unanswered card without a chosen time). */
export function endNote(m: ClientMessageView): string | null {
  const line = m.text.replace(/\s+/g, ' ')
  const about = `"${line.length > NOTE_CHARS ? `${line.slice(0, NOTE_CHARS).trimEnd()}...` : line}"`
  switch (m.status) {
    case 'sent':
      return `Sent to ${m.clientName} on WhatsApp: ${about}`
    case 'unconfirmed':
      return `Message to ${m.clientName}: ${about}. ${MESSAGE_UNCONFIRMED}`
    case 'not_sent':
      return `Not sent to ${m.clientName}: ${about}. Reason: ${MESSAGE_NOT_SENT[m.reason ?? 'late']}`
    case 'expired':
      return m.sendAt ? `Not sent to ${m.clientName}: ${about}. It was not approved before ${formatSendAt(m.sendAt)}.` : null
    default:
      return null
  }
}

/** Throws when the note could not be posted, so a later run tries again. A card that cannot be updated is only logged. */
export function teamsTellPerson(
  deps: { connector?: TeamsConnector | null; siteUrl?: string; now?: () => Date } = {},
): TellPerson {
  return async (m) => {
    if (!m.chat) return
    const c = 'connector' in deps ? deps.connector : defaultConnector()
    if (!c) throw new Error('the Teams bot is not configured')
    const { serviceUrl, conversationId, activityId } = m.chat
    if (activityId) {
      const now = (deps.now ?? (() => new Date()))()
      try {
        await c.update(serviceUrl, conversationId, activityId, cardAttachment(clientMessageCard(m, { siteUrl: deps.siteUrl ?? siteUrl(), now })))
      } catch (e) {
        console.error('[client messages] card update failed:', e instanceof Error ? e.message : String(e))
      }
    }
    const note = endNote(m)
    if (note) await c.send(serviceUrl, conversationId, { type: 'message', text: note, textFormat: 'plain' })
  }
}
