export function getSetupStory(locale: string) {
  return {
    locale,
    steps: [
      {
        title: 'Create your profile',
        summary: 'Add your name, market, and public slug during onboarding interview.',
        href: '/app/onboarding/interview',
      },
      {
        title: 'Choose a plan',
        summary: 'Subscribe to Solo or Pro to unlock AI replies, videos, and the dashboard.',
        href: '/app/billing',
      },
      {
        title: 'Connect WhatsApp',
        summary: 'Pair your work number via Kapso so buyers reach your AI assistant.',
        href: '/app/whatsapp',
      },
      {
        title: 'Add your first listing',
        summary: 'Import from a portal URL or create manually, then publish.',
        href: '/app/listings/new',
      },
      {
        title: 'Share your public site',
        summary: 'Send buyers to your /u/[slug] page with on-listing chat and booking.',
        href: '/app/listings',
      },
    ],
    typicalTime: 'Most agents finish core setup in under 30 minutes.',
  };
}

export function getDemoLink(locale: string) {
  return {
    label: 'Book a live demo',
    href: `/${locale}#demo`,
    description: 'See WhatsApp AI, listing videos, and the inbox on a guided walkthrough.',
  };
}

export function getTrialLink(locale: string) {
  return {
    label: 'Start free onboarding',
    href: `/${locale}/sign-up`,
    description: 'Sign up, explore the public demo, and subscribe when ready.',
  };
}

export function getFreeToolLink(locale: string) {
  // SALES-01: /demo was removed; point prospects at /demo.
  return {
    label: 'Try the public demo',
    href: `/${locale}/demo`,
    description: 'Preview AI chat on a sample listing without spending credits.',
    requiresAuth: false,
  };
}
