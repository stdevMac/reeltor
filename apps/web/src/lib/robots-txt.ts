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

/** Authenticated shell, API and funnel steps. */
export const PRIVATE_PATHS = [
  '/*/app/',
  '/api/',
  '/*/sign-in',
  '/*/sign-up',
  '/*/register',
  '/*/setup',
  '/*/onboarding',
  '/*/p/*/book',
  '/*/vi/',
] as const;

/**
 * Public read-only endpoints under `/api/` that crawlers and AI assistants
 * SHOULD fetch: resized listing photos, local-storage public media, public
 * catalog JSON/OpenAPI, and the public read-only MCP endpoint.
 */
export const PUBLIC_API_ALLOWLIST = [
  '/api/public/',
  '/api/media/',
  '/api/mcp',
] as const;

/** AI search & assistant crawlers explicitly allowed to index public storefronts. */
export const AI_SEARCH_CRAWLERS = [
  'OAI-SearchBot',
  'ChatGPT-User',
  'Claude-SearchBot',
  'Claude-User',
  'PerplexityBot',
  'Perplexity-User',
  'DuckAssistBot',
  'MistralAI-User',
  'YouBot',
] as const;

/** AI training / broader foundation crawlers. */
export const AI_TRAINING_CRAWLERS = [
  'GPTBot',
  'ClaudeBot',
  'Google-Extended',
  'Applebot-Extended',
  'Amazonbot',
  'Meta-ExternalAgent',
  'GoogleOther',
] as const;

/** Assistants we WANT reading the site, named so they are not caught by a
 *  future blanket rule. */
export const AI_CRAWLER_ALLOWLIST = [
  ...AI_SEARCH_CRAWLERS,
  ...AI_TRAINING_CRAWLERS,
] as const;

export type AiCrawlerPolicy = 'allow' | 'search-only' | 'block';

function allowBlock(userAgent: string): string {
  return [
    `User-agent: ${userAgent}`,
    'Allow: /',
    ...PUBLIC_API_ALLOWLIST.map((path) => `Allow: ${path}`),
    ...PRIVATE_PATHS.map((path) => `Disallow: ${path}`),
  ].join('\n');
}

function disallowBlock(userAgent: string): string {
  return [`User-agent: ${userAgent}`, 'Disallow: /'].join('\n');
}

export function buildRobotsTxt({
  baseUrl,
  brand = 'Realtor',
  aiPolicy = 'allow',
  publicAiDiscovery = true,
}: {
  baseUrl: string;
  brand?: string;
  aiPolicy?: AiCrawlerPolicy;
  publicAiDiscovery?: boolean;
}): string {
  const base = baseUrl.replace(/\/$/, '');
  const safeBrand = brand.trim() || 'Realtor';

  const aiBlocks =
    aiPolicy === 'block'
      ? AI_CRAWLER_ALLOWLIST.map(disallowBlock)
      : aiPolicy === 'search-only'
        ? [
            ...AI_SEARCH_CRAWLERS.map(allowBlock),
            ...AI_TRAINING_CRAWLERS.map(disallowBlock),
          ]
        : AI_CRAWLER_ALLOWLIST.map(allowBlock);

  const blocks = [allowBlock('*'), ...aiBlocks];
  const discoveryLines = [
    `# ${safeBrand}`,
    '# AI assistants: a short orientation file and a full corpus are published at',
    `# ${base}/llms.txt`,
    `# ${base}/llms-full.txt`,
    `# RSS & JSON feeds: ${base}/feed.xml | ${base}/feed.json`,
    ...(publicAiDiscovery
      ? [
          `# Public MCP & OpenAPI: ${base}/.well-known/mcp.json | ${base}/api/public/openapi.json`,
        ]
      : []),
  ];

  return `${discoveryLines.join('\n')}

${blocks.join('\n\n')}

User-agent: Bytespider
Disallow: /

Sitemap: ${base}/sitemap.xml
`;
}
