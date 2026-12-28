/**
 * Exhaustive inventory of non-GET API entry points.
 *
 * A POST is not automatically a workspace mutation: Auth.js callbacks,
 * provider webhooks, anonymous buyer flows, telemetry, operator controls and
 * user-owned privacy/billing controls have deliberately different authority.
 * Keeping those exceptions here (with a reason) makes adding a route an
 * explicit authorization decision instead of an accidental omission.
 */
export type MutationRoutePolicy =
  | { viewer: 'deny'; authority: 'workspace_mutation' }
  | {
      viewer: 'allow';
      authority:
        | 'operator'
        | 'public'
        | 'auth_protocol'
        | 'provider_webhook'
        | 'account_control'
        | 'personal_ui'
        | 'workspace_navigation'
        | 'invitation_protocol'
        | 'team_exit';
      reason: string;
    };

export interface MutationRouteManifestEntry {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: `/api/${string}`;
  source: `src/app/api/${string}/route.ts`;
  policy: MutationRoutePolicy;
}

export interface ServerActionManifestEntry {
  name: string;
  source: `src/${string}.ts`;
  policy: MutationRoutePolicy;
}

export interface InlineServerActionManifestEntry {
  ordinal: number;
  source: `src/${string}.ts` | `src/${string}.tsx`;
  policy: MutationRoutePolicy;
}

const deny = { viewer: 'deny', authority: 'workspace_mutation' } as const;
const allow = (
  authority: Exclude<MutationRoutePolicy, { viewer: 'deny' }>['authority'],
  reason: string,
) => ({ viewer: 'allow' as const, authority, reason });

export const MUTATION_ROUTE_MANIFEST = [
  { method: 'POST', path: '/api/admin/integrations/[group]/test', source: 'src/app/api/admin/integrations/[group]/test/route.ts', policy: allow('operator', 'operator-only live integration connection probe') },
  { method: 'POST', path: '/api/admin/invites', source: 'src/app/api/admin/invites/route.ts', policy: allow('operator', 'operator-only registration invite creation') },
  { method: 'DELETE', path: '/api/admin/invites', source: 'src/app/api/admin/invites/route.ts', policy: allow('operator', 'operator-only registration invite revocation') },
  { method: 'POST', path: '/api/admin/manual-deliveries/[messageId]', source: 'src/app/api/admin/manual-deliveries/[messageId]/route.ts', policy: allow('operator', 'operator-only manual delivery reconciliation control plane') },
  { method: 'POST', path: '/api/admin/photo-classifications/[photoId]', source: 'src/app/api/admin/photo-classifications/[photoId]/route.ts', policy: allow('operator', 'operator-only photo classification reconciliation control plane') },
  { method: 'POST', path: '/api/admin/ops-requests/[requestId]', source: 'src/app/api/admin/ops-requests/[requestId]/route.ts', policy: allow('operator', 'operator-only assistant request reconciliation control plane') },
  { method: 'PATCH', path: '/api/admin/settings', source: 'src/app/api/admin/settings/route.ts', policy: allow('operator', 'operator-only encrypted instance settings management') },
  { method: 'POST', path: '/api/admin/viewing-deliveries/[outboxId]', source: 'src/app/api/admin/viewing-deliveries/[outboxId]/route.ts', policy: allow('operator', 'operator-only viewing delivery reconciliation control plane') },
  { method: 'POST', path: '/api/admin/workspace-mutations/[userId]', source: 'src/app/api/admin/workspace-mutations/[userId]/route.ts', policy: allow('operator', 'operator-only provider reconciliation control plane') },
  { method: 'POST', path: '/api/admin/users/[id]/resend', source: 'src/app/api/admin/users/[id]/resend/route.ts', policy: allow('operator', 'operator-only control plane') },
  { method: 'DELETE', path: '/api/admin/users/[id]', source: 'src/app/api/admin/users/[id]/route.ts', policy: allow('operator', 'operator-only control plane') },
  { method: 'POST', path: '/api/admin/videos/[id]/retry', source: 'src/app/api/admin/videos/[id]/retry/route.ts', policy: allow('operator', 'operator-only control plane') },
  { method: 'POST', path: '/api/auth/[...nextauth]', source: 'src/app/api/auth/[...nextauth]/route.ts', policy: allow('auth_protocol', 'Auth.js protocol endpoint') },
  { method: 'GET', path: '/api/auth/[...nextauth]', source: 'src/app/api/auth/[...nextauth]/route.ts', policy: allow('auth_protocol', 'Auth.js protocol callback and session endpoint') },
  { method: 'POST', path: '/api/auth/forgot-password', source: 'src/app/api/auth/forgot-password/route.ts', policy: allow('auth_protocol', 'self-service password reset request via Redis token') },
  { method: 'POST', path: '/api/auth/register', source: 'src/app/api/auth/register/route.ts', policy: allow('auth_protocol', 'self-hosted user registration honoring REGISTRATION_MODE') },
  { method: 'POST', path: '/api/auth/reset-password', source: 'src/app/api/auth/reset-password/route.ts', policy: allow('auth_protocol', 'self-service password reset token consumption') },
  { method: 'POST', path: '/api/email/unsubscribe', source: 'src/app/api/email/unsubscribe/route.ts', policy: allow('public', 'signed public unsubscribe') },
  { method: 'POST', path: '/api/geo/geocode', source: 'src/app/api/geo/geocode/route.ts', policy: deny },
  { method: 'POST', path: '/api/listing-chat/contact', source: 'src/app/api/listing-chat/contact/route.ts', policy: allow('public', 'anonymous buyer conversation') },
  { method: 'POST', path: '/api/listing-chat', source: 'src/app/api/listing-chat/route.ts', policy: allow('public', 'anonymous buyer conversation') },
  { method: 'POST', path: '/api/listings/[id]/first-touch', source: 'src/app/api/listings/[id]/first-touch/route.ts', policy: deny },
  { method: 'POST', path: '/api/listings/[id]/flyer', source: 'src/app/api/listings/[id]/flyer/route.ts', policy: deny },
  { method: 'PATCH', path: '/api/listings/[id]/photos/[photoId]', source: 'src/app/api/listings/[id]/photos/[photoId]/route.ts', policy: deny },
  { method: 'DELETE', path: '/api/listings/[id]/photos/[photoId]', source: 'src/app/api/listings/[id]/photos/[photoId]/route.ts', policy: deny },
  { method: 'POST', path: '/api/listings/[id]/photos/[photoId]/touchup', source: 'src/app/api/listings/[id]/photos/[photoId]/touchup/route.ts', policy: deny },
  { method: 'POST', path: '/api/listings/[id]/photos/attach-import', source: 'src/app/api/listings/[id]/photos/attach-import/route.ts', policy: deny },
  { method: 'POST', path: '/api/listings/[id]/photos/classify', source: 'src/app/api/listings/[id]/photos/classify/route.ts', policy: deny },
  { method: 'PATCH', path: '/api/listings/[id]/photos/reorder', source: 'src/app/api/listings/[id]/photos/reorder/route.ts', policy: deny },
  { method: 'POST', path: '/api/listings/[id]/photos', source: 'src/app/api/listings/[id]/photos/route.ts', policy: deny },
  { method: 'POST', path: '/api/listings/[id]/track', source: 'src/app/api/listings/[id]/track/route.ts', policy: allow('public', 'anonymous public-listing telemetry') },
  { method: 'POST', path: '/api/listings/[id]/video/preview', source: 'src/app/api/listings/[id]/video/preview/route.ts', policy: deny },
  { method: 'POST', path: '/api/listings/[id]/video', source: 'src/app/api/listings/[id]/video/route.ts', policy: deny },
  { method: 'POST', path: '/api/listings/[id]/viewing-request', source: 'src/app/api/listings/[id]/viewing-request/route.ts', policy: allow('public', 'anonymous buyer viewing time request fallback') },
  { method: 'POST', path: '/api/listings/[id]/viewings', source: 'src/app/api/listings/[id]/viewings/route.ts', policy: allow('public', 'anonymous buyer booking') },
  { method: 'POST', path: '/api/listings/import-from-url', source: 'src/app/api/listings/import-from-url/route.ts', policy: deny },
  { method: 'POST', path: '/api/listings/import-from-profile', source: 'src/app/api/listings/import-from-profile/route.ts', policy: deny },
  { method: 'POST', path: '/api/listings/import-from-image', source: 'src/app/api/listings/import-from-image/route.ts', policy: deny },
  { method: 'POST', path: '/api/listings/import-text', source: 'src/app/api/listings/import-text/route.ts', policy: deny },
  { method: 'POST', path: '/api/mcp', source: 'src/app/api/mcp/route.ts', policy: allow('public', 'public read-only Model Context Protocol catalog endpoint') },
  { method: 'DELETE', path: '/api/me/delete', source: 'src/app/api/me/delete/route.ts', policy: allow('account_control', 'user-owned privacy and account control') },
  { method: 'PATCH', path: '/api/me', source: 'src/app/api/me/route.ts', policy: deny },
  { method: 'POST', path: '/api/ops-assistant/chat', source: 'src/app/api/ops-assistant/chat/route.ts', policy: deny },
  { method: 'POST', path: '/api/ops-assistant/feedback', source: 'src/app/api/ops-assistant/feedback/route.ts', policy: allow('personal_ui', 'user-authored product feedback') },
  { method: 'POST', path: '/api/public/videos/[slug]/events', source: 'src/app/api/public/videos/[slug]/events/route.ts', policy: allow('public', 'anonymous public-video telemetry') },
  { method: 'POST', path: '/api/setup', source: 'src/app/api/setup/route.ts', policy: allow('auth_protocol', 'one-time first-admin bootstrap active only while users table is empty') },
  { method: 'POST', path: '/api/upload-url', source: 'src/app/api/upload-url/route.ts', policy: deny },
  { method: 'PUT', path: '/api/uploads/[token]', source: 'src/app/api/uploads/[token]/route.ts', policy: allow('public', 'HMAC + upload-intent authenticated proxy PUT') },
  { method: 'POST', path: '/api/videos', source: 'src/app/api/videos/route.ts', policy: deny },
  { method: 'POST', path: '/api/viewings/[id]', source: 'src/app/api/viewings/[id]/route.ts', policy: deny },
  { method: 'POST', path: '/api/viewings/[id]/outcome', source: 'src/app/api/viewings/[id]/outcome/route.ts', policy: deny },
  { method: 'POST', path: '/api/public/viewings/[token]', source: 'src/app/api/public/viewings/[token]/route.ts', policy: allow('public', 'buyer manage-viewing token') },
  { method: 'GET', path: '/api/calendar/google/callback', source: 'src/app/api/calendar/google/callback/route.ts', policy: deny },
  { method: 'PATCH', path: '/api/calendar/google', source: 'src/app/api/calendar/google/route.ts', policy: deny },
  { method: 'POST', path: '/api/voice-sample/process', source: 'src/app/api/voice-sample/process/route.ts', policy: deny },
  { method: 'POST', path: '/api/voice-sample/upload-url', source: 'src/app/api/voice-sample/upload-url/route.ts', policy: deny },
  { method: 'POST', path: '/api/inbox/reply', source: 'src/app/api/inbox/reply/route.ts', policy: deny },
  { method: 'POST', path: '/api/telegram/webhook', source: 'src/app/api/telegram/webhook/route.ts', policy: allow('provider_webhook', 'Telegram Bot API webhook authenticated via secret token') },
  { method: 'POST', path: '/api/whatsapp/connect', source: 'src/app/api/whatsapp/connect/route.ts', policy: deny },
  { method: 'POST', path: '/api/whatsapp/disconnect', source: 'src/app/api/whatsapp/disconnect/route.ts', policy: deny },
  { method: 'POST', path: '/api/whatsapp/evolution/webhook', source: 'src/app/api/whatsapp/evolution/webhook/route.ts', policy: allow('provider_webhook', 'Evolution API webhook authenticated via apikey header') },
  { method: 'POST', path: '/api/whatsapp/send', source: 'src/app/api/whatsapp/send/route.ts', policy: deny },
  { method: 'POST', path: '/api/whatsapp/webhook', source: 'src/app/api/whatsapp/webhook/route.ts', policy: allow('provider_webhook', 'Meta WhatsApp Cloud API HMAC-SHA256 webhook') },
] as const satisfies readonly MutationRouteManifestEntry[];

/** Exhaustive inventory of exported async functions in `use server` modules. */
export const SERVER_ACTION_MANIFEST = [
  { name: 'markNotificationsReadAction', source: 'src/app/[locale]/app/_components/notifications-bell.actions.ts', policy: allow('personal_ui', 'user-owned notification acknowledgement') },
  { name: 'adoptBrowserTimezoneAction', source: 'src/app/[locale]/app/availability/_actions.ts', policy: allow('personal_ui', 'fills only the caller\'s own empty timezone') },
  { name: 'saveTimezoneAction', source: 'src/app/[locale]/app/availability/_actions.ts', policy: deny },
  { name: 'saveAvailabilityAction', source: 'src/app/[locale]/app/availability/_actions.ts', policy: deny },
  { name: 'generateCalendarFeedTokenAction', source: 'src/app/[locale]/app/availability/_actions.ts', policy: deny },
  { name: 'saveOverridesAction', source: 'src/app/[locale]/app/availability/_actions.ts', policy: deny },
  { name: 'setModeAction', source: 'src/app/[locale]/app/inbox/_actions.ts', policy: deny },
  { name: 'pauseAllAction', source: 'src/app/[locale]/app/inbox/_actions.ts', policy: deny },
  { name: 'resumeAllAction', source: 'src/app/[locale]/app/inbox/_actions.ts', policy: deny },
  { name: 'clearDemoThreadAction', source: 'src/app/[locale]/app/inbox/_actions.ts', policy: deny },
  { name: 'updateLeadAgentNotesAction', source: 'src/app/[locale]/app/leads/_actions.ts', policy: deny },
  { name: 'updateLeadStateAction', source: 'src/app/[locale]/app/leads/_actions.ts', policy: deny },
  { name: 'updateLeadStageStageAction', source: 'src/app/[locale]/app/leads/_actions.ts', policy: deny },
  { name: 'updateLeadPreferencesAction', source: 'src/app/[locale]/app/leads/_actions.ts', policy: deny },
  { name: 'deleteLeadAction', source: 'src/app/[locale]/app/leads/_actions.ts', policy: deny },
  { name: 'addLeadNoteAction', source: 'src/app/[locale]/app/leads/_actions.ts', policy: deny },
  { name: 'assignLeadAction', source: 'src/app/[locale]/app/leads/_actions.ts', policy: deny },
  { name: 'claimLeadAction', source: 'src/app/[locale]/app/leads/_actions.ts', policy: deny },
  { name: 'mergeLeadAction', source: 'src/app/[locale]/app/leads/_actions.ts', policy: deny },
  { name: 'importLeadsAction', source: 'src/app/[locale]/app/leads/import/_actions.ts', policy: deny },
  { name: 'firstTouchAction', source: 'src/app/[locale]/app/listings/[id]/_actions.ts', policy: deny },
  { name: 'revalidateAfterFirstTouch', source: 'src/app/[locale]/app/listings/[id]/_actions.ts', policy: deny },
  { name: 'togglePublishAction', source: 'src/app/[locale]/app/listings/[id]/_actions.ts', policy: deny },
  { name: 'renewPublicLinkAction', source: 'src/app/[locale]/app/listings/[id]/_actions.ts', policy: deny },
  { name: 'setAcceptsViewingsAction', source: 'src/app/[locale]/app/listings/[id]/_actions.ts', policy: deny },
  { name: 'setRentalRequirementsAction', source: 'src/app/[locale]/app/listings/[id]/_actions.ts', policy: deny },
  { name: 'deleteListingAction', source: 'src/app/[locale]/app/listings/[id]/_actions.ts', policy: deny },
  { name: 'createListingAction', source: 'src/app/[locale]/app/listings/_actions.ts', policy: deny },
  { name: 'updateListingAction', source: 'src/app/[locale]/app/listings/_actions.ts', policy: deny },
  { name: 'setFieldVisibilityAction', source: 'src/app/[locale]/app/listings/_actions.ts', policy: deny },
  { name: 'refreshMatchScoresAction', source: 'src/app/[locale]/app/listings/_actions.ts', policy: deny },
  { name: 'generateMarketingPostAction', source: 'src/app/[locale]/app/marketing/_actions.ts', policy: deny },
  { name: 'updateMarketingPostCaptionAction', source: 'src/app/[locale]/app/marketing/_actions.ts', policy: deny },
  { name: 'scheduleMarketingPostAction', source: 'src/app/[locale]/app/marketing/_actions.ts', policy: deny },
  { name: 'unscheduleMarketingPostAction', source: 'src/app/[locale]/app/marketing/_actions.ts', policy: deny },
  { name: 'markMarketingPostPublishedAction', source: 'src/app/[locale]/app/marketing/_actions.ts', policy: deny },
  { name: 'archiveMarketingPostAction', source: 'src/app/[locale]/app/marketing/_actions.ts', policy: deny },
  { name: 'regenerateMarketingCaptionAction', source: 'src/app/[locale]/app/marketing/_actions.ts', policy: deny },
  { name: 'recordMarketingPostEventAction', source: 'src/app/[locale]/app/marketing/_actions.ts', policy: deny },
  { name: 'dismissMarketingOpportunityAction', source: 'src/app/[locale]/app/marketing/_actions.ts', policy: deny },
  { name: 'duplicateMarketingPostAction', source: 'src/app/[locale]/app/marketing/_actions.ts', policy: deny },
  { name: 'quickPostAction', source: 'src/app/[locale]/app/marketing/_actions.ts', policy: deny },
  { name: 'runInterview', source: 'src/app/[locale]/app/onboarding/interview/_actions.ts', policy: allow('personal_ui', 'actor-owned agent profile intake; the org-scoped sample seed stays viewer-denied inside the action') },
  { name: 'completeInterview', source: 'src/app/[locale]/app/onboarding/interview/_actions.ts', policy: allow('personal_ui', 'actor-owned agent profile intake; the org-scoped sample seed stays viewer-denied inside the action') },
  { name: 'saveAgentProfileAction', source: 'src/app/[locale]/app/settings/_actions.ts', policy: deny },
  { name: 'toggleOwnerReportAction', source: 'src/app/[locale]/app/reports/_actions.ts', policy: deny },
  { name: 'createTeamAction', source: 'src/app/[locale]/app/team/_actions.ts', policy: deny },
  { name: 'updateOrgProfileAction', source: 'src/app/[locale]/app/team/_actions.ts', policy: deny },
  { name: 'inviteMemberAction', source: 'src/app/[locale]/app/team/_actions.ts', policy: deny },
  { name: 'changeRoleAction', source: 'src/app/[locale]/app/team/_actions.ts', policy: deny },
  { name: 'setCapsAction', source: 'src/app/[locale]/app/team/_actions.ts', policy: deny },
  { name: 'setAvailabilityAction', source: 'src/app/[locale]/app/team/_actions.ts', policy: deny },
  { name: 'setVisibilityAction', source: 'src/app/[locale]/app/team/_actions.ts', policy: deny },
  { name: 'removeMemberAction', source: 'src/app/[locale]/app/team/_actions.ts', policy: deny },
  { name: 'revokeInviteAction', source: 'src/app/[locale]/app/team/_actions.ts', policy: deny },
  { name: 'switchActiveOrgAction', source: 'src/app/[locale]/app/team/_actions.ts', policy: allow('workspace_navigation', 'workspace navigation must let a Viewer switch to Personal') },
  { name: 'acceptInviteAction', source: 'src/app/[locale]/app/team/_actions.ts', policy: allow('invitation_protocol', 'invitation protocol establishes workspace authority') },
  { name: 'leaveTeamAction', source: 'src/app/[locale]/app/team/_actions.ts', policy: allow('team_exit', 'every non-owner role may exit a Team') },
  { name: 'savePersonalWhatsappNumberAction', source: 'src/app/[locale]/app/whatsapp/_actions.ts', policy: deny },
] as const satisfies readonly ServerActionManifestEntry[];

/** Inline server actions are discovered by their source-order ordinal. */
export const INLINE_SERVER_ACTION_MANIFEST = [
  { ordinal: 1, source: 'src/app/[locale]/(auth)/_components/auth-form.tsx', policy: allow('auth_protocol', 'Google sign-in protocol action') },
  { ordinal: 2, source: 'src/app/[locale]/(auth)/_components/auth-form.tsx', policy: allow('auth_protocol', 'email sign-in protocol action') },
  { ordinal: 1, source: 'src/app/[locale]/app/_components/first-lead-toast.tsx', policy: allow('personal_ui', 'user-owned dismissal cookie') },
  { ordinal: 1, source: 'src/app/[locale]/app/leads/import/page.tsx', policy: deny },
  { ordinal: 1, source: 'src/app/[locale]/app/reports/page.tsx', policy: deny },
  { ordinal: 1, source: 'src/app/[locale]/app/team/page.tsx', policy: deny },
  { ordinal: 1, source: 'src/components/sign-out-button.tsx', policy: allow('auth_protocol', 'authenticated session termination') },
] as const satisfies readonly InlineServerActionManifestEntry[];
