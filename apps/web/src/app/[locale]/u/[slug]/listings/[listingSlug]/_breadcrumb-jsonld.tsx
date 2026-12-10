import { breadcrumbJsonLd, serializeJsonLd } from '@/lib/structured-data';

// Server component (no "use client") so it ships zero JS to the browser
// — the <script type="application/ld+json"> tag is consumed only by
// crawlers and structured-data tooling. Mirrors the _jsonld.tsx pattern.
//
// BreadcrumbList JSON-LD lets Google render the agent -> listing trail in
// the SERP breadcrumb instead of the raw URL. The items are typed objects
// built server-side; serializeJsonLd escapes every `<` to neutralise any
// "</script>" substring.
export function BreadcrumbJsonLd({
  items,
}: {
  items: { name: string; url?: string }[];
}): React.JSX.Element {
  const json = serializeJsonLd(breadcrumbJsonLd(items));
  const inner = { __html: json };
  return (
    <script
      type="application/ld+json"
      // eslint-disable-next-line react/no-danger
      dangerouslySetInnerHTML={inner}
    />
  );
}
