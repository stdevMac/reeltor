import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const listingsDir = resolve(
  __dirname,
  '../src/app/[locale]/app/listings',
);

const form = readFileSync(resolve(listingsDir, '_form.tsx'), 'utf8');
const createPage = readFileSync(resolve(listingsDir, 'new/page.tsx'), 'utf8');
const editPage = readFileSync(resolve(listingsDir, '[id]/page.tsx'), 'utf8');

describe('ListingForm unused client bags', () => {
  it('makes the photo dropzone bag optional and create-only', () => {
    expect(form).toContain('photoUpload?:');
    expect(form).toContain("mode === 'create' && labels.photoUpload && labels.sections.photos");
  });

  it('omits the dropzone bag and photos section from the editor page', () => {
    expect(editPage).not.toMatch(/photoUpload:/);
    expect(editPage).not.toContain("tListings(\"section.photos\")");
    expect(editPage).not.toContain("tListings('section.photos')");
  });

  it('still serializes the dropzone bag on create', () => {
    expect(createPage).toMatch(/photoUpload:/);
    expect(createPage).toContain("tListings('section.photos')");
  });

  it('does not serialize unused fields.coords/lat/lng (map uses locationPicker)', () => {
    expect(createPage).not.toContain("tListings('field.coords')");
    expect(createPage).not.toContain("tListings('field.lat')");
    expect(createPage).not.toContain("tListings('field.lng')");
    expect(editPage).not.toContain('tListings("field.coords")');
    expect(editPage).not.toContain('tListings("field.lat")');
    expect(editPage).not.toContain('tListings("field.lng")');
    expect(form).not.toMatch(/fields:\s*\{[^}]*\bcoords:/s);
  });
});
