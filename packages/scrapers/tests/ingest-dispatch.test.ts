import { describe, it, expect } from 'vitest';
import { ingest } from '../src/ingest';

describe('ingest dispatch (upload-only)', () => {
  it('rejects a non-upload inputType (no SSRF page.goto)', async () => {
    await expect(
      ingest({
        inputType: 'url',
        sourceUrl: 'http://169.254.169.254/latest/meta-data/',
      } as never),
    ).rejects.toThrow(/unsupported ingest inputType/);
  });

  it('requires uploadedPhotos for an upload ingest', async () => {
    await expect(
      ingest({ inputType: 'upload', uploadedPhotos: [] }),
    ).rejects.toThrow(/upload ingest requires uploadedPhotos/);
  });
});
