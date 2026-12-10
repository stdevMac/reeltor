import { NextResponse } from 'next/server';
import { env } from '@/env';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import {
  loadPublicListingBySlug,
  renderListingMarkdown,
} from '@/lib/public-catalog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const { id } = await ctx.params;
  const instance = await getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG);
  const baseUrl = instance.appUrl || env.APP_URL;
  const brand = instance.companyName || instance.productName || 'Realtor';

  const listing = await loadPublicListingBySlug({ slug: id, baseUrl }).catch(() => null);
  if (!listing) {
    return new NextResponse('Not found', { status: 404 });
  }

  const markdown = renderListingMarkdown(listing, brand);
  return new NextResponse(markdown, {
    status: 200,
    headers: {
      'content-type': 'text/markdown; charset=utf-8',
      'cache-control': 'public, max-age=300, s-maxage=300',
      'x-robots-tag': 'noindex, follow',
    },
  });
}
