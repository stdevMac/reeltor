import { ImageResponse } from 'next/og';
import {
  getListingPublicBySlug,
  getPublicAgentProfile,
  listPublicListingPhotos,
  publicListingTitle,
} from '@reeltor/listings';
import { loadStorageImageDataUri } from '@/lib/og/load-image-data-uri';
import { formatPrice } from '@/lib/format-price';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';

// Next 15 file-convention OG image for the public listing detail page.
// 1200×630 composition — LEFT 60% = listing hero photo, RIGHT 40% =
// brand chip + agent name + addressPublicPart + price. sand-200 accent
// corner. Falls back to a brand-card composition when the listing has
// no public photos (e.g. fresh draft or photos still uploading).

export const runtime = 'nodejs';
// Cache the rasterized PNG so repeated social re-scrapes reuse it instead of
// re-rendering Satori + re-presigning R2 on every crawl.
export const revalidate = 3600;
export const alt = 'Property listing';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image({
  params,
}: {
  params: Promise<{ locale: string; slug: string; listingSlug: string }>;
}): Promise<ImageResponse> {
  const { locale, slug, listingSlug } = await params;
  const [agent, listing, rawPhotos, instance] = await Promise.all([
    getPublicAgentProfile(slug),
    getListingPublicBySlug(slug, listingSlug),
    listPublicListingPhotos(slug, listingSlug),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.companyName || instance.productName || 'Realtor';
  const accent = instance.brandColor?.trim() || '#e7e5e4';

  const title = listing
    ? publicListingTitle(listing, locale)
    : listingSlug
        .split('-')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
  const price =
    listing && listing.priceCents !== null
      ? formatPrice(listing.priceCents, listing.currency, locale, listing.operationType)
      : null;
  const agentName = agent?.displayName ?? brand;

  const heroUrl = rawPhotos[0]
    ? await loadStorageImageDataUri(rawPhotos[0].r2Key)
    : null;

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          backgroundColor: '#0C0B0A',
          color: '#f5f5f4',
          position: 'relative',
          fontFamily: 'sans-serif',
        }}
      >
        {/* LEFT 60% — hero photo (or placeholder block when missing) */}
        <div
          style={{
            width: '60%',
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: '#171717',
            overflow: 'hidden',
            position: 'relative',
          }}
        >
          {heroUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={heroUrl}
              alt=""
              width={720}
              height={630}
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'cover',
              }}
            />
          ) : (
            <div
              style={{
                width: '100%',
                height: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 28,
                letterSpacing: '0.28em',
                textTransform: 'uppercase',
                color: '#525252',
                backgroundColor: '#171717',
              }}
            >
              {brand.toUpperCase()}
            </div>
          )}
        </div>

        {/* RIGHT 40% — brand chip + agent + title + price */}
        <div
          style={{
            width: '40%',
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            padding: '56px 48px',
            backgroundColor: '#0C0B0A',
          }}
        >
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div
              style={{
                fontSize: 16,
                letterSpacing: '0.28em',
                textTransform: 'uppercase',
                color: '#e7e5e4',
                fontWeight: 500,
                display: 'flex',
                alignItems: 'center',
                gap: 10,
              }}
            >
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 9999,
                  backgroundColor: accent,
                  display: 'block',
                }}
              />
              <span>{brand.toUpperCase()}</span>
            </div>
            <div
              style={{
                fontSize: 18,
                letterSpacing: '0.18em',
                textTransform: 'uppercase',
                color: '#d4d4d4',
                marginTop: 18,
              }}
            >
              {agentName}
            </div>
            <div
              style={{
                fontSize: 44,
                fontWeight: 600,
                letterSpacing: '-0.025em',
                lineHeight: 1.08,
                color: '#fafafa',
                marginTop: 24,
                display: '-webkit-box',
                WebkitLineClamp: 4,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
              }}
            >
              {title}
            </div>
          </div>
          {price && (
            <div
              style={{
                fontSize: 40,
                fontWeight: 500,
                letterSpacing: '-0.01em',
                color: '#e7e5e4',
                borderTop: '1px solid rgba(231,229,228,0.12)',
                paddingTop: 22,
                display: 'flex',
              }}
            >
              {price}
            </div>
          )}
        </div>

        {/* sand-200 accent corner — rendered last so it layers above the
            hero photo + right-side card without needing a zIndex (satori
            stringifies zIndex as "Npx" which it then refuses to honour). */}
        <div
          style={{
            position: 'absolute',
            top: 0,
            right: 0,
            width: 160,
            height: 12,
            backgroundColor: accent,
          }}
        />
        <div
          style={{
            position: 'absolute',
            top: 0,
            right: 0,
            width: 12,
            height: 160,
            backgroundColor: accent,
          }}
        />
      </div>
    ),
    { ...size },
  );
}
