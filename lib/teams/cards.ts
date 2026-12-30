// Adaptive Cards for the Shadow Teams bot (ticket, reminder, escalation, files, help) and the parser for card
// clicks. Pure: no I/O, safe to unit test. Client text (client name, title, summary, file names, notes) is masked
// with maskCredentials (CLAUDE.md: never echo client credentials), made plain with plainText (TextBlocks render
// markdown, so client text must never become a link or an image), then clipped.
import { z } from 'zod'
import { maskCredentials, maskTaxIds } from '@/lib/ai/redact'
import { isTag, TAG_LABELS } from '@/components/accountant/ticket-intent'
import { approvalOver, type NotSentReason } from '@/lib/touches/nudge-approval'
import type { ApprovalView } from '@/lib/touches/nudge-job'
import { draftDeadline, type ClientMessageView, type NotSentReason as MessageNotSentReason } from '@/lib/client-messages/ledger'
import type { FollowUpAction, FollowUpCardData, FollowUpView } from '@/lib/followups/types'
import { ROLE_LABELS } from '@/lib/auth/types'
import {
  DESCRIPTION_MAX,
  ISSUE_AREA_LABELS,
  ISSUE_STATUS_LABELS,
  ISSUE_TYPE_LABELS,
  ISSUE_TYPES,
  issueKey,
  TITLE_MAX,
  type IssueRow,
  type IssueType,
} from '@/lib/issues/types'
import type {
  AdaptiveCard,
  CardActionData,
  CardActionName,
  CardHandled,
  NotificationAction,
  NotificationKind,
  OutgoingActivity,
  TicketForCard,
} from './types'

const SCHEMA = 'http://adaptivecards.io/schemas/adaptive-card.json'
const VERSION = '1.5'
const VERB = 'ticket'
export const MAX_TITLE = 120
export const MAX_SUMMARY = 600

const HANDLED_LABELS: Record<NotificationAction, string> = {
  started: 'Started',
  closed: 'Closed',
  not_ticket: 'Marked not a ticket',
  reassigned: 'Reassigned',
  pinged: 'Accountant pinged',
}

// ---------------------------------------------------------------- formatting helpers

const IST = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
})

/** '18 Nov, 3:45 pm' in IST. Empty string for a missing or invalid time. */
export function formatIst(at: string | null | undefined): string {
  if (!at) return ''
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return ''
  const p: Record<string, string> = {}
  for (const part of IST.formatToParts(d)) p[part.type] = part.value
  return `${p.day} ${p.month}, ${p.hour}:${p.minute} ${(p.dayPeriod ?? '').toLowerCase()}`.trim()
}

/** 135 -> '2 h 15 min', 45 -> '45 min', 120 -> '2 h'. */
export function formatWaiting(minutes: number): string {
  const m = Math.max(0, Math.round(Number.isFinite(minutes) ? minutes : 0))
  const h = Math.floor(m / 60)
  const rest = m % 60
  if (h === 0) return `${rest} min`
  return rest === 0 ? `${h} h` : `${h} h ${rest} min`
}

function clip(text: string, max: number): string {
  const s = text.trim()
  return s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`
}

const ZWSP = '\u200B'
const MD_IMAGE = /!\[[^\]\n]*\]\([^)\n]*\)/g
const MD_LINK = /\[([^\]\n]*)\]\([^)\n]*\)/g
/** Markdown link / emphasis characters, plus the backslash itself so a client "\*" cannot undo an escape. */
const MD_SPECIAL = /[\\[\]()*_`#>~]/g

/**
 * Client text as plain text for a markdown TextBlock: images are removed, [text](url) becomes text, the
 * remaining markdown characters are escaped with a backslash, and bare URLs get a zero-width space after
 * "http" / "www" so Teams does not turn them into links.
 */
export function plainText(text: string | null | undefined): string {
  return (text ?? '')
    .replace(MD_IMAGE, '')
    .replace(MD_LINK, '$1')
    .replace(MD_SPECIAL, (c) => `\\${c}`)
    .replace(/(http)(?=s?:)/gi, `$1${ZWSP}`)
    .replace(/\b(www)\./gi, `$1${ZWSP}.`)
}

/** Mask, then make plain, then clip, so a clip can never cut a credential in half and leave part of it visible. */
function safe(text: string | null | undefined, max: number): string {
  return clip(plainText(maskTaxIds(maskCredentials(text ?? ''))), max)
}

function tagLabel(tag: string | null): string {
  if (!tag) return 'None'
  return isTag(tag) ? TAG_LABELS[tag] : plainText(tag)
}

function base(url: string): string {
  return url.replace(/\/+$/, '')
}

export function clientUrl(siteUrl: string, clientId: string): string {
  return `${base(siteUrl)}/clients/${encodeURIComponent(clientId)}`
}

export function ticketUrl(siteUrl: string, clientId: string, ticketId: string): string {
  return `${clientUrl(siteUrl, clientId)}#ticket-${encodeURIComponent(ticketId)}`
}

// ---------------------------------------------------------------- building blocks

function card(body: unknown[], actions: unknown[]): AdaptiveCard {
  return { type: 'AdaptiveCard', $schema: SCHEMA, version: VERSION, msteams: { width: 'Full' }, body, actions }
}

function text(value: string, extra: Record<string, unknown> = {}) {
  return { type: 'TextBlock', text: value, wrap: true, ...extra }
}

function heading(value: string, urgent = false) {
  return text(value, { size: 'Medium', weight: 'Bolder', ...(urgent ? { color: 'Attention' } : {}) })
}

/** The red heading of a ticket or reminder card when the client is asking for a call (specs/call-requests.md). */
function callHeading(t: TicketForCard): string {
  return `URGENT: ${safe(t.clientName, 120)} is asking for a call`
}

function facts(list: [string, string][]) {
  return { type: 'FactSet', facts: list.filter(([, v]) => v).map(([title, value]) => ({ title, value })) }
}

function execute(
  title: string,
  action: CardActionName,
  t: TicketForCard,
  kind: NotificationKind,
  ref: string,
  extra: Record<string, unknown> = {},
) {
  const data: CardActionData = { action, ticketId: t.id, kind, ref }
  return { type: 'Action.Execute', title, verb: VERB, data, ...extra }
}

function openUrl(title: string, url: string) {
  return { type: 'Action.OpenUrl', title, url }
}

function handledBlocks(h: CardHandled): unknown[] {
  const by = clip(plainText(h.by || 'someone'), 80)
  const when = formatIst(h.at)
  const line = `${HANDLED_LABELS[h.action] ?? 'Updated'} by ${by}${when ? `, ${when}` : ''}`
  const out: unknown[] = [text(line, { weight: 'Bolder', separator: true, spacing: 'Medium' })]
  if (h.note) out.push(text(safe(h.note, 300), { isSubtle: true }))
  return out
}

function ticketBody(t: TicketForCard, headingText: string, extraFacts: [string, string][] = [], urgent = false): unknown[] {
  const body: unknown[] = [heading(headingText, urgent)]
  const title = safe(t.title, MAX_TITLE)
  if (title) body.push(text(title, { weight: 'Bolder' }))
  const summary = safe(t.summary, MAX_SUMMARY)
  if (summary) body.push(text(summary))
  body.push(
    facts([
      ['Tag', tagLabel(t.tag)],
      ['Opened', formatIst(t.openedAt)],
      ...extraFacts,
      ['Accountant', plainText(t.vaName?.trim()) || 'Not assigned'],
    ]),
  )
  return body
}

// ---------------------------------------------------------------- cards

// team: the ticket card goes to the client's interns or senior accountant. They can close it (or say it is not a ticket)
// from Teams; Start, Reassign and Ping stay with the Admins. Follow-up cards to them are readOnly: Open in Shadow only.

/**
 * New ticket card, for the client's interns (or the senior accountant). Once handled it is headed "Ticket:", since it also replaces the
 * 1:1 Close card (closeTicketCard) after its click.
 */
export function ticketCard(
  t: TicketForCard,
  o: { siteUrl: string; handled?: CardHandled; team?: boolean; /** The client is asking for a call. */ urgent?: boolean },
): AdaptiveCard {
  const urgent = !!o.urgent && !o.handled
  const body = ticketBody(t, urgent ? callHeading(t) : `${o.handled ? 'Ticket' : 'New ticket'}: ${safe(t.clientName, 120)}`, [], urgent)
  const open = openUrl('Open in Shadow', ticketUrl(o.siteUrl, t.clientId, t.id))
  if (o.handled) return card([...body, ...handledBlocks(o.handled)], [open])
  return card(body, [
    ...(o.team ? [] : [execute('Start', 'start', t, 'ticket', t.id, { style: 'positive' })]),
    execute('Close', 'close', t, 'ticket', t.id),
    execute('Not a ticket', 'not_ticket', t, 'ticket', t.id),
    open,
  ])
}

/**
 * Sent in the 1:1 chat when someone types that a ticket should be closed: the ticket, a Close button and a link.
 * The click is the ordinary ticket Close (same checks, and the first copy of the ticket card is updated too).
 */
export function closeTicketCard(t: TicketForCard, o: { siteUrl: string }): AdaptiveCard {
  const open = openUrl('Open in Shadow', ticketUrl(o.siteUrl, t.clientId, t.id))
  const body = ticketBody(t, `Close this ticket? ${safe(t.clientName, 120)}`)
  body.push(text('Nothing changes until you press Close.', { isSubtle: true }))
  return card(body, [execute('Close', 'close', t, 'ticket', t.id, { style: 'positive' }), open])
}

/** Reminder when the client has been waiting for a reply (business hours), or at once when they ask for a call (urgent). */
export function reminderCard(
  t: TicketForCard,
  o: { siteUrl: string; waitingMinutes: number; ref: string; handled?: CardHandled; team?: boolean; urgent?: boolean },
): AdaptiveCard {
  const urgent = !!o.urgent && !o.handled
  const body = ticketBody(
    t,
    urgent ? callHeading(t) : `Client waiting ${formatWaiting(o.waitingMinutes)} (business hours)`,
    [
      ['Client', safe(t.clientName, 120)],
      ['Last message', formatIst(t.lastMessageAt)],
    ],
    urgent,
  )
  const open = openUrl('Open in Shadow', ticketUrl(o.siteUrl, t.clientId, t.id))
  if (o.handled) return card([...body, ...handledBlocks(o.handled)], [open])
  return card(body, [
    ...(o.team ? [] : [execute('Start', 'start', t, 'reminder', o.ref, { style: 'positive' })]),
    execute('Close', 'close', t, 'reminder', o.ref),
    open,
  ])
}

/** Escalation card for the senior accountant (team: Close only), or for the Admins with a picker to reassign the ticket. */
export function escalationCard(
  t: TicketForCard,
  o: {
    siteUrl: string
    waitingMinutes: number
    ref: string
    accountants: { vaId: string; name: string }[]
    handled?: CardHandled
    team?: boolean
    /** The daily repeat of a serious ticket nobody has replied to (specs/teams-cards-less-noise.md). */
    repeat?: boolean
    /** The client is asking for a call: sent at once, not after the wait (specs/call-requests.md). */
    urgent?: boolean
  },
): AdaptiveCard {
  const urgent = !!o.urgent && !o.handled
  const body = ticketBody(
    t,
    urgent
      ? callHeading(t)
      : o.repeat
      ? `Still no reply: ${safe(t.clientName, 120)} waiting since ${formatIst(t.lastMessageAt)}`
      : `Escalation: ${safe(t.clientName, 120)} waiting ${formatWaiting(o.waitingMinutes)}`,
    [['Last message', formatIst(t.lastMessageAt)]],
    urgent,
  )
  const open = openUrl('Open in Shadow', ticketUrl(o.siteUrl, t.clientId, t.id))
  // A ping does not resolve the escalation: keep the picker and buttons, with the ping shown as a note above them.
  if (o.handled && o.handled.action !== 'pinged') return card([...body, ...handledBlocks(o.handled)], [open])
  if (o.team) return card(body, [execute('Close', 'close', t, 'escalation', o.ref), open])
  const note = o.handled ? handledBlocks(o.handled) : []
  const choices = o.accountants.map((a) => ({ title: clip(a.name || a.vaId, 80), value: a.vaId }))
  const picker: Record<string, unknown> = {
    type: 'Input.ChoiceSet',
    id: 'vaId',
    style: 'compact',
    placeholder: 'Reassign to',
    choices,
  }
  if (t.vaId && choices.some((c) => c.value === t.vaId)) picker.value = t.vaId
  return card(
    [...body, ...note, picker],
    [
      execute('Reassign', 'reassign', t, 'escalation', o.ref, { style: 'positive', associatedInputs: 'auto' }),
      execute('Ping accountant', 'ping', t, 'escalation', o.ref, { associatedInputs: 'none' }),
      open,
    ],
  )
}

/** What the bot does and the commands it understands. */
export function helpCard(o: { siteUrl: string }): AdaptiveCard {
  return card(
    [
      heading('Shadow Accountant in Teams'),
      text(
        'I send you everything here, in this chat. New tickets, reminders when a client is waiting and follow-ups go to ' +
          'the interns of the client first. If a client is still waiting, or a follow-up is missed, I tell the Senior ' +
          'Accountant. A client with no intern here goes straight to the Senior Accountant. Before a client gets a ' +
          'reminder for a document, I ask the Senior Accountant and interns first: nothing goes out until one of you approves.',
      ),
      text('In this chat', { weight: 'Bolder', spacing: 'Medium' }),
      facts([
        ['Ask', 'Anything about your clients, for example "open tickets for Puneeth\'s clients". Answers come with sources.'],
        ['General', 'Accounting, GST or Tally questions, or help drafting a message.'],
        ['Save', 'Paste a call transcript or meeting notes and say "save this for <client>". Press Save on the card to store it.'],
        ['Close', 'Say "close the GST ticket for <client>". I show the ticket. Press Close on the card.'],
        ['Remind', 'Say "remind <client> about the bank statement on Thursday at 11 am". Check the date and time on the card and press Set reminder.'],
        [
          'Send',
          'Say "send <client> on Thursday at 12 pm: Kindly share the December data". I show the exact text and the WhatsApp group. It goes only after you press Approve.',
        ],
        ['new chat', 'Forget our earlier messages and start fresh'],
        ['help', 'Show this card'],
      ]),
      text('Problems and ideas about Shadow itself (go to the Engineer, not a client ticket)', { weight: 'Bolder', spacing: 'Medium' }),
      facts([
        ['bug <what happened>', 'Something broken or wrong in Shadow. The first line is the title, the rest the detail. Press Send on the card.'],
        ['idea <what>', 'Something Shadow should do'],
        ['question: <what>', 'How something in Shadow works (with the colon, so ordinary questions still come to me)'],
        ['my issues', 'Your open issues and their status. You get a message here when the Engineer comments or closes one.'],
      ]),
      text('Team channels (optional, Admin or Engineer, typed in the channel)', { weight: 'Bolder', spacing: 'Medium' }),
      facts([
        ['link <accountant email>', 'Also post this accountant’s tickets to this channel, for anyone who has not opened this chat'],
        ['link escalations', 'Post escalations here when no Admin has opened this chat'],
        ['unlink', 'Stop posting to this channel'],
        ['channels', 'Show which channels are linked'],
      ]),
    ],
    [openUrl('Open Shadow', base(o.siteUrl))],
  )
}

// ---------------------------------------------------------------- Shadow Issues (specs/shadow-issues-v1.md)

export const MAX_ISSUE_TEXT = 600

export function issueUrl(siteUrl: string, number: number): string {
  return `${base(siteUrl)}/issues/${issueKey(number)}`
}

type IssueForCard = Pick<IssueRow, 'number' | 'type' | 'title' | 'description' | 'area' | 'severity' | 'reporter_name' | 'reporter_role'> & {
  context: Pick<IssueRow['context'], 'page'>
}

/** For the Engineers: a new issue. Blockers say so in the heading. Link only, no buttons. */
export function newIssueCard(i: IssueForCard, o: { siteUrl: string }): AdaptiveCard {
  const kind = i.severity === 'blocker' ? `Blocker ${ISSUE_TYPE_LABELS[i.type].toLowerCase()}` : `New ${ISSUE_TYPE_LABELS[i.type].toLowerCase()}`
  const body: unknown[] = [heading(`${kind}: ${issueKey(i.number)}`), text(safe(i.title, MAX_TITLE), { weight: 'Bolder' })]
  const details = safe(i.description, MAX_ISSUE_TEXT)
  if (details) body.push(text(details))
  body.push(
    facts([
      ['Raised by', `${safe(i.reporter_name, 80)} (${ROLE_LABELS[i.reporter_role]})`],
      ['Where', ISSUE_AREA_LABELS[i.area]],
      ['Page', i.context.page ? safe(i.context.page, 200) : ''],
    ]),
  )
  return card(body, [openUrl('Open in Shadow', issueUrl(o.siteUrl, i.number))])
}

export type IssueUpdate =
  | { kind: 'closed'; status: 'done' | 'wont_do' | 'duplicate'; duplicateOf: number | null; by: string; note: string | null; noteBy: string | null }
  | { kind: 'comment'; by: string; note: string }
  | { kind: 'reply'; by: string; note: string }

function updateHeading(key: string, u: IssueUpdate): string {
  if (u.kind === 'comment') return `New comment on ${key}`
  if (u.kind === 'reply') return `Reply on ${key}`
  if (u.status === 'done') return `${key} is done`
  if (u.status === 'wont_do') return `${key} will not be done`
  return u.duplicateOf === null ? `${key} was closed as a duplicate` : `${key} is a duplicate of ${issueKey(u.duplicateOf)}`
}

/**
 * For the reporter (closed, or a comment from the Engineer) or the Engineers (a reply from the reporter). The note is
 * the comment, or for a close the latest comment since the last status change, with its own author. Link only.
 */
export function issueUpdateCard(i: Pick<IssueRow, 'number' | 'title'>, u: IssueUpdate, o: { siteUrl: string }): AdaptiveCard {
  const body: unknown[] = [heading(updateHeading(issueKey(i.number), u)), text(safe(i.title, MAX_TITLE), { weight: 'Bolder' })]
  const note = safe(u.note, MAX_ISSUE_TEXT)
  const by = safe(u.by, 80) || 'someone'
  const author = u.kind === 'closed' ? safe(u.noteBy, 80) || by : by
  if (u.kind === 'closed') body.push(text(`By ${by}`, { isSubtle: true }))
  if (note) body.push(text(u.kind === 'closed' ? `Latest note, from ${author}:` : `${author} wrote:`, { isSubtle: true, spacing: 'Medium' }), text(note))
  return card(body, [openUrl('Open in Shadow', issueUrl(o.siteUrl, i.number))])
}

// ---------------------------------------------------------------- Shadow Issues from the bot (bug / idea / question)

export const ISSUE_VERB = 'issue'

export type IssueDraft = { type: IssueType; title: string; description: string }
export type IssueDraftHandled = { action: 'sent'; key: string; number: number } | { action: 'cancelled' }

/**
 * "Send this to the Engineer?" with Send / Cancel. The draft travels in the buttons' own data (no table), and is
 * checked again on the click. After a click it shows "Sent as SHD-12" or "Cancelled" instead of the buttons.
 */
export function issueDraftCard(d: IssueDraft, o: { siteUrl: string; handled?: IssueDraftHandled }): AdaptiveCard {
  const body: unknown[] = [
    heading(o.handled?.action === 'sent' ? `Sent as ${o.handled.key}` : `Send this ${ISSUE_TYPE_LABELS[d.type].toLowerCase()} to the Engineer?`),
    text(safe(d.title, MAX_TITLE), { weight: 'Bolder' }),
  ]
  const details = safe(d.description, MAX_ISSUE_TEXT)
  if (details) body.push(text(details))
  body.push(facts([['Type', ISSUE_TYPE_LABELS[d.type]], ['Where', ISSUE_AREA_LABELS.teams]]))
  if (o.handled?.action === 'sent') {
    body.push(text('You will get a message here when the Engineer replies or closes it.', { isSubtle: true }))
    return card(body, [openUrl('Open in Shadow', issueUrl(o.siteUrl, o.handled.number))])
  }
  if (o.handled?.action === 'cancelled') return card([...body, text('Cancelled. Nothing was sent.', { isSubtle: true })], [])
  body.push(text('This goes to the Shadow Engineer as an issue about Shadow itself, not a client ticket.', { isSubtle: true }))
  // Cancel carries no detail (the cancelled card does not need it), so the text is in the card's data only once.
  const button = (title: string, action: 'send' | 'cancel', extra: Record<string, unknown> = {}) => ({
    type: 'Action.Execute',
    title,
    verb: ISSUE_VERB,
    data: { action, ...d, ...(action === 'cancel' ? { description: '' } : {}) },
    ...extra,
  })
  return card(body, [button('Send', 'send', { style: 'positive' }), button('Cancel', 'cancel')])
}

const issueDraftSchema = z.object({
  action: z.object({
    type: z.literal('Action.Execute'),
    verb: z.literal(ISSUE_VERB),
    data: z.object({
      action: z.enum(['send', 'cancel']),
      type: z.enum(ISSUE_TYPES),
      title: z.string().max(TITLE_MAX * 2),
      description: z.string().max(DESCRIPTION_MAX * 2),
    }),
  }),
})

/** The click on an issue draft card, or null. Length is only bounded here; createIssue checks the text again. */
export function parseIssueDraftAction(value: unknown): ({ action: 'send' | 'cancel' } & IssueDraft) | null {
  const r = issueDraftSchema.safeParse(value)
  return r.success ? r.data.action.data : null
}

export const MAX_MY_ISSUES = 10

/** The reporter's open issues ("my issues"), newest first, each with its status. */
export function myIssuesCard(rows: Pick<IssueRow, 'number' | 'title' | 'status'>[], o: { siteUrl: string }): AdaptiveCard {
  const body: unknown[] = [heading(rows.length ? `Your open issues (${rows.length})` : 'You have no open issues')]
  if (rows.length === 0) body.push(text('To raise one, type bug, idea or question and then what happened.', { isSubtle: true }))
  for (const r of rows.slice(0, MAX_MY_ISSUES)) {
    body.push(text(`${issueKey(r.number)} · ${ISSUE_STATUS_LABELS[r.status]}`, { weight: 'Bolder', spacing: 'Medium' }), text(safe(r.title, MAX_TITLE)))
  }
  if (rows.length > MAX_MY_ISSUES) body.push(text(`+ ${rows.length - MAX_MY_ISSUES} more`, { isSubtle: true }))
  return card(body, [openUrl('Open in Shadow', `${base(o.siteUrl)}/issues`)])
}

/** Wraps a card as a message with one Adaptive Card attachment. */
export function cardAttachment(c: AdaptiveCard): OutgoingActivity {
  return { type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: c }] }
}

// ---------------------------------------------------------------- clicks

const id = z.string().trim().min(1).max(200)

const actionSchema = z.object({
  action: z.object({
    type: z.literal('Action.Execute'),
    verb: z.literal(VERB),
    data: z.object({
      action: z.enum(['start', 'close', 'not_ticket', 'reassign', 'ping']),
      ticketId: id,
      kind: z.enum(['ticket', 'reminder', 'escalation', 'files']),
      ref: id,
      // From the 'vaId' ChoiceSet; an empty pick arrives as ''.
      vaId: z.string().trim().max(200).optional(),
    }),
  }),
})

/** The data of an adaptiveCard/action invoke from one of our cards, or null when the value is anything else. */
export function parseCardAction(value: unknown): CardActionData | null {
  const r = actionSchema.safeParse(value)
  if (!r.success) return null
  const { vaId, ...rest } = r.data.action.data
  return vaId ? { ...rest, vaId } : rest
}

// ---------------------------------------------------------------- follow-ups

const FOLLOW_UP_VERB = 'followup'
export const MAX_ITEM = 300

export type FollowUpWhat = 'due' | 'missed' | 'chase' | 'repeat'
export type FollowUpHandled = { action: 'done' | 'cancelled' | 'extended'; by: string; at: string; note?: string }

const FOLLOW_UP_REF_REST = /^(due|missed|chase|repeat):(\d{1,6})$/

/** The what and n of a follow-up ref 'fu:<id>:<what>:<n>' for this id, or null when it is not one. */
export function followUpRefParts(ref: string, followUpId: string): { what: FollowUpWhat; n: number } | null {
  const prefix = `fu:${followUpId}:`
  if (!ref.startsWith(prefix)) return null
  const m = FOLLOW_UP_REF_REST.exec(ref.slice(prefix.length))
  return m ? { what: m[1] as FollowUpWhat, n: Number(m[2]) } : null
}

export function followUpsUrl(siteUrl: string, clientId: string): string {
  return `${clientUrl(siteUrl, clientId)}#follow-ups`
}

/** 90 -> '1 h 30 min ago', 3 days -> '3 days ago'. */
function timeAgo(at: string, now: Date): string {
  const t = Date.parse(at)
  if (Number.isNaN(t)) return ''
  const minutes = Math.max(0, Math.floor((now.getTime() - t) / 60_000))
  const days = Math.floor(minutes / 1440)
  if (days >= 1) return `${days} ${days === 1 ? 'day' : 'days'} ago`
  return `${formatWaiting(minutes)} ago`
}

function followUpHeading(v: FollowUpView, what: FollowUpWhat, client: string): string {
  switch (what) {
    case 'due':
      return `Promise due today: ${client}`
    case 'missed':
      return v.kind === 'document' ? `Document still not received: ${client}` : `Promise missed: ${client}`
    case 'chase':
      return `Chase document: ${client}`
    case 'repeat':
      return `Client asked again: ${client}`
  }
}

/** 'Asked 3 days ago, reminder 2'. */
function chaseLine(v: FollowUpView, ref: string, now: Date): string {
  const ago = timeAgo(v.sourceAt, now)
  // Cycle-aware chase refs are cycle * 10 + k (k = reminder 1..3), so a new cycle after Extend gets new refs.
  const raw = followUpRefParts(ref, v.id)?.n ?? 0
  const refN = raw >= 10 ? raw % 10 : raw
  const n = refN > 0 ? refN : Math.max(1, v.reminderCount)
  return `${ago ? `Asked ${ago}, ` : ''}reminder ${n}`
}

export type FollowUpCardItem = { view: FollowUpView; what: FollowUpWhat; ref: string }

/** Items listed on one grouped card; the rest are a count, with the full list in Shadow. */
export const MAX_GROUP_ITEMS = 10
const MAX_GROUP_ITEM_TEXT = 140

/** Most urgent first. */
const GROUP_SECTIONS: { title: string; has: (i: FollowUpCardItem) => boolean; detail: (i: FollowUpCardItem, now: Date) => string }[] = [
  { title: 'Client asked again', has: (i) => i.what === 'repeat', detail: (i) => `asked ${formatIst(i.view.sourceAt)}` },
  { title: 'Promise missed', has: (i) => i.what === 'missed' && i.view.kind !== 'document', detail: (i) => `was due ${formatIst(i.view.dueAt)}` },
  { title: 'Promise due today', has: (i) => i.what === 'due', detail: (i) => `due ${formatIst(i.view.dueAt)}` },
  { title: 'Document still not received', has: (i) => i.what === 'missed' && i.view.kind === 'document', detail: (i, now) => `asked ${timeAgo(i.view.sourceAt, now)}` },
  { title: 'Chase document', has: (i) => i.what === 'chase', detail: (i, now) => chaseLine(i.view, i.ref, now).replace(/^A/, 'a') },
]

/**
 * All of one client's follow-up alerts for one person on a single card (specs/teams-cards-less-noise.md). A list with
 * one link to the client's follow-ups in Shadow: no Done buttons, because a click would act on one item of many.
 */
export function followUpGroupCard(items: FollowUpCardItem[], o: { siteUrl: string; now?: Date }): AdaptiveCard {
  const now = o.now ?? new Date()
  const v = items[0].view
  const body: unknown[] = [heading(`${items.length} follow-ups: ${safe(v.clientName, 120)}`)]
  let left = MAX_GROUP_ITEMS
  for (const s of GROUP_SECTIONS) {
    const found = items.filter(s.has)
    if (!found.length || left <= 0) continue
    body.push(text(found.length > 1 ? `${s.title} (${found.length})` : s.title, { weight: 'Bolder', spacing: 'Medium' }))
    for (const i of found.slice(0, left)) body.push(text(`• ${safe(i.view.item, MAX_GROUP_ITEM_TEXT)}, ${s.detail(i, now)}`, { spacing: 'Small' }))
    left -= Math.min(left, found.length)
  }
  const hidden = items.length - (MAX_GROUP_ITEMS - left)
  if (hidden > 0) body.push(text(`and ${hidden} more in Shadow`, { isSubtle: true }))
  body.push(facts([['Accountant', plainText(v.vaName?.trim()) || 'Not assigned']]))
  return card(body, [openUrl('Open in Shadow', followUpsUrl(o.siteUrl, v.clientId))])
}

function followUpHandledLabel(v: FollowUpView, action: FollowUpHandled['action']): string {
  const repeat = v.kind === 'repeat_ask'
  if (action === 'done') return repeat ? 'Marked answered' : 'Marked done'
  if (action === 'cancelled') return repeat ? 'Marked not a repeat' : 'Marked not needed'
  return 'Extended by 1 day'
}

/**
 * A follow-up alert: promise due today, promise missed / document still not received, document chase, or a
 * client asking again. `ref` is the teams_notifications ref_id (followUpRef); `kind` is that row's kind, by
 * default 'escalation' for missed and repeat (posted to Escalations) and 'reminder' for due and chase.
 * For a chase, n in the ref is the reminder number (1 based); when it is 0 the stored reminder count is used.
 */
export function followUpCard(
  v: FollowUpView,
  o: {
    siteUrl: string
    what: FollowUpWhat
    ref: string
    kind?: 'reminder' | 'escalation'
    handled?: FollowUpHandled
    now?: Date
    readOnly?: boolean
  },
): AdaptiveCard {
  const kind = o.kind ?? (o.what === 'missed' || o.what === 'repeat' ? 'escalation' : 'reminder')
  const body: unknown[] = [heading(followUpHeading(v, o.what, safe(v.clientName, 120)))]
  const item = safe(v.item, MAX_ITEM)
  if (item) body.push(text(item, { weight: 'Bolder' }))
  if (o.what === 'chase') body.push(text(chaseLine(v, o.ref, o.now ?? new Date()), { isSubtle: true }))
  body.push(
    facts([
      ['Due', formatIst(v.dueAt)],
      ['Accountant', plainText(v.vaName?.trim()) || 'Not assigned'],
      ['From', safe(v.sourceSender, 80)],
      ['Message time', formatIst(v.sourceAt)],
    ]),
  )
  const open = openUrl('Open in Shadow', followUpsUrl(o.siteUrl, v.clientId))
  if (o.handled) {
    const h = o.handled
    const by = clip(plainText(h.by || 'someone'), 80)
    const when = formatIst(h.at)
    body.push(text(`${followUpHandledLabel(v, h.action)} by ${by}${when ? `, ${when}` : ''}`, { weight: 'Bolder', separator: true, spacing: 'Medium' }))
    if (h.note) body.push(text(safe(h.note, 300), { isSubtle: true }))
    return card(body, [open])
  }
  if (o.readOnly) return card(body, [open])
  const button = (title: string, action: FollowUpAction, extra: Record<string, unknown> = {}) => {
    const data: FollowUpCardData = { action, followUpId: v.id, kind, ref: o.ref }
    return { type: 'Action.Execute', title, verb: FOLLOW_UP_VERB, data, ...extra }
  }
  const buttons =
    v.kind === 'repeat_ask'
      ? [button('Answered', 'done', { style: 'positive' }), button('Not a repeat', 'cancel')]
      : [button('Done', 'done', { style: 'positive' }), button('Not needed', 'cancel'), button('Extend 1 day', 'extend')]
  return card(body, [...buttons, open])
}

const followUpSchema = z.object({
  action: z.object({
    type: z.literal('Action.Execute'),
    verb: z.literal(FOLLOW_UP_VERB),
    data: z.object({
      action: z.enum(['done', 'cancel', 'extend']),
      followUpId: id,
      kind: z.enum(['reminder', 'escalation']),
      ref: id,
    }),
  }),
})

// ---------------------------------------------------------------- save card (Teams 1:1 chat)

export const SAVE_VERB = 'save'
const SAVE_PREVIEW = 400

export type SaveCardView = {
  pendingId: string
  clientId: string
  clientName: string
  title: string
  meetingDate: string | null
  content: string
}

export type SaveHandled = { action: 'saved' | 'cancelled'; by: string; at: string; note?: string }

/** "Save to <client>?" with a preview of the text and Save / Cancel. After a click it shows who did what instead. */
export function saveCard(v: SaveCardView, o: { siteUrl: string; handled?: SaveHandled }): AdaptiveCard {
  const lines = v.content.split('\n').length
  const body: unknown[] = [
    heading(`Save to ${safe(v.clientName, MAX_TITLE)}?`),
    facts([
      ['Title', safe(v.title, MAX_TITLE)],
      ['Meeting day', v.meetingDate ? formatDay(v.meetingDate) : 'Today'],
      ['Size', `${v.content.length.toLocaleString('en-IN')} characters, ${lines} lines`],
    ]),
    text(safe(v.content, SAVE_PREVIEW), { isSubtle: true, spacing: 'Medium' }),
  ]
  const open = openUrl('Open client', clientUrl(o.siteUrl, v.clientId))
  if (o.handled) {
    const by = clip(plainText(o.handled.by || 'someone'), 80)
    const when = formatIst(o.handled.at)
    const label = o.handled.action === 'saved' ? `Saved to ${safe(v.clientName, MAX_TITLE)} by ${by}` : `Cancelled by ${by}`
    body.push(text(`${label}${when ? `, ${when}` : ''}`, { weight: 'Bolder', separator: true, spacing: 'Medium' }))
    if (o.handled.note) body.push(text(safe(o.handled.note, 300), { isSubtle: true }))
    return card(body, o.handled.action === 'saved' ? [open] : [])
  }
  body.push(text('Nothing is saved until you press Save. Passwords and OTPs are masked.', { isSubtle: true, size: 'Small' }))
  const button = (title: string, action: 'save' | 'cancel', extra: Record<string, unknown> = {}) => ({
    type: 'Action.Execute',
    title,
    verb: SAVE_VERB,
    data: { action, pendingId: v.pendingId },
    ...extra,
  })
  return card(body, [button('Save', 'save', { style: 'positive' }), button('Cancel', 'cancel')])
}

const DAY = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' })

/** '18 Nov 2026' for a YYYY-MM-DD date (no time zone shift). */
function formatDay(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`)
  return Number.isNaN(d.getTime()) ? ymd : DAY.format(d)
}

const saveSchema = z.object({
  action: z.object({
    type: z.literal('Action.Execute'),
    verb: z.literal(SAVE_VERB),
    data: z.object({ action: z.enum(['save', 'cancel']), pendingId: id }),
  }),
})

/** The data of a Save card click, or null for anything else. */
export function parseSaveAction(value: unknown): { action: 'save' | 'cancel'; pendingId: string } | null {
  const r = saveSchema.safeParse(value)
  return r.success ? r.data.action.data : null
}

// ---------------------------------------------------------------- remind card (Teams 1:1 chat)

export const REMIND_VERB = 'remind'

export type RemindCardView = { followUpId: string; clientId: string; clientName: string; item: string; date: string; time: string }
export type RemindHandled = { action: 'set' | 'cancelled'; by: string; at: string }

/** "Thu, 10 Dec 2026, 11:00 am" for an IST date (YYYY-MM-DD) and time (HH:mm); the raw text when it is not valid. */
export function formatRemindAt(date: string, time: string): string {
  const d = new Date(`${date}T${time}:00+05:30`)
  if (Number.isNaN(d.getTime())) return `${date} ${time}`
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  )
  return `${parts.weekday}, ${parts.day} ${parts.month} ${parts.year}, ${parts.hour}:${parts.minute} ${String(parts.dayPeriod).toLowerCase()}`
}

/**
 * "Remind <client>?" for a reminder the AI proposed in the 1:1 chat: the document, the date and time, and
 * Set reminder / Cancel. After a click it shows who did what instead.
 */
export function remindCard(v: RemindCardView, o: { siteUrl: string; handled?: RemindHandled }): AdaptiveCard {
  const when = formatRemindAt(v.date, v.time)
  const body: unknown[] = [heading(`Remind ${safe(v.clientName, MAX_TITLE)}?`)]
  const item = safe(v.item, MAX_ITEM)
  if (item) body.push(text(item, { weight: 'Bolder' }))
  body.push(facts([['When', when]]))
  const open = openUrl('Open in Shadow', followUpsUrl(o.siteUrl, v.clientId))
  if (o.handled) {
    const by = clip(plainText(o.handled.by || 'someone'), 80)
    const at = formatIst(o.handled.at)
    const label = o.handled.action === 'set' ? `Reminder set for ${when} by ${by}` : `Cancelled by ${by}`
    body.push(text(`${label}${at ? `, ${at}` : ''}`, { weight: 'Bolder', separator: true, spacing: 'Medium' }))
    return card(body, [open])
  }
  body.push(
    text('At this time Shadow asks the team to approve a WhatsApp reminder to the client, and again 24 hours later if nothing comes (at most 2 per document, one question a day for each client). Nothing is set until you press Set reminder.', {
      isSubtle: true,
      size: 'Small',
    }),
  )
  const button = (title: string, action: 'set' | 'cancel', extra: Record<string, unknown> = {}) => ({
    type: 'Action.Execute',
    title,
    verb: REMIND_VERB,
    data: { action, followUpId: v.followUpId, clientId: v.clientId, date: v.date, time: v.time },
    ...extra,
  })
  return card(body, [button('Set reminder', 'set', { style: 'positive' }), button('Cancel', 'cancel'), open])
}

const remindSchema = z.object({
  action: z.object({
    type: z.literal('Action.Execute'),
    verb: z.literal(REMIND_VERB),
    data: z.object({
      action: z.enum(['set', 'cancel']),
      followUpId: id,
      clientId: id,
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      time: z.string().regex(/^\d{2}:\d{2}$/),
    }),
  }),
})

export type RemindCardData = z.infer<typeof remindSchema>['action']['data']

/** The data of a Set reminder card click, or null for anything else. */
export function parseRemindAction(value: unknown): RemindCardData | null {
  const r = remindSchema.safeParse(value)
  return r.success ? r.data.action.data : null
}

// ---------------------------------------------------------------- approval of a client reminder (specs/followup-approval.md)

export const APPROVAL_VERB = 'nudge_approval'
/**
 * Text shown exactly as it is: a TextRun has no markdown, so nothing is escaped, masked or cut. Only for the reminder's
 * own words, which are what the client gets (checked by isValidPhrase before anyone is asked).
 */
function exact(value: string) {
  return { type: 'RichTextBlock', inlines: [{ type: 'TextRun', text: value }] }
}

const NOT_SENT: Record<NotSentReason, string> = {
  all_received: 'everything was already received.',
  client_replied: 'the client replied.',
  team_chased: 'the team already followed up.',
  follow_up_closed: 'a document request was closed.',
  already_messaged: 'the client already got a reminder today.',
  no_longer_due: 'it is no longer due.',
  expired: 'nobody approved it before 6:30 pm, or it was too late to send. Shadow asks again the next office day if it is still due.',
  send_failed: 'WhatsApp did not accept it. Please message the client yourself.',
  unconfirmed: 'Shadow could not confirm that it went out. Please check the WhatsApp group.',
}

/** In the trial nothing was tried on WhatsApp, so nobody is told to check it or to write to the client. */
const NOT_SENT_TRIAL: Partial<Record<NotSentReason, string>> = {
  send_failed: 'the trial note could not be posted in Teams. Nothing went to the client.',
  unconfirmed: 'Shadow could not confirm the trial note. Nothing went to the client.',
}

/**
 * "Send this reminder to <client>?" with the exact WhatsApp message, Approve and send, and Already received for each
 * document (numbered when there are more, so long names cannot be mixed up). Always shows the approval's current state; the buttons go once it is over. `note`: one line about the click.
 */
export function approvalCard(v: ApprovalView, o: { siteUrl: string; now: Date; note?: string }): AdaptiveCard {
  const a = v.approval
  const client = safe(v.clientName, MAX_TITLE) || 'the client'
  const trial = a.mode === 'shadow'
  const over = approvalOver(a, o.now)
  const by = a.approvedBy ? clip(plainText(a.approvedBy.name || 'someone'), 80) : ''
  const at = formatIst(a.approvedAt)
  const approved = by ? `Approved by ${by}${at ? `, ${at}` : ''}.` : ''
  const state = (value: string) => text(value, { weight: 'Bolder', separator: true, spacing: 'Medium' })

  const waiting = a.status === 'waiting' && !over
  const body: unknown[] = [heading(waiting ? `Send this reminder to ${client}?` : `Reminder to ${client}`)]
  if (trial) body.push(text('Trial: nothing goes to the client.', { isSubtle: true }))
  if (a.reason !== 'all_received') body.push(exact(a.text))
  if (a.received.length) {
    const names = [...new Set(a.received.map((r) => clip(plainText(r.by.name || 'someone'), 80)))].join(', ')
    body.push(text(`Already received: ${a.received.length === 1 ? '1 document' : `${a.received.length} documents`}, marked by ${names}.`, { isSubtle: true }))
  }

  if (a.status === 'sent') body.push(state(`${trial ? 'Trial done: Shadow would have sent this.' : 'Sent to the client.'} ${approved}`.trim()))
  else if (a.status === 'sending') body.push(state(`Sending. ${approved}`.trim()))
  else if (over) {
    const reason = a.reason ?? 'expired'
    body.push(state(`Not sent: ${(trial && NOT_SENT_TRIAL[reason]) || NOT_SENT[reason]}`))
  }
  else if (a.status === 'approved') body.push(state(`${approved} Shadow checks once more, then ${trial ? 'posts a trial note here' : 'sends it'} in about 5 minutes.`))
  else body.push(text('Nothing is sent until someone approves. The question closes at 6:30 pm today.', { isSubtle: true, size: 'Small' }))
  if (o.note) body.push(text(safe(o.note, 300), { weight: 'Bolder' }))

  const button = (title: string, data: ApprovalCardData, extra: Record<string, unknown> = {}) => ({
    type: 'Action.Execute',
    title,
    verb: APPROVAL_VERB,
    data,
    ...extra,
  })
  const actions: unknown[] = []
  if (waiting) actions.push(button('Approve and send', { action: 'approve', id: v.id, rev: a.rev }, { style: 'positive' }))
  if (!over && a.status !== 'sending') {
    const received = (title: string, followUpId: string) => button(title, { action: 'received', id: v.id, followUpId })
    if (a.items.length === 1) actions.push(received('Already received', a.items[0].followUpId))
    else {
      const same = (phrase: string) => a.items.filter((x) => x.phrase === phrase).length > 1
      a.items.forEach((x, i) => {
        body.push(exact(`${i + 1}. ${x.phrase}`))
        if (!same(x.phrase)) actions.push(received(`Received: ${i + 1}`, x.followUpId))
      })
      // Nobody can tell these apart here, and a guess would close the wrong request.
      if (a.items.some((x) => same(x.phrase))) {
        body.push(text('Some documents have the same name here. To mark one of them received, open Shadow.', { isSubtle: true, size: 'Small' }))
      }
    }
  }
  return card(body, [...actions, openUrl('Open in Shadow', followUpsUrl(o.siteUrl, a.clientId))])
}

const approvalSchema = z.object({
  action: z.object({
    type: z.literal('Action.Execute'),
    verb: z.literal(APPROVAL_VERB),
    data: z.discriminatedUnion('action', [
      z.object({ action: z.literal('approve'), id, rev: z.number().int().min(1) }),
      z.object({ action: z.literal('received'), id, followUpId: id }),
    ]),
  }),
})

export type ApprovalCardData = z.infer<typeof approvalSchema>['action']['data']

/** The data of an approval card click, or null for anything else. */
export function parseApprovalAction(value: unknown): ApprovalCardData | null {
  const r = approvalSchema.safeParse(value)
  return r.success ? r.data.action.data : null
}

/** The data of a follow-up card click, or null for anything else (another verb, or a ref of another follow-up). */
export function parseFollowUpAction(value: unknown): FollowUpCardData | null {
  const r = followUpSchema.safeParse(value)
  if (!r.success) return null
  const { action, followUpId, kind, ref } = r.data.action.data
  if (!followUpRefParts(ref, followUpId)) return null
  return { action, followUpId, kind, ref }
}

// ---------------------------------------------------------------- a WhatsApp message the team wrote (specs/client-messages.md)

export const CLIENT_MESSAGE_VERB = 'client_message'

export const MESSAGE_NOT_SENT: Record<MessageNotSentReason, string> = {
  late: 'Shadow could not send it on time. Please message the client yourself, or ask me again.',
  switched_off: 'sending messages is switched off for this client. Please message the client yourself.',
  client_inactive: 'the client is now inactive in Shadow.',
  group_changed: 'the WhatsApp group of the client has changed. Ask me again to send it to the new group.',
  refused: 'WhatsApp did not accept it. Please message the client yourself.',
}
export const MESSAGE_UNCONFIRMED = 'Shadow could not confirm that it went out. Please check the WhatsApp group before you send it again.'

/** "Thu, 31 Dec 2026, 12:00 pm" (IST) for an instant. */
export function formatSendAt(iso: string): string {
  const ist = new Date(Date.parse(iso) + 330 * 60_000).toISOString()
  return formatRemindAt(ist.slice(0, 10), ist.slice(11, 16))
}

/**
 * The approval card: client, WhatsApp group, time and the exact text, with Approve and Cancel. It always shows the
 * message's current state; Cancel stays until the job has taken the message.
 */
export function clientMessageCard(m: ClientMessageView, o: { siteUrl: string; now: Date }): AdaptiveCard {
  const client = safe(m.clientName, MAX_TITLE) || 'the client'
  const closed = m.status === 'expired' || (m.status === 'draft' && o.now.getTime() >= draftDeadline(m))
  const waiting = m.status === 'draft' && !closed
  const when = m.sendAt ? formatSendAt(m.sendAt) : 'Now, about a minute after Approve'
  const body: unknown[] = [
    heading(waiting ? `Send this to ${client} on WhatsApp?` : `WhatsApp message to ${client}`),
    facts([
      ['Group', safe(m.groupName, MAX_TITLE) || 'Name not saved in Shadow'],
      ['When', when],
    ]),
    // One block for each line: Teams does not reliably keep line breaks inside a block.
    { type: 'Container', style: 'emphasis', items: m.text.split('\n').map((line) => ({ ...exact(line || ' '), spacing: 'None' })) },
  ]
  const by = m.approvedBy ? `, approved by ${clip(plainText(m.approvedBy.name || 'someone'), 80)}` : ''
  const state = (value: string) => body.push(text(value, { weight: 'Bolder', separator: true, spacing: 'Medium' }))
  const small = (value: string) => body.push(text(value, { isSubtle: true, size: 'Small' }))

  if (waiting) {
    if (!m.ownWords) body.push(text('Worded by Shadow, please read it.', { weight: 'Bolder', color: 'Warning' }))
    small('Nothing is sent until you press Approve. The client sees it from the Virtual Accounting number.')
  } else if (closed) state('Closed: it was not approved in time. Nothing was sent.')
  else if (m.status === 'approved') state(m.sendAt ? `Scheduled for ${when}${by}.` : `Going out in about a minute${by}.`)
  else if (m.status === 'sending') state(`Sending${by}.`)
  else if (m.status === 'sent') state(`Sent${m.claimedAt ? `, ${formatIst(m.claimedAt)}` : ''}${by}.`)
  else if (m.status === 'unconfirmed') state(MESSAGE_UNCONFIRMED)
  else if (m.status === 'not_sent') state(`Not sent: ${MESSAGE_NOT_SENT[m.reason ?? 'late']}`)
  else state('Cancelled. Nothing was sent.')

  const button = (title: string, action: 'approve' | 'cancel', extra: Record<string, unknown> = {}) => ({
    type: 'Action.Execute',
    title,
    verb: CLIENT_MESSAGE_VERB,
    data: { action, id: m.id },
    ...extra,
  })
  const actions: unknown[] = []
  if (waiting) actions.push(button('Approve', 'approve', { style: 'positive' }), button('Cancel', 'cancel'))
  else if (m.status === 'approved') actions.push(button('Cancel message', 'cancel'))
  return card(body, [...actions, openUrl('Open client', clientUrl(o.siteUrl, m.clientId))])
}

const clientMessageSchema = z.object({
  action: z.object({
    type: z.literal('Action.Execute'),
    verb: z.literal(CLIENT_MESSAGE_VERB),
    data: z.object({ action: z.enum(['approve', 'cancel']), id }),
  }),
})

/** The data of a client message card click, or null for anything else. */
export function parseClientMessageAction(value: unknown): { action: 'approve' | 'cancel'; id: string } | null {
  const r = clientMessageSchema.safeParse(value)
  return r.success ? r.data.action.data : null
}
