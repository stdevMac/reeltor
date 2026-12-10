/**
 * Help centre content-as-data. No CMS: articles are typed objects compiled with
 * the app, so a missing translation is a red test rather than a blank page in
 * production.
 *
 * `surface` names the IN-APP place that provokes the question. It is not
 * decoration: reachability.test.ts fails the build if an article has no inbound
 * link from that surface. A help centre nobody can reach from the point of
 * confusion is a help centre nobody reads.
 */
export const HELP_SLUGS = [
  'connect-whatsapp',
  'import-a-listing',
  'how-the-ai-escalates',
  'pause-ai-in-one-conversation',
] as const;
export type HelpSlug = (typeof HELP_SLUGS)[number];

export const HELP_SURFACES = [
  'app.whatsapp',
  'app.listings.import',
  'app.settings.escalation',
  'app.inbox.conversation',
] as const;
export type HelpSurface = (typeof HELP_SURFACES)[number];

export interface HelpSection {
  heading: string;
  body: string;
}

export interface HelpArticle {
  slug: HelpSlug;
  surface: HelpSurface;
  title: string;
  summary: string;
  sections: HelpSection[];
  related: HelpSlug[];
}

export type HelpCatalog = Record<HelpSlug, HelpArticle>;

export function isHelpSlug(value: string): value is HelpSlug {
  return (HELP_SLUGS as readonly string[]).includes(value);
}
