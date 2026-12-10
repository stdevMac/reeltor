import { serializeJsonLd, organizationJsonLd, websiteJsonLd } from '@/lib/structured-data';
import { publicHostName } from '@/lib/public-url';

// Server component (no "use client") so it ships zero JS to the browser
// — the <script type="application/ld+json"> tags are consumed only by
// crawlers and structured-data tooling.
//
// Two separate tags (Organization + WebSite) rather than a single @graph
// so each object is independently parseable by tooling that only handles
// one type at a time. serializeJsonLd escapes "</" substrings so an
// injected "</script>" in any field cannot break out of the element.
export function MarketingJsonLd(): React.JSX.Element {
  const host = `https://${publicHostName()}`;
  const orgJson = serializeJsonLd(organizationJsonLd(host));
  const siteJson = serializeJsonLd(websiteJsonLd(host));
  return (
    <>
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger
        dangerouslySetInnerHTML={{ __html: orgJson }}
      />
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger
        dangerouslySetInnerHTML={{ __html: siteJson }}
      />
    </>
  );
}
