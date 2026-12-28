import { ImageResponse } from 'next/og';
import { setRequestLocale } from 'next-intl/server';
import { eq } from 'drizzle-orm';
import { agentProfile, db, listings, users, videos } from '@reeltor/db';
import {
  isPublicListingVisible,
  listPublicListingPhotosById,
  projectPublic,
  publicListingTitle,
} from '@reeltor/listings';
import { loadStorageImageDataUri } from '@/lib/og/load-image-data-uri';
import { formatPrice } from '@/lib/format-price';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';

// Next 15 file-convention OG image for the /v/[slug] public video page.
// Loads video/listing metadata directly from Postgres and embeds the hero photo
// (or agent avatar fallback) via `loadStorageImageDataUri()` so Satori never
// performs self-HTTP fetches against localhost.

export const runtime = 'nodejs';
export const revalidate = 3600;
export const alt = 'Property video tour';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

async function loadVideoOgData(slug: string, locale: string) {
  const [video] = await db
    .select({
      userId: videos.userId,
      listingId: videos.listingId,
      status: videos.status,
    })
    .from(videos)
    .where(eq(videos.publicSlug, slug))
    .limit(1);

  if (!video || video.status !== 'ready' || !video.listingId) return null;

  const [[listing], [profile], [owner]] = await Promise.all([
    db.select().from(listings).where(eq(listings.id, video.listingId)).limit(1),
    db
      .select({
        displayName: agentProfile.displayName,
        slug: agentProfile.slug,
        avatarR2Key: agentProfile.avatarR2Key,
      })
      .from(agentProfile)
      .where(eq(agentProfile.userId, video.userId))
      .limit(1),
    db
      .select({ brandName: users.brandName })
      .from(users)
      .where(eq(users.id, video.userId))
      .limit(1),
  ]);

  if (!listing || !isPublicListingVisible(listing)) return null;

  const projected = projectPublic(listing);
  const address = publicListingTitle({
    addressPublicPart: projected.addressPublicPart,
    neighborhood: projected.neighborhood,
    propertyType: projected.propertyType,
  }, locale);

  let heroKey: string | null = null;
  try {
    const photos = await listPublicListingPhotosById(listing.id);
    heroKey = photos[0]?.r2Key ?? null;
  } catch {
    heroKey = null;
  }
  const imageKey = heroKey ?? profile?.avatarR2Key ?? null;

  return {
    address,
    agentName: profile?.displayName ?? owner?.brandName ?? 'Realtor',
    priceCents: projected.priceCents,
    operationType: projected.operationType,
    currency: projected.currency ?? 'USD',
    imageKey,
  };
}

export default async function Image({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}): Promise<ImageResponse> {
  const { locale, slug } = await params;
  setRequestLocale(locale);

  const [data, instance] = await Promise.all([
    loadVideoOgData(slug, locale),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.companyName || instance.productName || 'Realtor';
  const accent = instance.brandColor?.trim() || '#e7e5e4';

  const address = data?.address || brand;
  const agentName = data?.agentName || brand;
  const price =
    data?.priceCents != null
      ? formatPrice(data.priceCents, data.currency, locale, data.operationType)
      : null;

  const heroUrl = await loadStorageImageDataUri(data?.imageKey);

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
        {/* LEFT 60% -- hero photo / avatar */}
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

        {/* RIGHT 40% -- brand chip + agent + address + price */}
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
              {address}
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

        {/* sand-200 accent corner */}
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
