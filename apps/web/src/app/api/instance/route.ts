import { NextResponse } from 'next/server';
import { getInstanceConfig } from '@/lib/instance-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Public runtime instance configuration: branding, registration mode,
 * setup status, enabled auth providers, captcha, and feature capabilities.
 * Never exposes secret values.
 */
export async function GET() {
  const config = await getInstanceConfig();
  return NextResponse.json(config, {
    headers: {
      'Cache-Control': 'no-store',
    },
  });
}
