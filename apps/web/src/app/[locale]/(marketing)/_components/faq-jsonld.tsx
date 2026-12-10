import { serializeJsonLd, faqPageJsonLd } from '@/lib/structured-data';

// Server component (no "use client") so it ships zero JS to the browser
// — the <script type="application/ld+json"> tag is consumed only by
// crawlers and structured-data tooling.
//
// Items must byte-match the visible FAQ strings (same translation calls)
// so Google's content-match validation passes. The caller is responsible
// for building the array from the same translator invocations used by
// FaqAccordion.
export function FaqJsonLd({
  items,
}: {
  items: { q: string; a: string }[];
}): React.JSX.Element {
  const json = serializeJsonLd(faqPageJsonLd(items));
  return (
    <script
      type="application/ld+json"
      // eslint-disable-next-line react/no-danger
      dangerouslySetInnerHTML={{ __html: json }}
    />
  );
}
