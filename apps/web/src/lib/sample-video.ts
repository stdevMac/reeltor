import { DEMO_AGENT_SLUG, listDemoListings, getReadyVideoForListingInLanguage } from '@reeltor/listings';
import { CANONICAL_SAMPLE_SLUG, canonicalSampleLocale, canonicalSampleVideoUrl } from '@/lib/canonical-sample-media';

/**
 * Browser-ready URL of a pre-rendered demo video for the onboarding "wow" step.
 * Zero render cost — reuses the seeded demo catalog. Falls back to a static
 * public canonical render when the catalog is unavailable.
 */
export async function loadSampleVideoUrl(locale: string): Promise<string | null> {
  try {
    const listings = await listDemoListings(DEMO_AGENT_SLUG);
    const canonical = listings.find((listing) => listing.slug === CANONICAL_SAMPLE_SLUG);
    if (!canonical) return canonicalSampleVideoUrl(locale);
    const video = await getReadyVideoForListingInLanguage(canonical.id, canonicalSampleLocale(locale));
    if (video?.streamableUrl) return video.streamableUrl;
    return canonicalSampleVideoUrl(locale);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[onboarding] demo sample video unavailable, using fallback', err);
    return canonicalSampleVideoUrl(locale);
  }
}
