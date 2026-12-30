import 'server-only'
import { randomUUID } from 'node:crypto'
import { ForbiddenError } from '@/lib/auth/roles'
import type { AppUser } from '@/lib/auth/types'
import {
  addDraft,
  approve,
  attachChat,
  cancel,
  getMessage,
  isEnabled,
  isRequester,
  type Change,
  type ChatRef,
  type ClientMessageView,
} from '@/lib/client-messages/ledger'
import { cleanMessageText, ClientMessageError, messageTextProblem, sendableNow, sendTime, ALLOWED_TIMES } from '@/lib/client-messages/rules'
import { changeMessages, NOT_SAVED, supabaseClientMessageStore, type ClientMessageStore, type MessageClient } from '@/lib/client-messages/store'
import { sendingProblem } from '@/lib/client-messages/sending'
import { createAdminSupabase } from '@/lib/supabase/admin'
import { groupChatId } from '@/lib/touches/sender'
import { assertCanMutate, canAccessClient } from './scope'

// A WhatsApp message to a client that a person wrote in the Teams chat (specs/client-messages.md). Scoped by the
// signed-in user: the client's senior accountant or intern, or an Admin. These only record the draft and the answer in
// settings 'client_messages'; the client-messages job sends.

const MAY_SEND = ['senior_accountant', 'intern', 'admin'] as const

export const MESSAGE_NOT_FOUND = 'This message was not found. Ask Shadow again.'
export const NOT_ON_FOR_CLIENT = 'Sending messages is not switched on for this client yet. Please message the client yourself.'
const CLIENT_INACTIVE = 'This client is inactive in Shadow, so no message can be sent.'
const NO_GROUP = 'This client has no WhatsApp group in Shadow, so no message can be sent.'
const GROUP_CHANGED = 'The WhatsApp group of this client has changed since this card was made. Cancel it and ask Shadow again.'

type Db = ReturnType<typeof createAdminSupabase>

async function blocked(store: ClientMessageStore, client: MessageClient): Promise<string | null> {
  const off = sendingProblem()
  if (off) return off
  if (!isEnabled(await store.enabled(), client.id)) return NOT_ON_FOR_CLIENT
  if (!client.active) return CLIENT_INACTIVE
  return hasGroup(client.groupId) ? null : NO_GROUP
}

/** The sender refuses anything else, so it must not get as far as an approval. */
function hasGroup(groupId: string | null): boolean {
  try {
    return !!groupId && !!groupChatId(groupId)
  } catch {
    return false
  }
}

/** The client, when this user may message it. Throws ForbiddenError. */
async function clientFor(db: Db, store: ClientMessageStore, user: AppUser, clientId: string): Promise<MessageClient> {
  assertCanMutate(user, [...MAY_SEND])
  const client = (await canAccessClient(db, user, clientId)) ? await store.client(clientId) : null
  if (!client) throw new ForbiddenError()
  return client
}

/** For Ask Shadow's proposeClientMessage: the group this client's message would go to, and why it could not go (or null). */
export async function clientMessageTarget(user: AppUser, clientId: string): Promise<{ groupName: string | null; blocked: string | null }> {
  const db = createAdminSupabase()
  const store = supabaseClientMessageStore(db)
  const client = await clientFor(db, store, user, clientId)
  return { groupName: client.groupName, blocked: await blocked(store, client) }
}

export type ClientMessageInput = { clientId: string; text: string; ownWords: boolean; date: string | null; time: string | null }

/** Saves the message for the approval card. Nothing is sent. Throws ForbiddenError or ClientMessageError (safe to show). */
export async function draftClientMessage(user: AppUser, input: ClientMessageInput, now = new Date()): Promise<ClientMessageView> {
  const db = createAdminSupabase()
  const store = supabaseClientMessageStore(db)
  const client = await clientFor(db, store, user, input.clientId)
  const text = cleanMessageText(input.text)
  const when = sendTime(input.date, input.time, now)
  const why = messageTextProblem(text) ?? (when.ok ? await blocked(store, client) : when.error)
  if (why || !when.ok || !client.groupId) throw new ClientMessageError(why ?? NO_GROUP)
  const id = randomUUID()
  const saved = await save(
    store,
    addDraft(id, {
      clientId: client.id,
      clientName: client.name,
      groupId: client.groupId,
      groupName: client.groupName,
      text,
      ownWords: input.ownWords,
      sendAt: when.at,
      requestedBy: { email: user.email, name: user.name },
      createdAt: now.toISOString(),
    }),
  )
  const view = saved && getMessage(saved, id)
  if (!view) throw new ClientMessageError(NOT_SAVED)
  return view
}

async function save(store: ClientMessageStore, change: Change) {
  try {
    return await changeMessages(store, change)
  } catch (e) {
    console.error('[client messages] save failed:', e instanceof Error ? e.message : String(e))
    throw new ClientMessageError(NOT_SAVED)
  }
}

/** Remembers the posted card, so it can be updated later. Only for the person who asked. */
export async function attachClientMessageCard(user: AppUser, id: string, chat: ChatRef): Promise<void> {
  const store = supabaseClientMessageStore(createAdminSupabase())
  await own(store, user, id)
  await save(store, attachChat(id, chat))
}

/** The message, when this user asked for it and is still allowed to act. */
async function own(store: ClientMessageStore, user: AppUser, id: string): Promise<ClientMessageView> {
  assertCanMutate(user, [...MAY_SEND])
  const stored = await store.read()
  if (!stored) throw new ClientMessageError(NOT_SAVED)
  const m = getMessage(stored.ledger, id)
  if (!m) throw new ClientMessageError(MESSAGE_NOT_FOUND)
  if (!isRequester(m, user.email)) throw new ForbiddenError()
  return m
}

/** Applies the answer. When the state no longer allows it, the message as it is now comes back unchanged. */
async function answer(store: ClientMessageStore, id: string, change: Change): Promise<ClientMessageView> {
  const next = await save(store, change)
  const ledger = next ?? (await store.read())?.ledger
  const m = ledger && getMessage(ledger, id)
  if (!m) throw new ClientMessageError(MESSAGE_NOT_FOUND)
  return m
}

/**
 * Approve: records it, and the job sends the text at its time. Returns the message as it is now, which may be unchanged
 * (already answered, or too late). Throws ForbiddenError or ClientMessageError.
 */
export async function approveClientMessage(user: AppUser, id: string, chat: ChatRef, now = new Date()): Promise<ClientMessageView> {
  const db = createAdminSupabase()
  const store = supabaseClientMessageStore(db)
  const m = await own(store, user, id)
  if (m.status !== 'draft') return m
  const client = await clientFor(db, store, user, m.clientId)
  const why = (await blocked(store, client)) ?? (client.groupId === m.groupId ? null : GROUP_CHANGED)
  if (why) throw new ClientMessageError(why)
  if (!m.sendAt && !sendableNow(now)) throw new ClientMessageError(`${ALLOWED_TIMES} Approve it then, or ask Shadow again with a day and time.`)
  return answer(store, id, approve(id, { email: user.email, name: user.name }, chat, now))
}

/** Cancel, also after Approve and until the job takes it. The person may always stop their own message. */
export async function cancelClientMessage(user: AppUser, id: string, now = new Date()): Promise<ClientMessageView> {
  const store = supabaseClientMessageStore(createAdminSupabase())
  await own(store, user, id)
  return answer(store, id, cancel(id, now))
}
