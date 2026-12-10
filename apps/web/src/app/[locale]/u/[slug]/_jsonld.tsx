import {
  agentJsonLd,
  serializeJsonLd,
  type AgentProfileForJsonLd,
} from '@/lib/structured-data';

// Server component (no "use client") so it ships zero JS to the browser
// — the <script type="application/ld+json"> tag is consumed only by
// crawlers and structured-data tooling.
//
// The raw-HTML inject is required because React would otherwise escape
// the JSON contents (escaping quotes inside a JSON literal breaks the
// parser). The input is a typed object built server-side from DB fields,
// never raw user HTML; serializeJsonLd additionally escapes every `<` to
// neutralise any user-supplied "</script>" substring.
export function AgentJsonLd({
  profile,
  url,
}: {
  profile: AgentProfileForJsonLd;
  url: string;
}): React.JSX.Element {
  const json = serializeJsonLd(agentJsonLd(profile, url));
  const inner = { __html: json };
  return (
    <script
      type="application/ld+json"
      // eslint-disable-next-line react/no-danger
      dangerouslySetInnerHTML={inner}
    />
  );
}
