import { describe, it, expect, vi, afterEach } from 'vitest';

const ORIGINAL_OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;
const bytes = new Uint8Array([1, 2, 3]);

function mockOpenRouter(content: string) {
  return vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ choices: [{ message: { content } }] }),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  if (ORIGINAL_OPENROUTER_API_KEY === undefined) {
    delete process.env.OPENROUTER_API_KEY;
  } else {
    process.env.OPENROUTER_API_KEY = ORIGINAL_OPENROUTER_API_KEY;
  }
});

describe('extractListingFromImage', () => {
  it('rejects a non-image mime type before spending a provider call', async () => {
    const fetchImpl = vi.fn();
    const {
      extractListingFromImage,
      ACCEPTED_FLYER_MIME_TYPES,
    } = await import('../src/listing-from-image');
    await expect(
      extractListingFromImage({ bytes, mimeType: 'application/pdf', fetchImpl }),
    ).rejects.toMatchObject({ code: 'unsupported_media_type' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(ACCEPTED_FLYER_MIME_TYPES).toEqual(['image/jpeg', 'image/png', 'image/webp']);
  });

  it('rejects an oversized image before spending a provider call', async () => {
    const fetchImpl = vi.fn();
    const { extractListingFromImage, MAX_FLYER_BYTES } = await import(
      '../src/listing-from-image'
    );
    await expect(
      extractListingFromImage({
        bytes: new Uint8Array(MAX_FLYER_BYTES + 1),
        mimeType: 'image/png',
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'image_too_large' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('maps the model JSON into a ScrapedListing with no photos', async () => {
    process.env.OPENROUTER_API_KEY = 'test-key';
    const fetchImpl = mockOpenRouter(
      JSON.stringify({
        title: 'Departamento 3 ambientes',
        address: 'Av. Cabildo 2500, Belgrano',
        neighborhood: 'Belgrano',
        propertyType: 'apartment',
        operationType: 'sale',
        price: 189000,
        currency: 'usd',
        beds: 2,
        baths: 1,
        areaM2: 78,
        parkingSpots: 1,
        description: 'Luminoso, contrafrente.',
      }),
    );
    const { extractListingFromImage } = await import('../src/listing-from-image');
    const { listing, needsReview } = await extractListingFromImage({
      bytes,
      mimeType: 'image/jpeg',
      fetchImpl,
    });
    expect(listing.source).toBe('flyer');
    expect(listing.priceCents).toBe(18900000);
    expect(listing.currency).toBe('USD');
    expect(listing.m2).toBe(78);
    expect(listing.photos).toEqual([]);
    // Price and area are the two fields vision gets wrong often enough to matter.
    expect(needsReview).toEqual(expect.arrayContaining(['priceCents', 'm2']));
  });

  it('sends the image as a data URL and asks for JSON only', async () => {
    process.env.OPENROUTER_API_KEY = 'test-key';
    const fetchImpl = mockOpenRouter('{"address":"Rua X 1"}');
    const { extractListingFromImage } = await import('../src/listing-from-image');
    await extractListingFromImage({ bytes, mimeType: 'image/webp', fetchImpl });
    const body = JSON.parse((fetchImpl.mock.calls[0]![1] as RequestInit).body as string);
    const parts = body.messages[1].content as Array<Record<string, never>>;
    const img = parts.find((p) => p.type === 'image_url') as unknown as {
      image_url: { url: string };
    };
    expect(img.image_url.url.startsWith('data:image/webp;base64,')).toBe(true);
    expect(body.response_format).toEqual({ type: 'json_object' });
  });

  it('tolerates a fenced JSON block and drops fields it cannot trust', async () => {
    process.env.OPENROUTER_API_KEY = 'test-key';
    const fetchImpl = mockOpenRouter(
      '```json\n{"address":"Rua Y 2","price":-5,"beds":"three","operationType":"barter","areaM2":0}\n```',
    );
    const { extractListingFromImage } = await import('../src/listing-from-image');
    const { listing, needsReview } = await extractListingFromImage({
      bytes,
      mimeType: 'image/png',
      fetchImpl,
    });
    expect(listing.address).toBe('Rua Y 2');
    expect(listing.priceCents).toBeUndefined();
    expect(listing.beds).toBeUndefined();
    expect(listing.operationType).toBeUndefined();
    expect(listing.m2).toBeUndefined();
    expect(needsReview).not.toContain('priceCents');
  });

  it('throws a typed error when the model returns unparseable content', async () => {
    process.env.OPENROUTER_API_KEY = 'test-key';
    const fetchImpl = mockOpenRouter('I could not read this flyer.');
    const { extractListingFromImage, FlyerExtractionError } = await import(
      '../src/listing-from-image'
    );
    await expect(
      extractListingFromImage({ bytes, mimeType: 'image/png', fetchImpl }),
    ).rejects.toBeInstanceOf(FlyerExtractionError);
  });

  it('uses the instance LLM settings when no OpenRouter key exists', async () => {
    delete process.env.OPENROUTER_API_KEY;
    vi.stubGlobal('__reeltorGetSettings__', async () => ({
      LLM_BASE_URL: 'http://ollama:11434/v1',
      LLM_VISION_MODEL: 'qwen2.5vl',
    }));
    const fetchImpl = mockOpenRouter('{"address":"Rua X 1"}');
    const { extractListingFromImage, isFlyerImportConfigured } = await import(
      '../src/listing-from-image'
    );
    await expect(isFlyerImportConfigured()).resolves.toBe(true);
    await extractListingFromImage({ bytes, mimeType: 'image/png', fetchImpl });
    const [url, init] = fetchImpl.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe('http://ollama:11434/v1/chat/completions');
    expect(JSON.parse(init.body as string).model).toBe('qwen2.5vl');
    expect(init.headers).not.toHaveProperty('authorization');
  });

  it('maps a non-JSON 200 body to a typed error', async () => {
    process.env.OPENROUTER_API_KEY = 'test-key';
    const fetchImpl = vi.fn(async () => new Response('<html>gateway</html>'));
    const { extractListingFromImage } = await import('../src/listing-from-image');
    await expect(
      extractListingFromImage({ bytes, mimeType: 'image/png', fetchImpl }),
    ).rejects.toMatchObject({ code: 'openrouter_invalid_response' });
  });

  it('throws when no OpenRouter key is configured', async () => {
    delete process.env.OPENROUTER_API_KEY;
    const { extractListingFromImage } = await import('../src/listing-from-image');
    await expect(
      extractListingFromImage({ bytes, mimeType: 'image/png', fetchImpl: vi.fn() }),
    ).rejects.toMatchObject({ code: 'missing_openrouter_key' });
  });
});
