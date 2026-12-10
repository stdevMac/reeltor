// Shared Open Graph image for the marketing subpages (pricing / compare /
// about / terms / privacy). These pages override title/description/canonical in
// their own generateMetadata, which means they would otherwise inherit the
// root layout's homepage openGraph wholesale (og:url=homepage, generic card).
// Each page now declares its own openGraph using THIS image — the same 1200×630
// social card the homepage layout uses — so the only thing that varies per page
// is the title/description/url.
export const MARKETING_OG_IMAGE = {
  url: '/images/seo/reeltor-og.png',
  width: 1200,
  height: 630,
  alt: 'Realtor AI WhatsApp assistant for real estate agents',
} as const;
