import { ImageResponse } from 'next/og';
import { getPublicAgentProfile } from '@reeltor/listings';
import { loadStorageImageDataUri } from '@/lib/og/load-image-data-uri';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';

// Next 15 file-convention OG image for the public agent profile.
// 1200×630 — sand-200 accent corner, left = avatar (or initials block),
// right = brand chip + name + specialty/city + bio tagline.
//
// We render via next/og's ImageResponse so this works on Node and Edge with
// the same code path. The page-level generateMetadata only needs to flip
// twitter.card → 'summary_large_image'; Next picks this file up
// automatically and exposes it at /opengraph-image (and /twitter-image via
// the sibling file).

export const runtime = 'nodejs';
// Cache the rasterized PNG so repeated social re-scrapes reuse it instead of
// re-rendering Satori + re-presigning R2 on every crawl.
export const revalidate = 3600;
export const alt = 'Real-estate agent page';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

function initials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p.replace(/[^\p{L}]/gu, ''))
    .filter(Boolean);
  if (parts.length === 0) return 'R';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}

export default async function Image({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}): Promise<ImageResponse> {
  const { slug } = await params;
  const [profile, instance] = await Promise.all([
    getPublicAgentProfile(slug),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.companyName || instance.productName || 'Realtor';
  const accent = instance.brandColor?.trim() || '#e7e5e4';
  const displayName = profile?.displayName ?? brand;
  const context =
    profile && (profile.specialty || profile.city)
      ? [profile.specialty, profile.city].filter(Boolean).join(' · ')
      : null;
  const bio = profile?.bio ?? null;

  const avatarUrl = await loadStorageImageDataUri(profile?.avatarR2Key);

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

        {/* LEFT — portrait band (avatar or initials block) */}
        <div
          style={{
            width: '40%',
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: '#171717',
            borderRight: '1px solid rgba(231,229,228,0.10)',
          }}
        >
          {avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={avatarUrl}
              alt=""
              width={360}
              height={360}
              style={{
                width: 360,
                height: 360,
                borderRadius: 9999,
                objectFit: 'cover',
                border: '4px solid rgba(231,229,228,0.18)',
              }}
            />
          ) : (
            <div
              style={{
                width: 360,
                height: 360,
                borderRadius: 9999,
                backgroundColor: '#27272a',
                color: '#f5f5f4',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 140,
                fontWeight: 600,
                letterSpacing: '-0.02em',
                border: '4px solid rgba(231,229,228,0.18)',
              }}
            >
              {initials(displayName)}
            </div>
          )}
        </div>

        {/* RIGHT — brand + name + context + bio tagline */}
        <div
          style={{
            width: '60%',
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            padding: '64px 72px',
          }}
        >
          <div
            style={{
              fontSize: 18,
              letterSpacing: '0.28em',
              textTransform: 'uppercase',
              color: '#e7e5e4',
              fontWeight: 500,
              display: 'flex',
              alignItems: 'center',
              gap: 12,
            }}
          >
            <span
              style={{
                width: 10,
                height: 10,
                borderRadius: 9999,
                backgroundColor: accent,
                display: 'block',
              }}
            />
            <span>{brand.toUpperCase()}</span>
          </div>
          <div
            style={{
              fontSize: 72,
              fontWeight: 600,
              letterSpacing: '-0.03em',
              lineHeight: 1.02,
              marginTop: 28,
              color: '#fafafa',
            }}
          >
            {displayName}
          </div>
          {context && (
            <div
              style={{
                fontSize: 22,
                letterSpacing: '0.18em',
                textTransform: 'uppercase',
                color: '#e7e5e4',
                marginTop: 18,
              }}
            >
              {context}
            </div>
          )}
          {bio && (
            <div
              style={{
                fontSize: 24,
                lineHeight: 1.4,
                color: '#d4d4d4',
                marginTop: 32,
                display: '-webkit-box',
                WebkitLineClamp: 3,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
                maxWidth: 560,
              }}
            >
              {bio}
            </div>
          )}
        </div>
      </div>
    ),
    { ...size },
  );
}
