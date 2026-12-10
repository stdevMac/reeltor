import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const listingsDir = resolve(
  __dirname,
  '../src/app/[locale]/app/listings',
);

const editorPage = readFileSync(
  resolve(listingsDir, '[id]/page.tsx'),
  'utf8',
);
const videoPanel = readFileSync(
  resolve(listingsDir, '[id]/_components/video-panel.tsx'),
  'utf8',
);
const mediaEditor = readFileSync(
  resolve(listingsDir, '[id]/_components/media-editor-panel.tsx'),
  'utf8',
);

describe('Listing editor unused client bags', () => {
  it('does not serialize unused closingCardAlt into VideoPanel', () => {
    expect(editorPage).not.toContain('closingCardAlt');
    expect(videoPanel).not.toContain('closingCardAlt');
    expect(editorPage).toContain('overlayAlt');
  });

  it('wires deleteAria onto the photo delete confirm trigger', () => {
    expect(mediaEditor).toContain('ariaLabel={labels.deleteAria}');
  });
});
