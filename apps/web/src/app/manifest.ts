import type { MetadataRoute } from 'next';

// Installed-app entry point. `/app` is locale-less on purpose: the middleware
// adds the agent's NEXT_LOCALE (or bounces to sign-in), so the home-screen icon
// opens the dashboard in whatever language they last used instead of a fixed
// marketing locale.
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/app',
    name: 'Realtor',
    short_name: 'Realtor',
    description:
      'AI WhatsApp assistant, lead bank, listings admin, and public agent site for real estate agents.',
    start_url: '/app',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#0a0a0a',
    theme_color: '#0a0a0a',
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
