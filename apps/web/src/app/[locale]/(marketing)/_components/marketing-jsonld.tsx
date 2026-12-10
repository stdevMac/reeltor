import { serializeJsonLd, organizationJsonLd, websiteJsonLd } from '@/lib/structured-data';
import { publicHostName } from '@/lib/public-url';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';

// Server component (no "use client") so it ships zero JS to the browser
// — the <script type="application/ld+json"> tags are consumed only by
// crawlers and structured-data tooling.
//
// Two separate tags (Organization + WebSite) rather than a single @graph
// so each object is independently parseable by tooling that only handles
// one type at a time. serializeJsonLd escapes "<" substrings so an
// injected "</script>" in any field cannot break out of the element.
export async function MarketingJsonLd(): Promise<React.JSX.Element> {
  const instance = await getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG);
  const host = `https://${publicHostName()}`;
  const brand = instance.companyName || instance.productName || 'Realtor';
  const orgJson = serializeJsonLd(
    organizationJsonLd(host, {
      brand,
      supportEmail: instance.supportEmail,
      logoUrl: instance.logoUrl,
    }),
  );
  const siteJson = serializeJsonLd(websiteJsonLd(host, { brand }));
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
