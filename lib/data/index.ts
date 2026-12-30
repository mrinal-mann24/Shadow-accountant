// Server-only data access. Every function takes the AppUser and enforces scope with the service-role
// client (temporary rule until RLS policies are approved; see docs/agents/CONTRACTS.md).
import 'server-only'

export { listClients, getClient, listVas, assignClient, setCouncilEnabled, parentFolderName } from './clients'
export { listMessages } from './messages'
export { listConversations, updateConversation, ticketForUser, reassignTicket } from './conversations'
export { getClientScores, getScoreHistory } from './scores'
export { listDocuments, listMeetings } from './documents'
export { getTimeline, listRecentActivity } from './timeline'
export { getTeamOverview, getSystemHealth, getCouncilUsage, retryProcessing } from './admin'
export { listFollowUps, listDueFollowUps, followUpAction, followUpReminderInfo, setFollowUpReminder } from './followups'
export {
  approveReminder,
  markReminderReceived,
  openReminderApproval,
  APPROVAL_NOT_FOUND,
  APPROVAL_NOT_SAVED,
  followUpActionInReminder,
  moveReminderDate,
  type ApprovalAnswer,
  type OpenReminderApproval,
} from './reminder-approvals'
export {
  clientMessageTarget,
  draftClientMessage,
  attachClientMessageCard,
  approveClientMessage,
  cancelClientMessage,
  type ClientMessageInput,
} from './client-messages'
export { saveClientTranscript } from './transcripts'
export { getClientScope, changeClientScope, SCOPE_EDIT_ROLES } from './client-scope'
export { getPaymentDue } from './payment-due'
export { raiseInvoiceRequest, InvoiceRequestError, INVOICE_REQUEST_ROLES } from './invoice-requests'
export {
  getOpsLinkData,
  getOpsLinks,
  getOpsClientSummary,
  changeOpsLink,
  createOpsClient,
  setWhatsappGroup,
  GTM_OPS_ROLES,
} from './gtm-ops'
export {
  listIssues,
  getIssue,
  listIssueAssignees,
  issueEngineerNames,
  createIssue,
  updateIssue,
  commentOnIssue,
  IssueNotFoundError,
  IssueConflictError,
  ISSUE_NOT_FOUND,
  type IssueAssignee,
  type CreateIssueOptions,
} from './issues'
export { scopeOf, canAccessClient, scopedClientIds } from './scope'
export { ForbiddenError, ViewAsReadOnlyError } from '@/lib/auth/roles'
export type * from './types'
