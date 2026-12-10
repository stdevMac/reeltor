import type { Locale } from '@reeltor/i18n';

interface FlagProps {
  locale: Locale;
  size?: number;
  className?: string;
}

export function LocaleFlag({ locale, size = 18, className }: FlagProps) {
  return (
    <svg
      width={size}
      height={size * 0.72}
      viewBox="0 0 25 18"
      className={className}
      aria-hidden="true"
      style={{ borderRadius: 2, overflow: 'hidden', flexShrink: 0 }}
    >
      {locale === 'es-AR' && <ArgentinaFlag />}
      {locale === 'en' && <USFlag />}
      {locale === 'pt-BR' && <BrazilFlag />}
    </svg>
  );
}

function ArgentinaFlag() {
  return (
    <>
      <rect width="25" height="6" fill="#74acdf" />
      <rect y="6" width="25" height="6" fill="#fff" />
      <rect y="12" width="25" height="6" fill="#74acdf" />
      <circle cx="12.5" cy="9" r="3" fill="#f6b40e" />
      <circle cx="12.5" cy="9" r="1.8" fill="#f9c940" />
    </>
  );
}

function BrazilFlag() {
  return (
    <>
      <rect width="25" height="18" fill="#009b3a" />
      <polygon points="12.5,2 22,9 12.5,16 3,9" fill="#fedf00" />
      <circle cx="12.5" cy="9" r="4" fill="#002776" />
      <path
        d="M9.5 9 Q12.5 7 15.5 9 Q12.5 11 9.5 9"
        fill="#fff"
        opacity="0.9"
      />
      {[0, 45, 90, 135, 180, 225, 270, 315].map((deg, i) => (
        <circle
          key={i}
          cx={12.5 + 3.2 * Math.cos((deg * Math.PI) / 180)}
          cy={9 + 3.2 * Math.sin((deg * Math.PI) / 180)}
          r="0.35"
          fill="#fff"
          opacity="0.7"
        />
      ))}
    </>
  );
}

function USFlag() {
  return (
    <>
      <rect width="25" height="18" fill="#fff" />
      {[0, 2, 4, 6, 8, 10, 12, 14, 16].map((y) => (
        <rect key={y} y={y} width="25" height="1" fill="#bf0a30" />
      ))}
      <rect width="10" height="9" fill="#002868" />
      {[
        [1, 1],
        [3, 1],
        [5, 1],
        [7, 1],
        [9, 1],
        [2, 2],
        [4, 2],
        [6, 2],
        [8, 2],
        [1, 3],
        [3, 3],
        [5, 3],
        [7, 3],
        [9, 3],
        [2, 4],
        [4, 4],
        [6, 4],
        [8, 4],
        [1, 5],
        [3, 5],
        [5, 5],
        [7, 5],
        [9, 5],
        [2, 6],
        [4, 6],
        [6, 6],
        [8, 6],
        [1, 7],
        [3, 7],
        [5, 7],
        [7, 7],
        [9, 7],
        [2, 8],
        [4, 8],
        [6, 8],
        [8, 8],
      ].map(([cx, cy], i) => (
        <circle key={i} cx={cx} cy={cy} r="0.22" fill="#fff" opacity="0.85" />
      ))}
    </>
  );
}
