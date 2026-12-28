import { describe, it, expect } from 'vitest';
import { ImovelwebScraper } from '../../src/scrapers/imovelweb-scraper';
import { ScraperRegistry } from '../../src/scrapers/registry';

const HTML = `<html><body>
<h1 class="title-location">Rua Augusta 1200, Consolacao, Sao Paulo</h1>
<div class="price-value"><span>R$ 890.000</span></div>
<ul class="section-icon-features">
  <li>92 m² totais</li><li>78 m² úteis</li>
  <li>3 quartos</li><li>2 banheiros</li><li>1 vaga</li>
</ul>
<p>Condomínio R$ 780</p>
<p>IPTU R$ 2.400</p>
<div class="section-description">Andar alto, reformado, sol da manha.</div>
<img data-src="https://static.imovelwebcdn.com/avisos/12/34/56/1200x1200/9001.jpg">
<img data-src="https://static.imovelwebcdn.com/avisos/12/34/56/360x266/9002.jpg">
<img data-src="https://cdn.tracker.example/pixel.jpg">
</body></html>`;

describe('ImovelwebScraper', () => {
  const scraper = new ImovelwebScraper();

  it('canHandle is end-anchored to imovelweb.com.br', () => {
    expect(scraper.canHandle('https://www.imovelweb.com.br/propriedades/x-123.html')).toBe(true);
    expect(scraper.canHandle('https://imovelweb.com.br.evil.com/x')).toBe(false);
    expect(scraper.canHandle('https://www.zonaprop.com.ar/x')).toBe(false);
  });

  it('parses BR notation, Portuguese labels and the two BR fees', () => {
    const r = ImovelwebScraper.parseHtml(HTML);
    expect(r.source).toBe('imovelweb');
    expect(r.priceCents).toBe(89000000);
    expect(r.currency).toBe('BRL');
    expect(r.beds).toBe(3);
    expect(r.baths).toBe(2);
    expect(r.parkingSpots).toBe(1);
    expect(r.m2).toBe(92);
    expect(r.m2Covered).toBe(78);
    expect(r.address).toContain('Rua Augusta 1200');
    expect(r.descriptionLong).toContain('Andar alto');
    expect(r.fees).toEqual([
      { key: 'condominio', amountCents: 78000, currency: 'BRL', cadence: 'monthly' },
      { key: 'iptu', amountCents: 240000, currency: 'BRL', cadence: 'annual' },
    ]);
  });

  it('keeps one large variant per gallery id and rejects off-CDN images', () => {
    const r = ImovelwebScraper.parseHtml(HTML);
    expect(r.photos).toEqual([
      'https://static.imovelwebcdn.com/avisos/12/34/56/1200x1200/9001.jpg',
      'https://static.imovelwebcdn.com/avisos/12/34/56/1200x1200/9002.jpg',
    ]);
  });

  it('reads rent from the URL slug when the price block has no cadence', () => {
    const operation = (slug: string) =>
      ImovelwebScraper.parseHtml('<html></html>', `https://www.imovelweb.com.br/${slug}.html`).operationType;
    expect(operation('imoveis-aluguel-sp')).toBe('rent');
    expect(operation('imoveis-venda-sp')).toBe('sale');
    expect(operation('apartamento-para-alugar-em-venda-nova-29')).toBe('rent');
    expect(operation('x')).toBeUndefined();
  });

  it('is resolvable through the registry', () => {
    expect(ScraperRegistry.resolve('https://www.imovelweb.com.br/x-1.html')?.source).toBe('imovelweb');
  });
});
