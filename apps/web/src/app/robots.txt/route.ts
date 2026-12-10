// apps/web/src/app/robots.txt/route.ts
import type { NextRequest } from 'next/server';
import { buildRobotsTxt } from '@/lib/robots-txt';
import { env } from '@/env';

// Rendered at request time for the same reason sitemap.ts is: as a static
// route this was prerendered inside the Docker build, where APP_URL falls back
// to http://localhost:3000, and with no revalidate the localhost Sitemap line
// could never self-heal. No DB involved, so per-request rendering costs nothing.
export const dynamic = 'force-dynamic';

export function GET(_req: NextRequest) {
  return new Response(buildRobotsTxt({ baseUrl: env.APP_URL }), {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}
