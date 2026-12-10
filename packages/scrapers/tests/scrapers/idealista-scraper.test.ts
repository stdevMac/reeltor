import { describe, it, expect } from 'vitest';
import { IdealistaScraper } from '../../src/scrapers/idealista-scraper';

const fixtureHtml = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <title>Piso en venta en Centro, Madrid — idealista</title>
  <meta property="og:image" content="https://img3.idealista.com/blur/WEB_LISTING/0/id.pro.es.image.master/abc123.jpg">
  <script type="application/ld+json">
  {
    "@context": "http://schema.org",
    "@type": "Product",
    "name": "Piso en venta en calle de Alcalá, Centro, Madrid",
    "description": "Amplio piso reformado en pleno centro de Madrid. 3 dormitorios, 2 baños.",
    "image": "https://img3.idealista.com/blur/WEB_LISTING/0/id.pro.es.image.master/abc123.jpg",
    "offers": {
      "@type": "Offer",
      "price": "450000",
      "priceCurrency": "EUR"
    },
    "address": {
      "@type": "PostalAddress",
      "streetAddress": "Calle de Alcalá 123",
      "addressLocality": "Madrid",
      "addressRegion": "Comunidad de Madrid",
      "postalCode": "28014",
      "addressCountry": "ES"
    },
    "floorSize": {
      "@type": "QuantitativeValue",
      "value": 95,
      "unitCode": "MTK"
    },
    "numberOfBedrooms": 3,
    "numberOfBathroomsTotal": 2,
    "geo": {
      "@type": "GeoCoordinates",
      "latitude": 40.4168,
      "longitude": -3.7038
    }
  }
  </script>
</head>
<body>
  <h1>Piso en venta en calle de Alcalá, Centro, Madrid</h1>
  <span class="info-data-price">450.000 €</span>
  <ul class="details-property_features">
    <li>3 dormitorios</li>
    <li>2 baños</li>
    <li>95 m²</li>
  </ul>
  <div class="community-fee">
    Comunidad: 85 €/mes
  </div>
  <div class="tax-fee">
    IBI: 350 €/año
  </div>
  <img src="https://img4.idealista.com/blur/WEB_LISTING/0/id.pro.es.image.master/def456.jpg" alt="salón">
  <img src="https://img3.idealista.com/blur/WEB_LISTING/0/id.pro.es.image.master/ghi789.jpg" alt="cocina">
  <!-- Site chrome / UI asset on an idealista host but NOT a gallery photo. -->
  <img src="https://st3.idealista.com/static/common/logo.png" alt="idealista">
  <script>
    var utag_data = {
      product_price: "450000",
      product_rooms: "3",
      product_bathrooms: "2",
      product_surface: "95",
      product_type: "piso",
      product_operation_type: "sale",
      product_name: "Piso en venta en calle de Alcalá, Centro, Madrid"
    };
  </script>
</body>
</html>`;

describe('IdealistaScraper.parseHtml (inline fixture)', () => {
  const l = IdealistaScraper.parseHtml(fixtureHtml);

  it('source', () => {
    expect(l.source).toBe('idealista');
  });

  it('address from JSON-LD', () => {
    expect(l.address).toMatch(/calle de Alcalá/i);
  });

  it('neighborhood from addressLocality', () => {
    expect(l.neighborhood).toBe('Madrid');
  });

  it('title', () => {
    expect(l.title).toMatch(/Piso en venta/i);
  });

  it('price 450000 EUR / 45000000 cents', () => {
    expect(l.priceCents).toBe(45000000);
    expect(l.currency).toBe('EUR');
  });

  it('area 95 m2', () => {
    expect(l.m2).toBe(95);
  });

  it('beds 3 baths 2', () => {
    expect(l.beds).toBe(3);
    expect(l.baths).toBe(2);
  });

  it('propertyType detected as apartment from "Piso"', () => {
    expect(l.propertyType).toBe('apartment');
  });

  it('operationType detected as sale', () => {
    expect(l.operationType).toBe('sale');
  });

  it('geo coordinates', () => {
    expect(l.lat).toBe(40.4168);
    expect(l.lng).toBe(-3.7038);
  });

  it('fees: comunidad (monthly, EUR) + ibi (annual, EUR)', () => {
    const comunidad = l.fees?.find((f) => f.key === 'comunidad');
    expect(comunidad).toBeDefined();
    expect(comunidad!.amountCents).toBe(8500);
    expect(comunidad!.currency).toBe('EUR');
    expect(comunidad!.cadence).toBe('monthly');

    const ibi = l.fees?.find((f) => f.key === 'ibi');
    expect(ibi).toBeDefined();
    expect(ibi!.amountCents).toBe(35000);
    expect(ibi!.currency).toBe('EUR');
    expect(ibi!.cadence).toBe('annual');
  });

  it('photos pinned to idealista.com, >=1', () => {
    expect(l.photos.length).toBeGreaterThan(0);
    for (const u of l.photos) {
      expect(/idealista\./.test(u)).toBe(true);
    }
  });

  it('keeps only gallery (/WEB_LISTING/) photos — no logo/UI assets, no og duplicate', () => {
    // Exactly the 3 distinct gallery images (abc123 appears in og:image AND the
    // JSON-LD image but must not be double-counted; the logo must be excluded).
    expect(l.photos).toHaveLength(3);
    expect(l.photos.some((u) => /logo\.png/.test(u))).toBe(false);
    for (const u of l.photos) {
      expect(/\/WEB_LISTING\//.test(u)).toBe(true);
    }
  });
});

describe('IdealistaScraper', () => {
  it('canHandle matches idealista.com URLs', () => {
    const scraper = new IdealistaScraper();
    expect(scraper.canHandle('https://www.idealista.com/inmueble/123456/')).toBe(true);
    expect(scraper.canHandle('https://idealista.com/venta-pisos/madrid/')).toBe(true);
    expect(scraper.canHandle('https://www.idealista.es/inmueble/123/')).toBe(false);
  });

  it('canHandle returns false for other domains', () => {
    const scraper = new IdealistaScraper();
    expect(scraper.canHandle('https://www.zonaprop.com.ar/123')).toBe(false);
    expect(scraper.canHandle('https://www.bayut.com/property/123')).toBe(false);
    expect(scraper.canHandle('https://www.google.com')).toBe(false);
  });

  it.skip('scrape() live listing — Idealista is behind DataDome, live fixture not captured', () => {
    // Placeholder for when a live fixture becomes available
    expect(true).toBe(true);
  });
});

describe('Idealista price from utag', () => {
  it('converts product_price euros to cents', () => {
    // No JSON-LD → falls through to DOM parser → extractPrice hits the utag branch
    const html = `<script>var utag_data = {product_price: "250000"};</script>`;
    const l = IdealistaScraper.parseHtml(html);
    expect(l.currency).toBe('EUR');
    expect(l.priceCents).toBe(25_000_000); // 250000 EUR * 100
  });

  it('parses single-quoted string values', () => {
    const html = `<script>var utag_data = {product_price: '250000', product_rooms: '3'};</script>`;
    const l = IdealistaScraper.parseHtml(html);
    expect(l.priceCents).toBe(25_000_000);
    expect(l.beds).toBe(3);
  });

  it('parses unquoted numeric values', () => {
    const html = `<script>var utag_data = {product_price: 250000, product_bathrooms: 2};</script>`;
    const l = IdealistaScraper.parseHtml(html);
    expect(l.priceCents).toBe(25_000_000);
    expect(l.baths).toBe(2);
  });
});

describe('Idealista utag_data is NOT evaluated as code (H3 RCE guard)', () => {
  it('does not execute an embedded IIFE in a value position', () => {
    // A crafted utag_data whose value is an IIFE that flips a global flag.
    // If extractUtagData evaluated the block as code, the IIFE would run and the
    // flag would flip. A safe parser must never execute it.
    const sentinel = '__IDEALISTA_RCE_SENTINEL__';
    delete (globalThis as Record<string, unknown>)[sentinel];
    const html = `<script>var utag_data = {product_price: (function(){globalThis['${sentinel}']=true;return 123;})()};</script>`;

    // Parsing must not throw and must not run the IIFE.
    const l = IdealistaScraper.parseHtml(html);

    expect((globalThis as Record<string, unknown>)[sentinel]).toBeUndefined();
    // The malicious value must NOT be coerced into the price.
    expect(l.priceCents).not.toBe(12_300);
    delete (globalThis as Record<string, unknown>)[sentinel];
  });

  it('does not execute a getter / process-exfil expression', () => {
    const sentinel = '__IDEALISTA_RCE_SENTINEL2__';
    delete (globalThis as Record<string, unknown>)[sentinel];
    // Comma operator + assignment hidden in a value — only an evaluator would run it.
    const html = `<script>var utag_data = {product_rooms: (globalThis['${sentinel}']=1, 9)};</script>`;
    IdealistaScraper.parseHtml(html);
    expect((globalThis as Record<string, unknown>)[sentinel]).toBeUndefined();
    delete (globalThis as Record<string, unknown>)[sentinel];
  });

  it('still extracts clean numeric/string fields from a benign block', () => {
    const html = `<script>var utag_data = {
      product_price: "450000",
      product_rooms: "3",
      product_bathrooms: "2",
      product_surface: "95"
    };</script>`;
    const l = IdealistaScraper.parseHtml(html);
    expect(l.priceCents).toBe(45_000_000);
    expect(l.beds).toBe(3);
    expect(l.baths).toBe(2);
    expect(l.m2).toBe(95);
  });
});
