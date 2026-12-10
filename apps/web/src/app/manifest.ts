import type { MetadataRoute } from 'next';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';

export const dynamic = 'force-dynamic';

// Installed-app entry point. `/app` is locale-less on purpose: the middleware
// adds the agent's NEXT_LOCALE (or bounces to sign-in), so the home-screen icon
// opens the dashboard in whatever language they last used instead of a fixed
// marketing locale.
export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const instance = await getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG);
  const name = instance.companyName || instance.productName || 'Realtor';
  const shortName = instance.productName || name;

  return {
    id: '/app',
    name,
    short_name: shortName,
    description: `${name} — real estate listings, buyer chat, viewing calendar, video studio, and public storefront.`,
    start_url: '/app',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#0C0B0A',
    theme_color: '#0C0B0A',
    categories: ['business', 'productivity'],
    icons: [
      {
        src: '/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
      },
      {
        src: '/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
      },
      {
        src: '/maskable-icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
    shortcuts: [
      { name: 'Inbox', url: '/app/inbox', icons: [{ src: '/icon-192.png', sizes: '192x192' }] },
      { name: 'Leads', url: '/app/leads', icons: [{ src: '/icon-192.png', sizes: '192x192' }] },
      {
        name: 'New listing',
        url: '/app/listings/new',
        icons: [{ src: '/icon-192.png', sizes: '192x192' }],
      },
    ],
  };
}
