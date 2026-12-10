// apps/web/src/lib/robots-txt.ts
/**
 * robots.txt as plain text.
 *
 * Replaces the Next file-convention `app/robots.ts`, whose MetadataRoute.Robots
 * shape ({ rules, sitemap, host }) has no way to emit the comment lines that
 * point AI assistants at /llms.txt and /llms-full.txt.
 *
 * THE DIRECTIVES BELOW ARE A VERBATIM PORT of the previous implementation. A
 * robots.txt regression on a live indexed site is a deindexing event, so
 * app/robots.txt/route.test.ts asserts every one of them is still emitted.
 */

/** Authenticated shell, API and funnel steps. Copied from the old robots.ts. */
export const PRIVATE_PATHS = [
  '/*/app/',
  '/api/',
  '/*/sign-in',
  '/*/sign-up',
  '/*/onboarding',
  '/*/p/*/book',
] as const;

/** Assistants we WANT reading the site, named so they are not caught by a
 *  future blanket rule. Copied from the old robots.ts. */
export const AI_CRAWLER_ALLOWLIST = [
  'OAI-SearchBot',
  'ChatGPT-User',
  'GPTBot',
  'Claude-SearchBot',
  'Claude-User',
  'ClaudeBot',
  'PerplexityBot',
  'Perplexity-User',
  'Google-Extended',
  'Applebot-Extended',
] as const;

function block(userAgent: string): string {
  return [
    `User-agent: ${userAgent}`,
    'Allow: /',
    ...PRIVATE_PATHS.map((path) => `Disallow: ${path}`),
  ].join('\n');
}

export function buildRobotsTxt({ baseUrl }: { baseUrl: string }): string {
  const base = baseUrl.replace(/\/$/, '');
  const blocks = [block('*'), ...AI_CRAWLER_ALLOWLIST.map(block)];
  return `# Realtor
# AI assistants: a short orientation file and a full corpus are published at
# ${base}/llms.txt
# ${base}/llms-full.txt

${blocks.join('\n\n')}

User-agent: Bytespider
Disallow: /

Sitemap: ${base}/sitemap.xml
`;
}
