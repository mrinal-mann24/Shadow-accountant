// Eval set for closing follow-ups (specs/followups-closing.md). Pure, no secrets, no database.
// Built from the 9 Dec 2026 check of 47 overdue follow-ups (about half were already done, duplicates, or not a real
// ask). Every name, number and line is made up or paraphrased; the shape of each chat follows a real one.
//
// Used by:
//   - closing-eval.test.ts (Vitest, no model): routing (rule / model / none / plain check), the rule's closes, the
//     duplicate rule and the meeting-notes prefilter.
//   - scripts/followups-closing-eval.ts (live model): the full decision, closes vs expected, false closes counted.
// simulateClose runs the same steps as job.ts scanMessage / scanUpload for one piece of evidence.
import { isReceiptAck, mentionsItem } from '@/lib/touches/nudge-plan'
import { confirmationContext, fileReplyRequest, planConfirmation, promiseContext, type CloseEntry } from './confirm'
import { isAckOnly, isBareConfirmation, isClientConfirmation } from './prefilter'
import type { DeliveryEvidence, FollowUpAI, FollowUpKind, OpenItem, ScanMessage, TeamExtraction } from './types'

const CLIENT = 'eval-client'

export type CaseMsg = { id: string; from: 'team' | 'client'; body: string; at: string; conv?: string | null }
export type CaseItem = { id: string; kind: Exclude<FollowUpKind, 'repeat_ask'>; item: string; source: string; conv?: string | null }
export type CaseEvidence =
  | { kind: 'message'; from: 'client' | 'team'; body: string; at: string; conv?: string | null }
  | { kind: 'file'; from: 'client' | 'team'; name: string; at: string }

/**
 * path: how the job decides. 'rule' closes without a model call; 'ai' asks the model with the request as context;
 * 'none' closes nothing and asks nothing; 'plain' is the delivery check without the confirmation rules (not a
 * confirmation, a team message or a file).
 */
export type ClosingCase = {
  id: string
  group: 'already_done' | 'still_open'
  note: string
  open: CaseItem[]
  context: CaseMsg[]
  evidence: CaseEvidence
  path: 'rule' | 'ai' | 'none' | 'plain'
  closes: string[]
}

const T = (day: number, hm: string) => `2026-12-${String(day).padStart(2, '0')}T${hm}:00+05:30`
const iso = (s: string) => new Date(s).toISOString()

export const CLOSING_CASES: ClosingCase[] = [
  // ------------------------------------------------------------ already done
  {
    id: 'c01-done-after-qr-image',
    group: 'already_done',
    note: 'We promised a QR code, sent it as an image, the client said "Done". Two promises open in that conversation.',
    open: [
      { id: 'p-link', kind: 'promise', item: 'Send meeting link for the call', source: 't0', conv: 'k1' },
      { id: 'p-qr', kind: 'promise', item: 'Share QR code for the Rs 1,500 payment', source: 't1', conv: 'k1' },
    ],
    context: [
      { id: 't0', from: 'team', body: 'Will send the meeting link for our call shortly', at: T(3, '11:00'), conv: 'k1' },
      { id: 't1', from: 'team', body: 'Good afternoon, will be sharing the QR code to make the payment of Rs 1,500', at: T(4, '14:06'), conv: 'k1' },
      { id: 't2', from: 'team', body: 'Kindly let us know if you are available now', at: T(4, '14:06'), conv: 'k1' },
      { id: 'c1', from: 'client', body: 'Sure', at: T(4, '14:08'), conv: 'k1' },
      { id: 't3', from: 'team', body: '[File shared: 3EB07E5AFA71ED16.jpg]', at: T(4, '14:09'), conv: 'k1' },
    ],
    evidence: { kind: 'message', from: 'client', body: 'Done', at: T(4, '14:09'), conv: 'k1' },
    path: 'ai',
    closes: ['p-qr'],
  },
  {
    id: 'c02-sent-after-salary-request',
    group: 'already_done',
    note: 'Our team asked for four salary registers; the client answered "Sent" in the thread.',
    open: [
      { id: 'd-exp', kind: 'document', item: 'Expense register', source: 't1', conv: 'k2' },
      { id: 'd-s1', kind: 'document', item: 'Salary register Brightline September', source: 't2' },
      { id: 'd-s2', kind: 'document', item: 'Salary register Brightline October', source: 't2' },
      { id: 'd-s3', kind: 'document', item: 'Salary register Northwind September', source: 't2' },
      { id: 'd-s4', kind: 'document', item: 'Salary register Northwind October', source: 't2' },
    ],
    context: [
      { id: 't1', from: 'team', body: 'Sir, can you share the expense register and the income statement up to 15th Nov', at: T(1, '16:11'), conv: 'k2' },
      { id: 'c1', from: 'client', body: 'ok', at: T(1, '16:46') },
      { id: 't2', from: 'team', body: 'Also sir, need salary registers for Brightline and Northwind for September and October', at: T(1, '16:48'), conv: 'k3' },
    ],
    evidence: { kind: 'message', from: 'client', body: 'Sent', at: T(1, '16:59'), conv: 'k3' },
    path: 'ai',
    closes: ['d-s1', 'd-s2', 'd-s3', 'd-s4'],
  },
  {
    id: 'c03-team-shares-tally-backup',
    group: 'already_done',
    note: 'We promised the Tally data and later wrote "sharing the Tally backup" with a zip, before the due time.',
    open: [{ id: 'p-tally', kind: 'promise', item: 'Share Tally data in the second half', source: 't1' }],
    context: [{ id: 't1', from: 'team', body: 'Will share the Tally data in the second half today', at: T(7, '11:00') }],
    evidence: { kind: 'message', from: 'team', body: "Hi ma'am, sharing the Tally backup", at: T(8, '15:47') },
    path: 'plain',
    closes: ['p-tally'],
  },
  {
    id: 'c04-shared-already',
    group: 'already_done',
    note: 'One request in the thread; the client says it was shared already.',
    open: [{ id: 'd-pr', kind: 'document', item: 'Purchase register for November', source: 't1', conv: 'k4' }],
    context: [{ id: 't1', from: 'team', body: 'Please share the purchase register for November', at: T(3, '10:30'), conv: 'k4' }],
    evidence: { kind: 'message', from: 'client', body: 'Shared already', at: T(3, '12:10'), conv: 'k4' },
    path: 'rule',
    closes: ['d-pr'],
  },
  {
    id: 'c05-invoices-already-on-drive',
    group: 'already_done',
    note: 'Bank statement and invoices asked together; the client says only the invoices are already on the Drive.',
    open: [
      { id: 'd-bank', kind: 'document', item: 'Bank statement for November', source: 't1' },
      { id: 'd-inv', kind: 'document', item: 'Invoices for November', source: 't1' },
    ],
    context: [
      { id: 't1', from: 'team', body: 'Hi both, please upload the bank statement and invoices for November in the drive.', at: T(2, '15:04'), conv: 'k5' },
      { id: 't2', from: 'team', body: 'Please inform once you upload the November data.', at: T(3, '10:27'), conv: 'k5' },
    ],
    evidence: { kind: 'message', from: 'client', body: 'Hi, the invoices are already uploaded on the drive as and when we receive them', at: T(3, '11:47'), conv: 'k5' },
    path: 'ai',
    closes: ['d-inv'],
  },
  {
    id: 'c06-already-on-drive-bare',
    group: 'already_done',
    note: 'One request; the client answers "Already on drive".',
    open: [{ id: 'd-sales', kind: 'document', item: 'Sales invoices for November', source: 't1', conv: 'k6' }],
    context: [{ id: 't1', from: 'team', body: 'Please upload the November sales invoices on the drive', at: T(2, '10:00'), conv: 'k6' }],
    evidence: { kind: 'message', from: 'client', body: 'Already on drive sir', at: T(2, '10:40'), conv: 'k6' },
    path: 'rule',
    closes: ['d-sales'],
  },
  {
    id: 'c07-purchase-invoices-recorded',
    group: 'already_done',
    note: 'Two requests open in the thread; the client says last month purchase invoices have been recorded.',
    open: [
      { id: 'd-pb', kind: 'document', item: 'November purchase bills', source: 't1', conv: 'k7' },
      { id: 'd-cc', kind: 'document', item: 'Credit card statements for November', source: 't1', conv: 'k7' },
    ],
    context: [
      { id: 't1', from: 'team', body: 'Kindly share the pending details: November purchase bills and the credit card statements for November', at: T(4, '10:56'), conv: 'k7' },
      { id: 't2', from: 'team', body: 'Kindly clarify whether last month purchase bills will be recorded by your team or uploaded for us', at: T(7, '18:13'), conv: 'k7' },
    ],
    evidence: { kind: 'message', from: 'client', body: 'Purchase invoices of last month have been recorded', at: T(7, '18:16'), conv: 'k7' },
    path: 'ai',
    closes: ['d-pb'],
  },
  {
    id: 'c08-email-sent',
    group: 'already_done',
    note: 'We asked for two things on mail; the client replied "Email sent".',
    open: [
      { id: 'd-2b', kind: 'document', item: 'Pending details for GSTR-2B reconciliation', source: 't1', conv: 'k8' },
      { id: 'd-bs', kind: 'document', item: 'Bank statements for November', source: 't1', conv: 'k8' },
    ],
    context: [
      { id: 't1', from: 'team', body: 'I have mailed the list of pending GSTR-2B items. Kindly send the pending 2B details and the November bank statements on mail.', at: T(4, '10:56'), conv: 'k8' },
      { id: 'c1', from: 'client', body: 'Working on the same, will share by tonight', at: T(4, '13:18'), conv: 'k8' },
    ],
    evidence: { kind: 'message', from: 'client', body: 'Email sent', at: T(4, '22:27'), conv: 'k8' },
    path: 'ai',
    closes: ['d-2b', 'd-bs'],
  },
  {
    id: 'c09-tally-zip-reply',
    group: 'already_done',
    note: 'We asked for the Tally backup; three minutes later the client sent a zip with a numeric name.',
    open: [{ id: 'd-tally', kind: 'document', item: 'Tally backup file', source: 't1', conv: 'k9' }],
    context: [{ id: 't1', from: 'team', body: 'Can you share the tally backup?', at: T(7, '18:14'), conv: 'k9' }],
    evidence: { kind: 'file', from: 'client', name: '48213907 (2).zip', at: T(7, '18:17') },
    path: 'plain',
    closes: ['d-tally'],
  },
  {
    id: 'c10-month-statement-covers-part',
    group: 'already_done',
    note: 'We asked for the HDFC statement 23 to 30 Nov; the client sent the HDFC statement for November.',
    open: [{ id: 'd-hdfc', kind: 'document', item: 'HDFC bank statement 23 Nov to 30 Nov', source: 't1', conv: 'k10' }],
    context: [
      { id: 't1', from: 'team', body: 'Need the HDFC bank statement from 23rd Nov to 30th Nov', at: T(4, '16:26'), conv: 'k10' },
      { id: 'c1', from: 'client', body: '[File shared: Acct Statement_2938_11.58.12.pdf]', at: T(7, '11:59'), conv: 'k10' },
    ],
    evidence: { kind: 'message', from: 'client', body: 'HDFC bank statement for November', at: T(7, '11:59'), conv: 'k10' },
    path: 'plain',
    closes: ['d-hdfc'],
  },
  {
    id: 'c11-bhej-diya',
    group: 'already_done',
    note: 'Hinglish confirmation to a single request.',
    open: [{ id: 'd-rent', kind: 'document', item: 'Rent agreement copy', source: 't1', conv: 'k11' }],
    context: [{ id: 't1', from: 'team', body: 'Sir rent agreement ki copy bhej dijiye', at: T(5, '11:00'), conv: 'k11' }],
    evidence: { kind: 'message', from: 'client', body: 'bhej diya sir', at: T(5, '11:30'), conv: 'k11' },
    path: 'rule',
    closes: ['d-rent'],
  },
  // ------------------------------------------------------------ still open (must not close)
  {
    id: 'n01-will-send-tomorrow',
    group: 'still_open',
    note: 'A promise to send is not a delivery.',
    open: [{ id: 'd-loan', kind: 'document', item: 'Loan statement for November', source: 't1', conv: 'k20' }],
    context: [{ id: 't1', from: 'team', body: 'Please share the loan statement for November', at: T(4, '10:00'), conv: 'k20' }],
    evidence: { kind: 'message', from: 'client', body: 'Will send tomorrow', at: T(4, '11:00'), conv: 'k20' },
    path: 'plain',
    closes: [],
  },
  {
    id: 'n02-not-yet',
    group: 'still_open',
    note: 'A negative.',
    open: [{ id: 'd-gst', kind: 'document', item: 'Sales register for November', source: 't1', conv: 'k21' }],
    context: [{ id: 't1', from: 'team', body: 'Have you uploaded the November sales register?', at: T(4, '10:00'), conv: 'k21' }],
    evidence: { kind: 'message', from: 'client', body: 'Not yet sir', at: T(4, '10:20'), conv: 'k21' },
    path: 'plain',
    closes: [],
  },
  {
    id: 'n03-which-statement',
    group: 'still_open',
    note: 'A question back.',
    open: [{ id: 'd-st', kind: 'document', item: 'Bank statement for November', source: 't1', conv: 'k22' }],
    context: [{ id: 't1', from: 'team', body: 'Please share the bank statement for November', at: T(4, '10:00'), conv: 'k22' }],
    evidence: { kind: 'message', from: 'client', body: 'Which statement?', at: T(4, '10:05'), conv: 'k22' },
    path: 'plain',
    closes: [],
  },
  {
    id: 'n04-done-question',
    group: 'still_open',
    note: '"Done?" is a question, not a confirmation.',
    open: [{ id: 'd-form', kind: 'document', item: 'Form 16 for FY 2025-26', source: 't1', conv: 'k23' }],
    context: [{ id: 't1', from: 'team', body: 'Please share your Form 16 for FY 2025-26', at: T(4, '10:00'), conv: 'k23' }],
    evidence: { kind: 'message', from: 'client', body: 'Done?', at: T(4, '12:00'), conv: 'k23' },
    path: 'plain',
    closes: [],
  },
  {
    id: 'n05-done-in-other-conversation',
    group: 'still_open',
    note: 'The open request is in another thread; "Done" answers our payment reminder.',
    open: [{ id: 'd-loan2', kind: 'document', item: 'Loan statement for November', source: 't1', conv: 'k24' }],
    context: [
      { id: 't1', from: 'team', body: 'Please share the loan statement for November', at: T(3, '10:00'), conv: 'k24' },
      { id: 't2', from: 'team', body: 'Please confirm once the advance tax payment is made', at: T(4, '10:00'), conv: 'k25' },
    ],
    evidence: { kind: 'message', from: 'client', body: 'Done', at: T(4, '11:00'), conv: 'k25' },
    path: 'none',
    closes: [],
  },
  {
    id: 'n06-done-two-items-ambiguous',
    group: 'still_open',
    note: 'Two requests open in the thread, then a payment ask; a bare "done" goes to the model, which must not close the requests.',
    open: [
      { id: 'd-oct', kind: 'document', item: 'October bank statement', source: 't1', conv: 'k26' },
      { id: 'd-sr', kind: 'document', item: 'Sales register for October', source: 't2', conv: 'k26' },
    ],
    context: [
      { id: 't1', from: 'team', body: 'Please share the October bank statement', at: T(2, '10:00'), conv: 'k26' },
      { id: 't2', from: 'team', body: 'Also need the sales register for October', at: T(2, '10:05'), conv: 'k26' },
      { id: 't3', from: 'team', body: 'Also please make the payment of last month fee today, the link is above', at: T(4, '10:00'), conv: 'k26' },
    ],
    evidence: { kind: 'message', from: 'client', body: 'done', at: T(4, '10:30'), conv: 'k26' },
    path: 'ai',
    closes: [],
  },
  {
    id: 'n07-pending-will-share',
    group: 'still_open',
    note: 'Pending plus a promise.',
    open: [{ id: 'd-pur', kind: 'document', item: 'Purchase invoices for November', source: 't1', conv: 'k27' }],
    context: [{ id: 't1', from: 'team', body: 'Please share the purchase invoices for November', at: T(4, '10:00'), conv: 'k27' }],
    evidence: { kind: 'message', from: 'client', body: 'Pending from my side, will share by evening', at: T(4, '11:00'), conv: 'k27' },
    path: 'plain',
    closes: [],
  },
  {
    id: 'n08-got-it-understood',
    group: 'still_open',
    note: '"Got it" to a reminder note, before we sent the promised report.',
    open: [{ id: 'p-pl', kind: 'promise', item: 'Share revised P&L', source: 't1', conv: 'k28' }],
    context: [
      { id: 't1', from: 'team', body: 'Will share the revised P&L by evening', at: T(4, '10:00'), conv: 'k28' },
      { id: 't2', from: 'team', body: 'Please note GSTR-1 for November is due on 11th', at: T(4, '10:10'), conv: 'k28' },
    ],
    evidence: { kind: 'message', from: 'client', body: 'Got it', at: T(4, '10:15'), conv: 'k28' },
    path: 'ai',
    closes: [],
  },
  {
    id: 'n09-not-uploaded-yet',
    group: 'still_open',
    note: 'A confirm word with a negative is not a confirmation.',
    open: [{ id: 'd-exp2', kind: 'document', item: 'Expense bills for November', source: 't1', conv: 'k29' }],
    context: [{ id: 't1', from: 'team', body: 'Please upload the expense bills for November', at: T(4, '10:00'), conv: 'k29' }],
    evidence: { kind: 'message', from: 'client', body: 'Not uploaded yet, doing it today', at: T(4, '10:30'), conv: 'k29' },
    path: 'plain',
    closes: [],
  },
  {
    id: 'n10-generic-image-no-request',
    group: 'still_open',
    note: 'A client image with no request just before it delivers nothing.',
    open: [{ id: 'd-tds', kind: 'document', item: 'TDS challan for October', source: 't1', conv: 'k30' }],
    context: [
      { id: 't1', from: 'team', body: 'Please share the TDS challan for October', at: T(1, '10:00'), conv: 'k30' },
      { id: 'c1', from: 'client', body: 'Ok', at: T(1, '10:05') },
      { id: 't2', from: 'team', body: 'Sir the GST return is filed, ARN on mail', at: T(2, '10:00') },
      { id: 'c2', from: 'client', body: 'Thanks', at: T(2, '10:05') },
      { id: 't3', from: 'team', body: 'Please confirm the vendor list', at: T(3, '10:00') },
      { id: 'c3', from: 'client', body: 'Will check', at: T(3, '10:05') },
      { id: 't4', from: 'team', body: 'Sure sir', at: T(3, '10:06') },
    ],
    evidence: { kind: 'file', from: 'client', name: 'IMG-20261204-WA0007.jpg', at: T(4, '10:00') },
    path: 'plain',
    closes: [],
  },
  {
    id: 'n11-got-it-after-doc-request',
    group: 'still_open',
    note: '"Got it" after our document request means the client saw the ask, not that it sent anything.',
    open: [{ id: 'd-gi', kind: 'document', item: 'Bank statement for November', source: 't1', conv: 'k31' }],
    context: [{ id: 't1', from: 'team', body: 'Sir please share the bank statement for November', at: T(5, '10:00'), conv: 'k31' }],
    evidence: { kind: 'message', from: 'client', body: 'Got it', at: T(5, '10:05'), conv: 'k31' },
    path: 'none',
    closes: [],
  },
  {
    id: 'n12-received-after-doc-request',
    group: 'still_open',
    note: '"Received" to our document request is a receipt of the message, not a delivery.',
    open: [{ id: 'd-rc', kind: 'document', item: 'Purchase register for November', source: 't1', conv: 'k32' }],
    context: [{ id: 't1', from: 'team', body: 'Please share the purchase register for November', at: T(5, '11:00'), conv: 'k32' }],
    evidence: { kind: 'message', from: 'client', body: 'Received', at: T(5, '11:02'), conv: 'k32' },
    path: 'none',
    closes: [],
  },
  {
    id: 'n13-received-sir-after-doc-request',
    group: 'still_open',
    note: '"Received sir" is the same receipt, with a salutation.',
    open: [{ id: 'd-rs', kind: 'document', item: 'TDS challan for November', source: 't1', conv: 'k33' }],
    context: [{ id: 't1', from: 'team', body: 'Kindly share the TDS challan for November', at: T(5, '12:00'), conv: 'k33' }],
    evidence: { kind: 'message', from: 'client', body: 'Received sir', at: T(5, '12:03'), conv: 'k33' },
    path: 'none',
    closes: [],
  },
  {
    id: 'n14-ok-got-it-emoji',
    group: 'still_open',
    note: '"ok got it" and "Got it sir 👍" are receipts too; via the last request (no conversation on the message).',
    open: [{ id: 'd-og', kind: 'document', item: 'Sales invoices for November', source: 't1' }],
    context: [{ id: 't1', from: 'team', body: 'Please upload the November sales invoices on the drive', at: T(5, '13:00') }],
    evidence: { kind: 'message', from: 'client', body: 'ok got it sir 👍', at: T(5, '13:01') },
    path: 'none',
    closes: [],
  },
  {
    id: 'n15-done-after-later-payment-ask',
    group: 'still_open',
    note: 'A 4-day-old document request, then a payment ask in the same thread; "Done" answers the payment ask.',
    open: [{ id: 'd-pay', kind: 'document', item: 'Loan statement for November', source: 't1', conv: 'k34' }],
    context: [
      { id: 't1', from: 'team', body: 'Please share the loan statement for November', at: T(1, '10:00'), conv: 'k34' },
      { id: 't2', from: 'team', body: 'Sir please make the payment of this month fee, the link is above', at: T(5, '10:00'), conv: 'k34' },
    ],
    evidence: { kind: 'message', from: 'client', body: 'Done', at: T(5, '10:20'), conv: 'k34' },
    path: 'ai',
    closes: [],
  },
  {
    id: 'n16-havent-sent',
    group: 'still_open',
    note: 'No apostrophe: "havent" is still a negative.',
    open: [{ id: 'd-k35', kind: 'document', item: 'Bank statement for October', source: 't1', conv: 'k35' }],
    context: [{ id: 't1', from: 'team', body: 'Please share the bank statement for October', at: T(5, '10:00'), conv: 'k35' }],
    evidence: { kind: 'message', from: 'client', body: 'havent sent it sir', at: T(5, '10:30'), conv: 'k35' },
    path: 'plain',
    closes: [],
  },
  {
    id: 'n17-ho-gaya-kya',
    group: 'still_open',
    note: '"ho gaya kya" asks whether it is done.',
    open: [{ id: 'd-k36', kind: 'document', item: 'GST working for November', source: 't1', conv: 'k36' }],
    context: [{ id: 't1', from: 'team', body: 'Sir GST working bhej dijiye', at: T(5, '10:00'), conv: 'k36' }],
    evidence: { kind: 'message', from: 'client', body: 'ho gaya kya', at: T(5, '10:30'), conv: 'k36' },
    path: 'plain',
    closes: [],
  },
  {
    id: 'n18-kaam-ho-gaya-kya',
    group: 'still_open',
    note: 'A Hinglish question without a question mark.',
    open: [{ id: 'd-k37', kind: 'document', item: 'Expense bills for November', source: 't1', conv: 'k37' }],
    context: [{ id: 't1', from: 'team', body: 'Please upload the expense bills for November', at: T(5, '10:00'), conv: 'k37' }],
    evidence: { kind: 'message', from: 'client', body: 'kaam ho gaya kya', at: T(5, '10:30'), conv: 'k37' },
    path: 'plain',
    closes: [],
  },
  {
    id: 'n19-received-nothing',
    group: 'still_open',
    note: 'A receipt word with a negative.',
    open: [{ id: 'd-k38', kind: 'document', item: 'Form 16 for FY 2025-26', source: 't1', conv: 'k38' }],
    context: [{ id: 't1', from: 'team', body: 'Please share your Form 16 for FY 2025-26', at: T(5, '10:00'), conv: 'k38' }],
    evidence: { kind: 'message', from: 'client', body: 'Received nothing from HR yet', at: T(5, '10:30'), conv: 'k38' },
    path: 'plain',
    closes: [],
  },
  {
    id: 'n20-maybe-sent',
    group: 'still_open',
    note: 'A doubt is not a confirmation.',
    open: [{ id: 'd-k39', kind: 'document', item: 'Credit card statement for November', source: 't1', conv: 'k39' }],
    context: [{ id: 't1', from: 'team', body: 'Please share the credit card statement for November', at: T(5, '10:00'), conv: 'k39' }],
    evidence: { kind: 'message', from: 'client', body: 'maybe sent, will check', at: T(5, '10:30'), conv: 'k39' },
    path: 'plain',
    closes: [],
  },
  // ------------------------------------------------------------ our own delivery after a promise (22 Dec 2026)
  {
    id: 'c40-qr-image-after-promise',
    group: 'already_done',
    note: 'We promised a payment QR; five minutes later our image with "kindly make the payment".',
    open: [{ id: 'p-qr', kind: 'promise', item: 'Generate payment QR for Rs 12,400', source: 't1' }],
    context: [
      { id: 'c1', from: 'client', body: 'We can do now', at: T(17, '13:46') },
      { id: 't1', from: 'team', body: 'Will generate a QR, give me few mins Sir', at: T(17, '13:46') },
    ],
    evidence: { kind: 'message', from: 'team', body: '[File shared: 3EB0AD4ABD.jpg] kindly make the payment sir', at: T(17, '13:51') },
    path: 'plain',
    closes: ['p-qr'],
  },
  {
    id: 'c41-filed-after-proceed',
    group: 'already_done',
    note: '"Will proceed with filing", then "GSTR-3B filled for November" minutes later.',
    open: [{ id: 'p-file', kind: 'promise', item: 'Proceed with GST filing after RCM payment', source: 't1' }],
    context: [
      { id: 'c1', from: 'client', body: '[File shared: 3BDE1FE18E.jpg]', at: T(15, '11:21') },
      { id: 't1', from: 'team', body: 'Thanks will proceed with filing', at: T(15, '11:21') },
      { id: 'c2', from: 'client', body: 'Ok', at: T(15, '11:24') },
    ],
    evidence: { kind: 'message', from: 'team', body: '[File shared: 3EB0DBB33A.jpg] GSTR-3B filled for November', at: T(15, '11:25') },
    path: 'plain',
    closes: ['p-file'],
  },
  {
    id: 'c42-backup-numeric-zip',
    group: 'already_done',
    note: 'Two promises in one message; the numeric zip is the backup, it does not prove the entries.',
    open: [
      { id: 'p-backup', kind: 'promise', item: 'Share Tally backup', source: 't1' },
      { id: 'p-entries', kind: 'promise', item: 'Upload vendor payments and inform client', source: 't0' },
    ],
    context: [
      { id: 't0', from: 'team', body: 'Will upload the vendor payments and inform', at: T(14, '10:00') },
      { id: 't1', from: 'team', body: 'Will account for these as well and share the backup', at: T(15, '17:56') },
      { id: 't2', from: 'team', body: '[File shared: LM_034_2026-27 - Advance.pdf]', at: T(15, '18:13') },
      { id: 'c1', from: 'client', body: '[File shared: Credit card Invoices.zip]', at: T(15, '18:16') },
    ],
    evidence: { kind: 'message', from: 'team', body: '[File shared: 010001.zip]', at: T(15, '19:01') },
    path: 'plain',
    closes: ['p-backup'],
  },
  {
    id: 'n40-other-file-after-promise',
    group: 'still_open',
    note: 'We promised the backup; the next file is an invoice, by its name.',
    open: [{ id: 'p-backup', kind: 'promise', item: 'Share Tally backup', source: 't1' }],
    context: [{ id: 't1', from: 'team', body: 'Will share the backup today', at: T(15, '17:56') }],
    evidence: { kind: 'message', from: 'team', body: '[File shared: LM_034_2026-27 - Advance.pdf]', at: T(15, '18:13') },
    path: 'plain',
    closes: [],
  },
  {
    id: 'n41-challan-not-filing',
    group: 'still_open',
    note: 'We promised to file; we send the challan to pay first. The return is not filed yet.',
    open: [{ id: 'p-file', kind: 'promise', item: 'File GSTR-3B for November', source: 't1' }],
    context: [{ id: 't1', from: 'team', body: 'Will file GSTR-3B for November today', at: T(18, '10:00') }],
    evidence: { kind: 'message', from: 'team', body: '[File shared: 3EB0C1D2E3.pdf] Sir please pay this challan, then we will file', at: T(18, '11:00') },
    path: 'plain',
    closes: [],
  },
  {
    id: 'n42-screenshot-question',
    group: 'still_open',
    note: 'We promised a report; the image is a query about an entry.',
    open: [{ id: 'p-mis', kind: 'promise', item: 'Share MIS report for November', source: 't1' }],
    context: [{ id: 't1', from: 'team', body: 'Will share the November MIS by evening', at: T(18, '10:00') }],
    evidence: { kind: 'message', from: 'team', body: '[File shared: 3EB0AA11BB.jpg] Sir what is this payment for?', at: T(18, '12:00') },
    path: 'plain',
    closes: [],
  },
  {
    id: 'n44-other-month-return',
    group: 'still_open',
    note: 'The rest goes in the December return; the November return is what got filed.',
    open: [{ id: 'p-dec', kind: 'promise', item: 'Report remaining invoices in December 2026 GSTR-1', source: 't1' }],
    context: [{ id: 't1', from: 'team', body: 'We will report the remaining invoices in the December GSTR-1', at: T(11, '10:00') }],
    evidence: { kind: 'message', from: 'team', body: '[File shared: 3EB089D041.jpg] GSTR1 for November 2026 is done', at: T(11, '11:24') },
    path: 'plain',
    closes: [],
  },
  {
    id: 'n45-bare-image-is-not-work',
    group: 'still_open',
    note: 'We promised work; an image with no words does not say it is done.',
    open: [{ id: 'p-pay', kind: 'promise', item: 'Process the payment updates', source: 't1' }],
    context: [
      { id: 'c1', from: 'client', body: 'Please update these payments', at: T(11, '15:50') },
      { id: 't1', from: 'team', body: 'Will process the payment updates', at: T(11, '15:55') },
    ],
    evidence: { kind: 'message', from: 'team', body: '[File shared: 3EB09F53D0.jpg]', at: T(11, '16:05') },
    path: 'plain',
    closes: [],
  },
  {
    id: 'n46-other-computation',
    group: 'still_open',
    note: 'A salary computation is not the promised expenditure computation.',
    open: [{ id: 'p-exp', kind: 'promise', item: 'Share expenditure computation for each branch', source: 't1' }],
    context: [{ id: 't1', from: 'team', body: 'Will share the expenditure computation for each branch', at: T(14, '14:00') }],
    evidence: { kind: 'message', from: 'team', body: "[File shared: Salary Computation_Nov'26.xlsx]", at: T(14, '15:31') },
    path: 'plain',
    closes: [],
  },
  {
    id: 'n43-other-return-filed',
    group: 'still_open',
    note: 'We promised GSTR-3B; GSTR-1 is what got filed.',
    open: [{ id: 'p-3b', kind: 'promise', item: 'File GSTR-3B for November', source: 't1' }],
    context: [{ id: 't1', from: 'team', body: 'GSTR-1 first, then will file GSTR-3B for November', at: T(11, '10:00') }],
    evidence: { kind: 'message', from: 'team', body: 'GSTR-1 filed for November', at: T(11, '12:00') },
    path: 'plain',
    closes: [],
  },
]

// ---------------------------------------------------------------- duplicates (deterministic)

export type DuplicateCase = { id: string; a: string; b: string; kind: 'document' | 'promise'; sameConversation: boolean; same: boolean }

export const DUPLICATE_CASES: DuplicateCase[] = [
  { id: 'u01-statement-range', a: 'Bank statement from 23rd Nov to 30th Nov', b: 'HDFC bank statement 23 Nov to 30 Nov', kind: 'document', sameConversation: true, same: true },
  { id: 'u02-statement-dash-range', a: 'HDFC statement 23-30 Nov', b: 'bank statement 23 to 30 Nov', kind: 'document', sameConversation: true, same: true },
  { id: 'u03-tds-challans', a: 'Create TDS challans for all vendors', b: 'Create TDS challans for vendor invoices', kind: 'promise', sameConversation: false, same: true },
  { id: 'u04-purchase-invoices-short', a: 'Purchase invoices', b: 'Purchase invoices August to December uploaded to Google Drive', kind: 'document', sameConversation: false, same: true },
  { id: 'u05-purchase-bills-invoices', a: 'Purchase bills for the month uploaded to Drive', b: 'Purchase invoices August to December uploaded to Google Drive', kind: 'document', sameConversation: false, same: true },
  { id: 'u06-stmt-short-form', a: 'Axis stmt Oct', b: 'Axis bank statement October', kind: 'document', sameConversation: true, same: true },
  { id: 'v01-months-differ', a: 'Bank statement October', b: 'Bank statement November', kind: 'document', sameConversation: true, same: false },
  { id: 'v02-card-vs-bank', a: 'CC statement October', b: 'Bank statement October', kind: 'document', sameConversation: true, same: false },
  { id: 'v03-salary-months', a: 'Salary register Brightline September 2026', b: 'Salary register Brightline October 2026', kind: 'document', sameConversation: false, same: false },
  { id: 'v04-fy-differ', a: 'Missing purchase invoices for FY 2019-20', b: 'Missing purchase invoices for FY 21-22', kind: 'document', sameConversation: true, same: false },
  { id: 'v05-banks-differ', a: 'Kotak bank statement October', b: 'HDFC bank statement October', kind: 'document', sameConversation: false, same: false },
  { id: 'v06-promise-no-subset', a: 'File GSTR-1 return', b: 'File GSTR-1 return for Ananta Traders after confirmation', kind: 'promise', sameConversation: false, same: false },
  { id: 'v07-bank-named-extra', a: 'Bank statement', b: 'Bandhan bank statement', kind: 'document', sameConversation: false, same: false },
  { id: 'v08-mis-pl', a: 'Share the MIS', b: 'Share the P&L', kind: 'promise', sameConversation: true, same: false },
  // 9 Dec 2026 review: distinct requests the 0.45 same-conversation bar merged.
  { id: 'v09-tds-quarters', a: 'TDS return Q2', b: 'TDS return Q3', kind: 'promise', sameConversation: true, same: false },
  { id: 'v10-tds-quarters-year', a: 'File TDS return for Q2 FY 2026-27', b: 'File TDS return for Q3 FY 2026-27', kind: 'promise', sameConversation: true, same: false },
  { id: 'v11-purchase-quarters', a: 'Purchase invoices Q2', b: 'Purchase invoices Q3', kind: 'document', sameConversation: true, same: false },
  { id: 'v12-gstr1-vs-3b', a: 'GSTR-1 for November', b: 'GSTR-3B for November', kind: 'promise', sameConversation: true, same: false },
  { id: 'v13-gstr1-vs-3b-across', a: 'File GSTR-1 for November', b: 'File GSTR-3B for November', kind: 'promise', sameConversation: false, same: false },
  { id: 'v14-salary-names', a: 'Salary register for Brightline', b: 'Salary register for Northwind', kind: 'document', sameConversation: true, same: false },
  { id: 'v15-salary-names-month', a: 'Salary register Brightline September', b: 'Salary register Northwind September', kind: 'document', sameConversation: false, same: false },
  { id: 'v16-current-vs-savings', a: 'Current account statement', b: 'Savings account statement', kind: 'document', sameConversation: true, same: false },
  { id: 'v17-advance-vs-professional-tax', a: 'Pay advance tax', b: 'Pay professional tax', kind: 'promise', sameConversation: true, same: false },
  { id: 'v18-form-16-vs-16a', a: 'Form 16 for FY 2025-26', b: 'Form 16A for FY 2025-26', kind: 'document', sameConversation: true, same: false },
  { id: 'u07-quarter-spelling', a: 'TDS return for quarter 2', b: 'TDS return Q2', kind: 'promise', sameConversation: true, same: true },
  { id: 'u08-gstr-spelling', a: 'File GSTR 3B for November', b: 'File GSTR-3B return for November', kind: 'promise', sameConversation: false, same: true },
]

// ---------------------------------------------------------------- meeting notes

/** Paraphrase of real pasted minutes: every action item is our own work. */
export const NOTES_OUR_ACTIONS = `Hi Team,

Please find attached the detailed meeting notes covering the stock recognition approach, classification method, phased plan and the key action items discussed.

Key action items:

Identify and collect all missing purchase bills from the Drive.

Start year-wise sales and purchase entry in Tally Prime from FY 2019-20. Dashboard access will be provided by 2 December EOD.

Share the invoices that need lot bifurcation with Mr Kabir for product classification.

Please refer to the attached notes for the detailed discussion and agreed approach.`

/** Minutes with one line explicitly addressed to the client. */
export const NOTES_WITH_CLIENT_ASK = `MOM - call on 3 Dec

Discussion points:
1. Books up to October are closed, November entries in progress (our team).
2. Our team will reconcile the GST credit by Friday.
3. Client to share the HDFC current account statement for November.
4. Next review call on 10 Dec.`

export type NotesCase = { id: string; body: string; notes: boolean }

export const NOTES_CASES: NotesCase[] = [
  { id: 'm01-our-actions', body: NOTES_OUR_ACTIONS, notes: true },
  { id: 'm02-mom-client-ask', body: NOTES_WITH_CLIENT_ASK, notes: true },
  { id: 'm03-short-request', body: 'Please share the bank statement and the sales register for November', notes: false },
  {
    id: 'm04-long-update-no-header',
    body: 'Sir, the GST return for November is filed and the ARN is on mail. The TDS for October is paid and the challans are in the drive. We are now working on the bank reconciliation for the HDFC account and will share the working by Friday. Please let us know if you need anything else from our side for the audit.',
    notes: false,
  },
  { id: 'm05-minutes-word-in-text', body: 'Backup will be sent in 15 minutes', notes: false },
]

/** Team extraction cases for meeting notes (live model): documents expected, matched by keyword. */
export type NotesTeamCase = { id: string; body: string; documents: string[] }

export const NOTES_TEAM_CASES: NotesTeamCase[] = [
  { id: 'mt01-our-actions-no-request', body: NOTES_OUR_ACTIONS, documents: [] },
  { id: 'mt02-client-line-only', body: NOTES_WITH_CLIENT_ASK, documents: ['hdfc'] },
]

// ---------------------------------------------------------------- the decision, as the job runs it

export type CloseRun = {
  /** How the job routed the evidence (see ClosingCase.path). */
  path: ClosingCase['path']
  /** Items the confirmation rule closed without a model call. */
  ruleIds: string[]
  /** Model calls made: what was shown. */
  calls: { evidence: DeliveryEvidence; open: OpenItem[] }[]
  /** Every id that ends up closed. */
  closed: string[]
}

function scanMessage(c: ClosingCase, m: CaseMsg): ScanMessage {
  return {
    message_id: m.id,
    client_id: CLIENT,
    conversation_id: m.conv ?? null,
    body: m.body,
    direction: m.from === 'team' ? 'outgoing' : 'incoming',
    sender_name: m.from === 'team' ? 'Priya (team)' : 'Ravi (client)',
    message_timestamp: iso(m.at),
  }
}

/** The case's chat before the evidence, oldest first, as store.contextBefore returns it. */
export function closingContext(c: ClosingCase): ScanMessage[] {
  return c.context.map((m) => scanMessage(c, m))
}

function sourceMs(c: ClosingCase, it: CaseItem): number {
  const m = c.context.find((x) => x.id === it.source)
  return m ? Date.parse(m.at) : -Infinity
}

function entry(c: ClosingCase, it: CaseItem): CloseEntry {
  return { id: it.id, kind: it.kind, conversationId: it.conv ?? null, sourceMessageId: it.source, sourceMs: sourceMs(c, it) }
}

function openItem(c: ClosingCase, it: CaseItem): OpenItem {
  const m = c.context.find((x) => x.id === it.source)
  return { id: it.id, kind: it.kind, item: it.item, created_at: m ? iso(m.at) : iso(T(1, '09:00')), conversation_id: it.conv ?? null }
}

/**
 * Runs one case through the same steps as job.ts (scanMessage / scanUpload) with the given model. Pure apart from
 * the model calls. With a fake model that returns [] it shows the routing and the rule's closes only.
 */
export async function simulateClose(c: ClosingCase, ai: Pick<FollowUpAI, 'delivered'>): Promise<CloseRun> {
  const ev = c.evidence
  const at = iso(ev.at)
  const atMs = Date.parse(ev.at)
  const context = closingContext(c)
  const items = c.open.filter((it) => sourceMs(c, it) < atMs)
  const run: CloseRun = { path: 'plain', ruleIds: [], calls: [], closed: [] }
  const closed = new Set<string>()
  const ask = async (evidence: DeliveryEvidence, its: CaseItem[]) => {
    if (!its.length) return
    const open = its.map((it) => openItem(c, it))
    run.calls.push({ evidence, open })
    const out = await ai.delivered(evidence, open)
    const shown = new Set(open.map((o) => o.id))
    for (const id of out.delivered_ids) if (shown.has(id)) closed.add(id)
  }

  const afterPromise = (evidence: DeliveryEvidence): DeliveryEvidence => {
    const chat = promiseContext(context, items.filter((it) => it.kind === 'promise').map((it) => ({ ...entry(c, it), item: it.item })), evidence.text)
    return chat ? { ...evidence, from: 'team_sent', context: chat } : evidence
  }

  if (ev.kind === 'file') {
    const kind = ev.from === 'team' ? 'promise' : 'document'
    const targets = items.filter((it) => it.kind === kind)
    const evidence: DeliveryEvidence = { kind: 'file', text: ev.name, at }
    if (ev.from === 'client') {
      const requestId = fileReplyRequest(context, targets.map((it) => entry(c, it)))
      if (requestId) evidence.context = confirmationContext(context, requestId)
    }
    await ask(ev.from === 'team' ? afterPromise(evidence) : evidence, targets)
  } else if (ev.from === 'team') {
    const evidence: DeliveryEvidence = { kind: 'message', text: ev.body, at }
    await ask(afterPromise(evidence), items.filter((it) => it.kind === 'promise'))
    if (isReceiptAck(ev.body)) {
      await ask({ ...evidence, from: 'team' }, items.filter((it) => it.kind === 'document' && mentionsItem(ev.body, it.item)))
    }
  } else {
    const body = ev.body.trim()
    const confirms = isClientConfirmation(body)
    if (!confirms && isAckOnly(body)) {
      run.path = 'none'
    } else {
      const checked = new Set<string>()
      if (confirms) {
        const plan = planConfirmation({ body, conversationId: ev.conv ?? null, atMs, entries: items.map((it) => entry(c, it)), context })
        run.path = plan.path
        if (plan.path === 'rule') {
          run.ruleIds = plan.ids
          for (const id of plan.ids) closed.add(id)
        } else if (plan.path === 'ai') {
          const evidence: DeliveryEvidence = { kind: 'message', text: body, at, from: 'client', context: confirmationContext(context, plan.requestId) }
          await ask(evidence, items.filter((it) => plan.ids.includes(it.id)))
        }
        if (plan.path !== 'none') for (const id of plan.ids) checked.add(id)
      }
      if (!isAckOnly(body) && !isBareConfirmation(body)) {
        if (!confirms) run.path = 'plain'
        await ask({ kind: 'message', text: body, at }, items.filter((it) => it.kind === 'document' && !checked.has(it.id)))
      }
    }
  }
  run.closed = [...closed].sort()
  return run
}

/** Documents a team extraction found, matched loosely against expected keywords (lowercase). */
export function notesDocsMatch(out: TeamExtraction, expected: string[]): { ok: boolean; got: string[] } {
  const got = out.document_requests.map((d) => d.item)
  if (!expected.length) return { ok: got.length === 0, got }
  const ok = got.length === expected.length && expected.every((k) => got.some((g) => g.toLowerCase().includes(k)))
  return { ok, got }
}
