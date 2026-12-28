# Adding a portal

A portal is one class implementing `ListingScraper` (`types.ts`) plus four
registrations. Four tests fail if you miss one, so follow the checklist and let
them tell you what is left.

## The interface

```ts
export interface ListingScraper {
  readonly source: string;              // stable id, lowercase, no spaces
  canHandle(url: string): boolean;      // host match only, never a path match
  scrape(url: string): Promise<NormalizedListing>;
}
```

`ScrapedListing` is market-neutral on purpose: `priceCents` + `currency`,
`m2` (never ft2, convert on the way in like `propertyfinder-scraper.ts:87-92`),
and a generic `fees[]` of `{ key, amountCents, currency, cadence }`. Use the fee
keys the target market profile already defines in
`packages/listings/src/markets.ts` (`expensas` for AR, `condominio` + `iptu` for
BR, `service_charge` for UAE). Inventing a key means it renders as a raw string.

## The shape every scraper follows

```ts
export class ExampleScraper implements ListingScraper {
  readonly source = 'example';

  canHandle(url: string): boolean {
    // Exact registrable-domain allowlist (H3a). Use host-allowlist.ts -
    // never open-TLD regexes (they matched zonaprop.evil.com / bayut.xyz).
    return urlHostInAllowlist(url, ['example.com']);
  }

  // STATIC and pure: takes HTML, returns a listing. This is what the tests call,
  // so no test ever needs a browser or the network.
  static parseHtml(html: string): NormalizedListing {
    return normalizeListing({ source: 'example', /* ... */ });
  }

  async scrape(url: string): Promise<NormalizedListing> {
    const html = await fetchUnlockedHtml(url, { country: 'XX', languages: ['xx-XX', 'xx'] });
    return usableListingOrThrow(html, ExampleScraper.parseHtml, 'example');
  }
}
```

`usableListingOrThrow` (`challenge.ts`) is not optional: it is what turns a
Cloudflare interstitial into `blocked by an anti-bot challenge` instead of a
silently empty listing.

`normalizeListing` is the one place for rules about periods, currencies, sizes,
operation and implausible values, and the return type does not compile without
it. Read the price block with `readPortalPrice`, and pass `pricePeriod` when the
page has it: the form takes monthly rents only, so a weekly or yearly one is
left empty. Add the portal to `portal-rules.test.ts`.

## Pick an extraction strategy, in this order

1. **`__NEXT_DATA__`** (Next.js portals). Use `extractNextData` +
   `findNodeByShape` from `next-data.ts`. Match the listing node by the keys it
   carries, never by a fixed path: a redesign moves the path, not the shape.
   See `grupo-olx-scraper.ts`.
2. **ld+json** for the map pin. `extractLdJsonGeo(html)` returns `{lat,lng}` or
   null and saves the worker a geocode.
3. **Regex over HTML** when the page is server-rendered with stable class names.
   See `imovelweb-scraper.ts`.

Always run photos through `pinPhotoHosts(urls, PHOTO_CDN_DOMAINS.<source>)`. The
parser reads arbitrary `src` attributes off a third-party page; host-pinning is
the first line of defence and the worker's SSRF guard is the second.

## Checklist

1. `<source>-scraper.ts` with a static `parseHtml`.
2. `registry.ts`: import and add an instance to `SCRAPERS`.
3. `posture.ts`: add the `SCRAPER_POSTURE` row (country, languages, defence,
   extraction, reliability, operator note). `posture.test.ts` fails without it.
4. `to-import-payload.ts`: add the id to the market set. A registered source
   that falls through to the `US` default ships ft2 + USD, and
   `to-import-payload.test.ts` fails on it.
5. `pin-photo-host.ts`: add the CDN domain family to `PHOTO_CDN_DOMAINS`, and a
   `PHOTO_PATH_HINTS` entry if the portal serves chrome from the photo host.
6. `apps/web/src/lib/supported-portals.ts`: add the display label.
   `supported-portals.test.ts` asserts the map equals the registry, both ways.
7. Tests: `canHandle` (accept, cross-portal reject, spoofed-suffix reject,
   invalid URL), `parseHtml` against inline HTML, and photo pinning.
8. Add the row to the table below.

## A new market, not just a new portal

If the portal's country has no `MARKET_PROFILES` entry in
`packages/listings/src/markets.ts`, add it there first (currency, `areaUnit`,
fee keys) and add the market code to `to-import-payload.ts`. Nothing about a
market may be hardcoded into shared logic: the registry entry is the whole
market-specific surface.

## Registered portals

| source | portal | market | extraction |
|---|---|---|---|
| `zonaprop` | Zonaprop | AR | mixed |
| `argenprop` | Argenprop | AR | regex-html |
| `properati` | Properati | AR | regex-html |
| `inmuebles24` | Inmuebles24 | MX | mixed |
| `idealista` | Idealista | ES | embedded-json |
| `bayut` | Bayut | UAE | embedded-json |
| `propertyfinder` | PropertyFinder | UAE | embedded-json |
| `dubizzle` | Dubizzle | UAE | embedded-json |
| `rightmove` | Rightmove | UK | embedded-json |
| `vivareal` | VivaReal | BR | embedded-json |
| `zapimoveis` | ZAP Imoveis | BR | embedded-json |
| `imovelweb` | Imovelweb | BR | regex-html |
| `olximoveis` | OLX Imoveis | BR | embedded-json |
