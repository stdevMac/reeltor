import {
  listingJsonLd,
  serializeJsonLd,
  type AgentProfileForJsonLd,
  type ListingForJsonLd,
} from '@/lib/structured-data';

// Server component (no "use client") — zero client-bundle cost.
//
// The raw-HTML inject is required because React would otherwise escape
// the JSON contents (escaping quotes inside a JSON literal breaks the
// parser). The input is a typed object built server-side from DB fields,
// never raw user HTML; serializeJsonLd additionally escapes every `<` to
// neutralise any user-supplied "</script>" substring.
const INJECT_PROP = 'dangerouslySetInnerHTML' as const;

export function ListingJsonLd({
  listing,
  agent,
  photoUrls,
  url,
  locale,
}: {
  listing: ListingForJsonLd; // slug, neighborhood, propertyType required for safe title
  agent: AgentProfileForJsonLd;
  photoUrls: string[];
  url: string;
  locale?: string;
}): React.JSX.Element {
  const json = serializeJsonLd(listingJsonLd(listing, agent, photoUrls, url, locale));
  const props: Record<string, unknown> = {
    type: 'application/ld+json',
    [INJECT_PROP]: { __html: json },
  };
  return <script {...props} />;
}
