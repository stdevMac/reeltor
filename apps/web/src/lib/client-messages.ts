/**
 * Route-scoped client message catalogues.
 *
 * The root [locale] layout ships only GLOBAL_CLIENT_NAMESPACES into every page
 * via NextIntlClientProvider. Nested route layouts merge only the minimal
 * namespaces needed by client components on that route.
 */
import type { Messages } from '@reeltor/i18n';

export type MessageNamespace = keyof Messages;

/** Namespaces needed by chrome that mounts on every page. */
export const GLOBAL_CLIENT_NAMESPACES = [
  'common',
] as const satisfies readonly MessageNamespace[];

/**
 * Route bundles — nested layouts merge these with GLOBAL_CLIENT_NAMESPACES.
 * Keep setup/auth/demo/public tight; app carries the authenticated workspace set.
 */
export const ROUTE_CLIENT_NAMESPACES = {
  setup: ['setup', 'localeSwitcher'] as const,
  auth: ['auth', 'localeSwitcher'] as const,
  demo: ['demo', 'publicSite', 'publicListing', 'try', 'localeSwitcher'] as const,
  public: ['publicSite', 'publicListing', 'booking', 'messaging', 'localeSwitcher'] as const,
  app: [
    'nav',
    'localeSwitcher',
    'dashboard',
    'listings',
    'listingsNew',
    'imports',
    'inbox',
    'leads',
    'viewing',
    'video',
    'videoResult',
    'videoProgress',
    'videoGallery',
    'photos',
    'whatsapp',
    'messaging',
    'availability',
    'agenda',
    'settings',
    'setup',
    'marketingTab',
    'palette',
    'mobileNav',
    'celebrations',
    'matching',
    'listingEditor',
    'listingTabs',
    'resumen',
    'share',
    'admin',
    'opsAssistant',
    'ai',
    // Team workspace client components (MemberRow, InviteForm, JoinButton,
    // CreateTeamForm, ...) call useTranslations('team'). Guarded by the
    // regression sweep test in client-messages.test.ts.
    'team',
    'appError',
  ] as const,
} as const satisfies Record<string, readonly MessageNamespace[]>;

export type ClientRoute = keyof typeof ROUTE_CLIENT_NAMESPACES;

export function pickClientMessages(
  messages: Messages,
  namespaces: readonly MessageNamespace[],
): Partial<Messages> {
  const out: Partial<Messages> = {};
  for (const key of namespaces) {
    if (!(key in messages)) continue;
    Object.assign(out, { [key]: messages[key] });
  }
  return out;
}

export function clientNamespacesForRoute(route: ClientRoute): MessageNamespace[] {
  const routeNs = ROUTE_CLIENT_NAMESPACES[route] as readonly MessageNamespace[];
  // Dedupe while preserving order (global first).
  const seen = new Set<MessageNamespace>();
  const result: MessageNamespace[] = [];
  for (const ns of [...GLOBAL_CLIENT_NAMESPACES, ...routeNs]) {
    if (!seen.has(ns)) {
      seen.add(ns);
      result.push(ns);
    }
  }
  return result;
}

/** Serialized UTF-8 byte length of a message bag (for budget tests). */
export function messagesByteSize(messages: Partial<Messages>): number {
  return Buffer.byteLength(JSON.stringify(messages), 'utf8');
}

/** Hard budget for the root client provider payload. */
export const ROOT_CLIENT_MESSAGES_BUDGET_BYTES = 20 * 1024;

/** Hard budget for the setup-route client provider payload. */
export const SETUP_CLIENT_MESSAGES_BUDGET_BYTES = 24 * 1024;
