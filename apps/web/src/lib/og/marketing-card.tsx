import type { ReactElement } from 'react';
import { publicHostName } from '@/lib/public-url';

/**
 * Shared 1200×630 social card for marketing subpages. Every element with
 * more than one child declares `display: flex` because Satori has no block
 * layout. Fonts fall back to next/og's bundled sans so this renders without a
 * network fetch; only `photos` (absolute https URLs) are loaded remotely.
 */

export const OG_SIZE = { width: 1200, height: 630 } as const;

const BG = '#0C0B0A';
const PANEL = '#141311';
const INK = '#fafafa';
const MUTED = '#a8a29e';
const ACCENT = '#E7CC8B';

export interface MarketingOgCardProps {
  /** Instance product name, drawn as the wordmark. */
  brand: string;
  /** Small caps line above the title (e.g. "Live demo"). */
  eyebrow: string;
  title: string;
  subtitle?: string | null;
  /** Bottom-left stats or chips, rendered as pills. */
  chips?: string[];
  /** Up to three absolute image URLs shown as a photo stack on the right. */
  photos?: string[];
}

function isRenderableImageSrc(u: string): boolean {
  return /^https?:\/\//.test(u) || /^data:image\/[a-z0-9.+-]+;base64,/i.test(u);
}

/** Title sizes step down so a long competitor name or article title still fits. */
function titleSize(title: string, hasPhotos: boolean): number {
  const base = hasPhotos ? 52 : 60;
  if (title.length > 70) return base - 16;
  if (title.length > 44) return base - 8;
  return base;
}

export function MarketingOgCard({
  brand,
  eyebrow,
  title,
  subtitle,
  chips = [],
  photos = [],
}: MarketingOgCardProps): ReactElement {
  const shown = photos.filter(isRenderableImageSrc).slice(0, 3);
  const hasPhotos = shown.length > 0;

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        backgroundColor: BG,
        color: INK,
        fontFamily: 'sans-serif',
      }}
    >
      <div
        style={{
          width: hasPhotos ? '60%' : '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: '64px 72px',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            fontSize: 18,
            letterSpacing: '0.28em',
            textTransform: 'uppercase',
            color: '#e7e5e4',
          }}
        >
          <span
            style={{
              width: 10,
              height: 10,
              borderRadius: 9999,
              backgroundColor: ACCENT,
              display: 'block',
            }}
          />
          <span>{brand}</span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <div
            style={{
              fontSize: 20,
              letterSpacing: '0.14em',
              textTransform: 'uppercase',
              color: ACCENT,
              fontWeight: 600,
            }}
          >
            {eyebrow}
          </div>
          <div
            style={{
              fontSize: titleSize(title, hasPhotos),
              fontWeight: 700,
              letterSpacing: '-0.02em',
              lineHeight: 1.05,
              marginTop: 20,
              color: INK,
              maxWidth: hasPhotos ? 560 : 980,
            }}
          >
            {title}
          </div>
          {subtitle ? (
            <div
              style={{
                fontSize: 24,
                lineHeight: 1.35,
                marginTop: 22,
                color: MUTED,
                maxWidth: hasPhotos ? 540 : 900,
              }}
            >
              {subtitle}
            </div>
          ) : null}
        </div>

        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          {chips.slice(0, 4).map((chip) => (
            <div
              key={chip}
              style={{
                display: 'flex',
                padding: '10px 18px',
                borderRadius: 9999,
                border: '1px solid rgba(255,255,255,0.14)',
                backgroundColor: 'rgba(255,255,255,0.04)',
                fontSize: 20,
                color: '#e7e5e4',
              }}
            >
              {chip}
            </div>
          ))}
          {chips.length === 0 ? (
            <div style={{ display: 'flex', fontSize: 20, color: MUTED }}>{publicHostName()}</div>
          ) : null}
        </div>
      </div>

      {hasPhotos ? (
        <div
          style={{
            width: '40%',
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: PANEL,
            position: 'relative',
          }}
        >
          {shown.map((src, i) => {
            // Fanned stack: back cards peek out above-right of the front one.
            // Frames are 3:2 like the listing photos themselves, and the
            // wrapper clips so a differently-shaped source is cropped, not
            // letterboxed (Satori renders <img> object-fit unreliably).
            const offset = (shown.length - 1 - i) * 26;
            return (
              <div
                key={src}
                style={{
                  position: 'absolute',
                  display: 'flex',
                  width: 360,
                  height: 240,
                  overflow: 'hidden',
                  borderRadius: 24,
                  border: '1px solid rgba(255,255,255,0.12)',
                  backgroundColor: '#1c1c28',
                  transform: `translate(${offset}px, ${-offset * 1.6}px)`,
                  boxShadow: '0 30px 60px rgba(0,0,0,0.45)',
                }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={src}
                  alt=""
                  width={360}
                  height={240}
                  style={{ width: 360, height: 240, objectFit: 'cover' }}
                />
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
