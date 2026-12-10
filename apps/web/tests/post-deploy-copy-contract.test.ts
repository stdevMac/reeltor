import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import en from '@reeltor/i18n/messages/en.json';
import es from '@reeltor/i18n/messages/es-AR.json';
import pt from '@reeltor/i18n/messages/pt-BR.json';

describe('post-deploy activation copy', () => {
  it('uses lead terminology consistently on primary contact surfaces', () => {
    expect(en.nav.leads).toBe('Leads');
    expect(en.leads.title).toBe('Leads');
    expect(es.nav.leads).toBe('Leads');
    expect(es.leads.title).toBe('Leads');
    expect(pt.nav.leads).toBe('Leads');
    expect(pt.leads.title).toBe('Leads');
  });

  it('uses destination-accurate video empty actions', () => {
    expect(en.videoGallery.createFirst).toBe('Create listing');
    expect(es.videoGallery.createFirst).toBe('Crear propiedad');
    expect(pt.videoGallery.createFirst).toBe('Criar imóvel');
  });

  it('treats a sample-only marketing workspace as needing a real property', () => {
    const source = readFileSync(
      new URL('../src/app/[locale]/app/marketing/_components/post-ready.tsx', import.meta.url),
      'utf8',
    );
    expect(source).toContain('activeListings.length === 0');
    expect(source).toContain('/app/listings/new');
  });

  it('renders reachable seeded sample photos and video as read-only previews', () => {
    const source = readFileSync(
      new URL('../src/app/[locale]/app/listings/[id]/page.tsx', import.meta.url),
      'utf8',
    );
    expect(source).toContain('initialPhotos.length > 0');
    expect(source).toContain('listingVideos.length > 0');
    expect(source).toContain('generationDisabled');
    expect(source).toContain('readOnly');
    expect(source).toContain('loadSamplePreview');
    expect(source).toContain('samplePreview.videoUrl');
    expect(source).toContain('listing.isSample ? tabs.slice(0, 3) : tabs');
    expect(source).not.toContain("listing.isSample\n    ? '/images/landing/palermo-loft.png'");
  });

  it('connects the sample-only dashboard without counting it as inventory', () => {
    const source = readFileSync(
      new URL('../src/app/[locale]/app/page.tsx', import.meta.url),
      'utf8',
    );
    expect(source).toContain('loadSamplePreview');
    expect(source).toContain('<SampleJourneyCard');
    expect(source).toContain('if (!data.hasListings)');
  });
});
