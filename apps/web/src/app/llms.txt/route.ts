// apps/web/src/app/llms.txt/route.ts
import type { NextRequest } from 'next/server';
import { buildLlmsTxt } from '@/lib/llms-txt';
import { env } from '@/env';

export const dynamic = 'force-dynamic';

export function GET(_req: NextRequest) {
  return new Response(buildLlmsTxt({ baseUrl: env.APP_URL }), {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}
