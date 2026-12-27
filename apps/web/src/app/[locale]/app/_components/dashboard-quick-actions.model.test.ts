import { describe, it, expect } from 'vitest';
import { buildQuickActions, type BuildQuickActionsInput } from './dashboard-quick-actions.model';

const LABELS: BuildQuickActionsInput['labels'] = {
  video: { label: 'Generate a video', sublabel: 'Turn photos into a cinematic clip' },
  connectWhatsapp: { label: 'Connect WhatsApp', sublabel: 'Let the AI reply for you' },
  openInbox: { label: 'Open inbox', sublabel: 'See what buyers are asking' },
  share: { label: 'Share your page', sublabel: 'Send buyers your listings' },
  marketing: { label: 'Create social post', sublabel: 'Ready-to-share story and feed package' },
};

function base(overrides: Partial<BuildQuickActionsInput> = {}): BuildQuickActionsInput {
  return {
    locale: 'es-AR',
    whatsappPaired: false,
    recentListingId: 'listing-123',
    recentListingHasPhotos: true,
    publicProfileUrl: 'https://example.com/u/jane',
    labels: LABELS,
    ...overrides,
  };
}

describe('buildQuickActions', () => {
  it('points the video action at the most recent listing video tab', () => {
    const [video] = buildQuickActions(base());
    expect(video.kind).toBe('link');
    expect(video).toMatchObject({
      key: 'video',
      icon: 'video',
      href: '/es-AR/app/listings/listing-123?tab=video',
    });
  });

  it('falls back to the listings index when there is no recent listing', () => {
    const [video] = buildQuickActions(base({ recentListingId: null }));
    expect(video).toMatchObject({ href: '/es-AR/app/listings' });
  });

  it('points the video action at the photos tab when the listing has no photos', () => {
    const [video] = buildQuickActions(base({ recentListingHasPhotos: false }));
    expect(video).toMatchObject({
      href: '/es-AR/app/listings/listing-123?tab=photos',
    });
  });

  it('deep-links marketing with listing/template preselected', () => {
    const actions = buildQuickActions(base());
    const marketing = actions.find((a) => a.key === 'marketing');
    expect(marketing).toMatchObject({
      kind: 'link',
      icon: 'marketing',
      href: '/es-AR/app/marketing?listing=listing-123&template=just_listed',
    });
  });

  it('omits marketing when the recent listing has no photos', () => {
    const actions = buildQuickActions(base({ recentListingHasPhotos: false }));
    expect(actions.find((a) => a.key === 'marketing')).toBeUndefined();
  });

  it('shows a Connect WhatsApp action when not paired', () => {
    const actions = buildQuickActions(base({ whatsappPaired: false }));
    const wa = actions.find((a) => a.key === 'whatsapp');
    expect(wa).toMatchObject({
      kind: 'link',
      icon: 'whatsapp',
      label: 'Connect WhatsApp',
      href: '/es-AR/app/whatsapp',
    });
  });

  it('flips the WhatsApp slot to Open inbox once paired', () => {
    const actions = buildQuickActions(base({ whatsappPaired: true }));
    const wa = actions.find((a) => a.key === 'whatsapp');
    expect(wa).toMatchObject({
      kind: 'link',
      icon: 'inbox',
      label: 'Open inbox',
      href: '/es-AR/app/inbox',
    });
  });

  it('includes a copy/preview share action when a public profile URL is known', () => {
    const actions = buildQuickActions(base());
    const share = actions.find((a) => a.key === 'share');
    expect(share).toMatchObject({
      kind: 'copy',
      icon: 'share',
      copyValue: 'https://example.com/u/jane',
      previewHref: 'https://example.com/u/jane',
    });
  });

  it('omits the share action when there is no public profile URL', () => {
    const actions = buildQuickActions(base({ publicProfileUrl: null }));
    expect(actions.find((a) => a.key === 'share')).toBeUndefined();
  });

  it('honors the active locale in the generated hrefs', () => {
    const actions = buildQuickActions(base({ locale: 'en', whatsappPaired: false }));
    expect(actions.find((a) => a.key === 'video')).toMatchObject({
      href: '/en/app/listings/listing-123?tab=video',
    });
    expect(actions.find((a) => a.key === 'whatsapp')).toMatchObject({
      href: '/en/app/whatsapp',
    });
  });

  it('flips the WhatsApp slot to Open inbox when whatsappEnabled is false even if unpaired', () => {
    const actions = buildQuickActions(base({ whatsappPaired: false, whatsappEnabled: false }));
    const wa = actions.find((a) => a.key === 'whatsapp');
    expect(wa).toMatchObject({
      kind: 'link',
      icon: 'inbox',
      label: 'Open inbox',
      href: '/es-AR/app/inbox',
    });
  });

  it('keeps a stable order: video, marketing, whatsapp, share', () => {
    const keys = buildQuickActions(base()).map((a) => a.key);
    expect(keys).toEqual(['video', 'marketing', 'whatsapp', 'share']);
  });
});
