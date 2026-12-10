import {
  serializeJsonLd,
  videoObjectJsonLd,
  type VideoForJsonLd,
} from '@/lib/structured-data';

// Server component (no "use client") so it ships zero JS to the browser
// — the <script type="application/ld+json"> tag is consumed only by
// crawlers and structured-data tooling. Mirrors the _jsonld.tsx pattern.
//
// VideoObject JSON-LD makes the listing tour eligible for Google's video
// rich results (thumbnail chip). The input is a typed object built
// server-side from DB fields, never raw user HTML; serializeJsonLd
// additionally escapes every `<` to neutralise any "</script>" substring.
export function VideoJsonLd({
  video,
}: {
  video: VideoForJsonLd;
}): React.JSX.Element {
  const json = serializeJsonLd(videoObjectJsonLd(video));
  const inner = { __html: json };
  return (
    <script
      type="application/ld+json"
      // eslint-disable-next-line react/no-danger
      dangerouslySetInnerHTML={inner}
    />
  );
}
