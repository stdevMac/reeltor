import Image from 'next/image';
import Link from 'next/link';

const MARK_SRC = '/brand/reeltor-mark.svg';

function isSafeLogoUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  const trimmed = url.trim();
  return /^https?:\/\//i.test(trimmed) || trimmed.startsWith('/');
}

export function BrandLockup({
  href,
  label,
  logoUrl,
  variant = 'nav',
}: {
  href: string;
  label: string;
  logoUrl?: string | null;
  variant?: 'nav' | 'footer';
}) {
  const markSize = variant === 'footer' ? 'h-9 w-9' : 'h-8 w-8';
  const customLogoHeight = variant === 'footer' ? 'h-9 max-w-[140px]' : 'h-8 max-w-[130px]';
  const textSize =
    variant === 'footer'
      ? 'text-xl tracking-tight'
      : 'text-lg tracking-tight';

  return (
    <Link
      href={href}
      className="inline-flex min-w-0 items-center gap-2.5 text-neutral-100 transition-colors duration-150 ease-out hover:text-sand-100"
    >
      {isSafeLogoUrl(logoUrl) ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={logoUrl.trim()}
          alt=""
          aria-hidden="true"
          className={`${customLogoHeight} w-auto shrink-0 object-contain`}
        />
      ) : (
        <Image
          src={MARK_SRC}
          alt=""
          width={36}
          height={36}
          aria-hidden="true"
          className={`${markSize} shrink-0`}
        />
      )}
      <span className={`font-display font-semibold ${textSize}`}>{label}</span>
    </Link>
  );
}
