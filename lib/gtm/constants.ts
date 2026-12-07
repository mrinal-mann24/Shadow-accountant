// Shadow GTM constants, copied from the Restaurant Neo CRM so both screens read the Sheet the same way.

export const STAGES = [
  'Yet to be connected',
  'Introduction',
  'Follow up',
  'Intent verified',
  'Evaluating',
  'Demo conducted',
  'Pilot',
  'Paid',
  'Parked',
  'Discard',
] as const

export const STAGE_DESC: Record<string, string> = {
  'Yet to be connected': 'not reached yet',
  Introduction: 'intro made, talking',
  Evaluating: 'good intent',
  'Intent verified': 'Raghav met them and understood their problem',
  'Demo scheduled': 'legacy stage, no longer used; kept only for leads already marked',
  'Demo conducted': 'Raghav connected the customer with his VA team (joint call or meeting). Called Demo completed before 26 Nov',
  'Demo completed': 'old name for Demo conducted (merged 26 Nov)',
  Pilot: "pilot started (data access given); default a month, 60-day free only by Raghav's case-by-case approval",
  Paid: 'pilot done and they have paid; a paying client',
  'Follow up': "met; they'd like to connect back but haven't shared full info (30-day check-in)",
  Parked: 'paused, may revisit (only if they said do not contact or not interested for now)',
  Discard: 'dead lead we will never pursue (wrong fit, closed, or a hard no)',
}

export const BUCKETS = ['TOFU', 'MOFU', 'BOFU', 'Follow up', 'Parked'] as const
export const BUCKET_DESC: Record<string, string> = {
  TOFU: 'yet to connect or intro',
  MOFU: 'evaluating (good intent) or demo',
  BOFU: 'pilot',
  'Follow up': '30-day check-in, no calls',
  Parked: 'parked or discard',
}

/** Status the lead takes when dropped on a column. Bucket columns map to a representative status, as in the CRM. */
export const COLUMN_TO_STATUS: Record<string, string> = {
  TOFU: 'Introduction',
  MOFU: 'Demo scheduled',
  BOFU: 'Pilot',
  ...Object.fromEntries(STAGES.map((s) => [s, s])),
}

export const STATUS_TO_BUCKET: Record<string, string> = {
  'Yet to be connected': 'TOFU',
  Introduction: 'TOFU',
  Evaluating: 'MOFU',
  'Intent verified': 'MOFU',
  'Demo scheduled': 'MOFU',
  'Demo completed': 'MOFU',
  'Demo conducted': 'MOFU',
  Pilot: 'BOFU',
  Paid: 'BOFU',
  'Follow up': 'Follow up',
  Parked: 'Parked',
  Discard: 'Parked',
}

export const PATHS = ['R', 'VA', 'R.VA', 'NA'] as const
export const PATH_DESC: Record<string, string> = { R: 'Recon', VA: 'Full stack', 'R.VA': 'Start as Recon, push for VA', NA: 'Not aware' }

export const STUCK = ['Demo or travel delay', 'Awaiting data access', 'Need partner approval', 'Demo pending'] as const

export const ONBOARDING_TARGET = 30

/** A lead note's type in the edit form; Call and Meeting prefix the note so the timeline tags it. */
export const NOTE_KINDS = ['Update', 'Call', 'Meeting'] as const
export type NoteKind = (typeof NOTE_KINDS)[number]
/** How far back a lead note may be dated (a call or meeting noted later). */
export const NOTE_DATE_MAX_DAYS_BACK = 90
export const DEFAULT_REFERRAL_RATE = 10000

export const APPENDIX = {
  intro:
    'Leads move left to right through these stages. Read a row as: what the stage means, how a lead gets there, what moves it on, and a simple example.',
  note: 'Nurture is not a separate stage. It was renamed Follow up on 20 Oct, so anything that was Nurture now sits in Follow up. Paid (added 7 Dec) comes after Pilot.',
  legacy:
    'Demo scheduled is no longer a stage. Leads already marked Demo scheduled keep it for now and show in their own column until they move on.',
  rows: [
    ['Yet to be connected', 'We know about this restaurant but have not spoken to anyone there yet.', 'We add a lead from a referral, a list or our own research.', 'We reach the owner or a decision maker for the first time.', 'A referrer shares a cafe name and we have not called yet.'],
    ['Introduction', 'We have been introduced and are talking, but have not met properly yet.', 'Someone introduces us, or the owner replies to our first message or call.', 'Raghav meets them. If they want to talk later, it goes to Follow up. If he understands their problem, it goes to Intent verified.', 'A friend connects us with a bakery owner on WhatsApp and a call is being set up.'],
    ['Follow up', 'We met them and they want to connect again, but they have not shared full details yet.', 'After a meeting they say talk later, or they go quiet before sharing details. Smaller leads with under 5 outlets, or leads with no reply after 3 drip messages, also sit here with a check in every 30 days.', 'They share their details or agree to a proper call, which moves them to Intent verified.', 'A two outlet restaurant owner says call me next month once the season is over.'],
    ['Intent verified', 'Raghav met them and understood their problem.', 'Raghav meets the owner or finance person and notes what is hurting them.', 'They show clear interest in solving it with us, which moves them to Evaluating.', 'An owner explains that matching daily sales with bank deposits takes hours every week.'],
    ['Evaluating', 'They have shown good intent and are seriously looking at our offer.', 'After the problem is clear, they ask questions, ask for a proposal or share some data.', 'Raghav connects them with his VA team for a joint call or meeting, which moves them to Demo conducted.', 'A restaurant group asks for our proposal and says they will review it with their partner.'],
    ['Demo conducted', 'Raghav has connected the customer with his VA team in a joint call or meeting.', 'The joint call or meeting with our team takes place.', 'They give us access to their data and the pilot starts, which moves them to Pilot.', 'After the joint call, the owner says he will share his POS and bank logins next week.'],
    ['Pilot', 'A one month pilot is running and they have given us access to their data.', 'They share data access and we start doing the work.', 'They agree to pay after the pilot. A 60 day free pilot is only allowed as an exception approved by Raghav.', 'A sweet shop chain shares its sales reports and we start the monthly reconciliation.'],
    ['Paid', 'The pilot is done and they have paid us. They are a paying client.', 'They pay after the pilot.', 'Nothing. They stay here while they pay.', 'The sweet shop chain pays for its first month after the pilot.'],
    ['Parked', 'The lead is paused and we may come back to it later.', 'Only when they say do not contact or not interested for now. Silence never parks a lead; quiet leads stay in Follow up.', 'They come back to us on their own, or the reason no longer applies.', 'An owner says they just signed with another firm and do not want calls this year.'],
    ['Discard', 'A dead lead we will never pursue: a wrong fit, a closed business, or a hard no.', 'We learn it is the wrong fit, the business has shut, or they give a firm no.', 'Nothing. It stays here.', 'A restaurant tells us it has closed all its outlets.'],
  ],
  stuckIntro: 'Stuck reason: a short tag in column W that says why an active lead is not moving. Leave it blank when nothing is blocking.',
  stuck: [
    ['Demo or travel delay', 'The demo or meeting slipped because of timing or someone travelling.'],
    ['Awaiting data access', 'We are waiting for them to share logins or reports.'],
    ['Need partner approval', 'The person we met needs a partner, owner or finance head to say yes.'],
    ['Demo pending', 'The next step is a demo or joint call that has not happened yet.'],
  ],
} as const

export const SCORE_RUBRIC =
  'Score 0 to 100 (rubric v2, per Jev QA 16 Oct): Jev funnel bucket (TOFU 10, MOFU 25, BOFU 45; Parked 0), plus 5 if demo done; outlets banded to the 5 to 60 ICP (15 in band, 3 under 5, 5 for 61 to 100, 0 for 100+, 5 unknown); recency with stall decay (15 if updated in 3 days, 8 in 7, then minus 5 per extra week, down to minus 15); files or data or a named outlet plus 10; decision maker plus 10; ball with Raghav 10, with lead 5; minus 10 no reply or RNR; minus 10 cooling, stall or soft no. Oh Bambai and Koriken capped at 55 until the books-closed handover. Hot 60 and above, Warm 40 to 59, Cold below 40.'

export const SENTIMENT_COLUMNS = ['warm', 'neutral', 'cooling', 'at risk', 'pending read'] as const
