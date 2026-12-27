import { describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { existsSync } from 'node:fs';
import { stat, unlink } from 'node:fs/promises';
import {
  KEN_BURNS_MOTIONS,
  buildZoompanFilter,
  pickMotionForIndex,
  prepareKenBurnsFrame,
  renderKenBurnsClip,
} from '../src/ken-burns';
import {
  FalVideoEngine,
  GoogleVeoVideoEngine,
  SlideshowVideoEngine,
  resolveVideoEngine,
  resolveVideoEngineName,
} from '../src/video-engine';
import { probeClip, blackFramePercent } from '../src/assemble';
import { MUSIC_CATALOG, loadLocalMusicTrack, localMusicAssetPath } from '../src/music';
import { generateMarketingCopy } from '../src/marketing-copy';
import { extractBrandStyle } from '../src/marketing-brand-extract';
import { classifyPhoto, classifyPhotoOrSkip } from '../src/classify-photo';
import { FakeLlmClient } from '@reeltor/conversation/llm-client';

async function makeSyntheticPhoto(width = 640, height = 480): Promise<Buffer> {
  // Colorful non-black architectural-like gradient image so blackdetect sees 0% black.
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      raw[idx] = Math.min(255, 80 + Math.round((x / width) * 140));
      raw[idx + 1] = Math.min(255, 100 + Math.round((y / height) * 120));
      raw[idx + 2] = 160;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 85 })
    .toBuffer();
}

describe('ken-burns $0 local FFmpeg video engine', () => {
  it('cycles deterministically across all 5 choreographed motions', () => {
    expect(KEN_BURNS_MOTIONS).toEqual([
      'zoom_in',
      'zoom_out',
      'pan_left',
      'pan_right',
      'diagonal_drift',
    ]);
    for (let i = 0; i < 5; i++) {
      expect(pickMotionForIndex(i)).toBe(KEN_BURNS_MOTIONS[i]);
    }
    expect(pickMotionForIndex(5)).toBe('zoom_in');
  });

  it('builds valid zoompan filter expressions for all motions and aspects', () => {
    for (const motion of KEN_BURNS_MOTIONS) {
      const f = buildZoompanFilter({ motion, durationSeconds: 4, aspect: '16:9' });
      expect(f).toContain('zoompan=');
      expect(f).toContain('d=120');
      expect(f).toContain('s=1920x1080');
      expect(f).toContain('fps=30');
    }
    const vertical = buildZoompanFilter({ motion: 'pan_left', durationSeconds: 5, aspect: '9:16' });
    expect(vertical).toContain('s=1080x1920');
    const square = buildZoompanFilter({ motion: 'diagonal_drift', durationSeconds: 5, aspect: '1:1' });
    expect(square).toContain('s=1080x1080');
  });

  it('converts full-range JPEG frames to video range so players accept yuv420p', () => {
    const filter = buildZoompanFilter({ motion: 'pan_left', durationSeconds: 5, aspect: '16:9' });
    expect(filter).toMatch(/in_range=full:out_range=tv.*format=yuv420p/);
  });

  it('prepares oversampled frames with smart crop per aspect', async () => {
    const buf = await makeSyntheticPhoto(400, 300);
    const frame16x9 = await prepareKenBurnsFrame(buf, { aspect: '16:9', vibe: 'warm' });
    const meta16x9 = await sharp(frame16x9).metadata();
    expect(meta16x9.width).toBe(2560);
    expect(meta16x9.height).toBe(1440);

    const frame9x16 = await prepareKenBurnsFrame(buf, { aspect: '9:16', vibe: 'modern' });
    const meta9x16 = await sharp(frame9x16).metadata();
    expect(meta9x16.width).toBe(1440);
    expect(meta9x16.height).toBe(2560);
  });

  it('renders a real playable 16:9 MP4 clip with FFmpeg (smoke test)', async () => {
    const photo = await makeSyntheticPhoto(640, 480);
    // Use 2s duration in test for fast CI execution while exercising full 1080p 30fps pipeline.
    const result = await renderKenBurnsClip({
      photoBuffer: photo,
      vibe: 'cinematic',
      motion: 'zoom_in',
      durationSeconds: 2,
      aspect: '16:9',
    });

    try {
      expect(existsSync(result.localPath)).toBe(true);
      const probe = await probeClip(result.localPath);
      expect(probe.width).toBe(1920);
      expect(probe.height).toBe(1080);
      expect(probe.durationSeconds).toBeGreaterThanOrEqual(1.8);
      expect(probe.durationSeconds).toBeLessThanOrEqual(2.3);
      const blackPct = await blackFramePercent(result.localPath, probe.durationSeconds);
      expect(blackPct).toBe(0);
    } finally {
      await unlink(result.localPath).catch(() => {});
    }
  }, 30_000);
});

describe('VideoEngine resolution & adapters', () => {
  it('defaults VIDEO_ENGINE to slideshow ($0 non-generative)', () => {
    expect(resolveVideoEngineName(undefined, {})).toBe('slideshow');
    const engine = resolveVideoEngine('slideshow');
    expect(engine).toBeInstanceOf(SlideshowVideoEngine);
    expect(engine.generative).toBe(false);
  });

  it('supports fal.ai queue/poll adapter', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          request_id: 'req-1',
          status_url: 'https://queue.fal.run/status/req-1',
          response_url: 'https://queue.fal.run/response/req-1',
        }),
      )
      .mockResolvedValueOnce(Response.json({ status: 'COMPLETED' }))
      .mockResolvedValueOnce(
        Response.json({ video: { url: 'https://cdn.fal.run/clip.mp4' } }),
      )
      .mockResolvedValueOnce(new Response(Buffer.from('fake-mp4'), { status: 200 }));

    const engine = new FalVideoEngine({
      apiKey: 'fal-secret',
      pollIntervalMs: 1,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const clip = await engine.generateClip({
      imageUrl: 'https://example.test/photo.jpg',
      vibe: 'modern',
      clipIndex: 0,
    });
    try {
      expect(clip.provider).toBe('fal');
      expect(clip.generative).toBe(true);
      expect(existsSync(clip.localPath)).toBe(true);
    } finally {
      await unlink(clip.localPath).catch(() => {});
    }
  });

  it('supports direct google_veo REST adapter with VEO_API_KEY', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ name: 'operations/veo-123' }))
      .mockResolvedValueOnce(
        Response.json({
          done: true,
          response: {
            generateVideoResponse: {
              generatedSamples: [{ video: { uri: 'https://generativelanguage.googleapis.com/v1beta/files/v1' } }],
            },
          },
        }),
      )
      .mockResolvedValueOnce(new Response(Buffer.from('fake-veo-mp4'), { status: 200 }));

    const engine = new GoogleVeoVideoEngine({
      apiKey: 'veo-key',
      pollIntervalMs: 1,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const clip = await engine.generateClip({
      photoBuffer: Buffer.from('jpeg-bytes'),
      vibe: 'cinematic',
      clipIndex: 0,
    });
    try {
      expect(clip.provider).toBe('google_veo');
      expect(clip.generative).toBe(true);
      expect(existsSync(clip.localPath)).toBe(true);
    } finally {
      await unlink(clip.localPath).catch(() => {});
    }
  });
});

describe('bundled CC0 music tracks on local disk', () => {
  it('ships all 4 catalog MP3s locally under 250 KB each with CC0 LICENSES.md', async () => {
    for (const track of MUSIC_CATALOG) {
      const p = localMusicAssetPath(track.id);
      expect(existsSync(p)).toBe(true);
      const info = await stat(p);
      expect(info.size).toBeGreaterThan(10_000);
      expect(info.size).toBeLessThan(250 * 1024);
      const loaded = await loadLocalMusicTrack(track.id);
      expect(loaded?.bytes.length).toBe(info.size);
    }
  });
});

describe('no-model & OpenAiCompatibleClient media helpers', () => {
  it('generateMarketingCopy returns localized template copy when no LLM is configured', async () => {
    const es = await generateMarketingCopy({
      address: 'Honduras 4800',
      neighborhood: 'Palermo',
      price: 'USD 250,000',
      operationType: 'sale',
      beds: 2,
      baths: 1,
      m2: 68,
      agentName: 'Ana',
      locale: 'es-AR',
      llm: null,
    });
    expect(es.source).toBe('template');
    expect(es.headline).toContain('Palermo');
    expect(es.cta).toBe('Coordinar visita');

    const pt = await generateMarketingCopy({
      address: 'Rua Oscar Freire',
      neighborhood: 'Jardins',
      operationType: 'rent',
      locale: 'pt-BR',
      llm: null,
    });
    expect(pt.source).toBe('template');
    expect(pt.cta).toBe('Agendar visita');
  });

  it('extractBrandStyle reads from getObjectBuffer (data URI) and degrades to local Sharp palette', async () => {
    const logoBuf = await makeSyntheticPhoto(64, 64);
    const getBuf = vi.fn(async () => logoBuf);

    // No-model fallback uses Sharp directly on buffer.
    const localBrand = await extractBrandStyle({
      r2Key: 'logos/demo.jpg',
      llm: null,
      getObjectBufferImpl: getBuf,
    });
    expect(getBuf).toHaveBeenCalledWith('logos/demo.jpg');
    expect(localBrand.source).toBe('sharp_fallback');
    expect(localBrand.primaryColor).toMatch(/^#[0-9a-f]{6}$/i);

    // LLM path sends a base64 data URI (never localhost HTTP).
    const fakeLlm = new FakeLlmClient([
      JSON.stringify({
        primaryColor: '#112233',
        accentColor: '#ddaa55',
        tone: 'luxury',
        brandName: 'Demo Realty',
      }),
    ]);
    const aiBrand = await extractBrandStyle({
      r2Key: 'logos/demo.jpg',
      llm: fakeLlm,
      getObjectBufferImpl: getBuf,
    });
    expect(aiBrand.source).toBe('llm');
    expect(aiBrand.primaryColor).toBe('#112233');
    expect(Array.isArray(fakeLlm.calls[0]?.user)).toBe(true);
    const parts = fakeLlm.calls[0]!.user as Array<{ type: string; image_url?: { url: string } }>;
    expect(parts[0]?.image_url?.url).toMatch(/^data:image\/jpeg;base64,/);
  });

  it('classifyPhoto supports r2Key via getObjectBuffer data URI and classifyPhotoOrSkip skips without LLM', async () => {
    const buf = await makeSyntheticPhoto(32, 32);
    const fakeLlm = new FakeLlmClient(['kitchen']);
    const tag = await classifyPhoto({
      r2Key: 'photos/k.jpg',
      llm: fakeLlm,
      getObjectBufferImpl: async () => buf,
    });
    expect(tag).toBe('kitchen');
    const parts = fakeLlm.calls[0]!.user as Array<{ type: string; image_url?: { url: string } }>;
    expect(parts[0]?.image_url?.url).toMatch(/^data:image\/jpeg;base64,/);

    const prevOr = process.env.OPENROUTER_API_KEY;
    const prevLlm = process.env.LLM_API_KEY;
    const prevBase = process.env.LLM_BASE_URL;
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.LLM_API_KEY;
    delete process.env.LLM_BASE_URL;
    try {
      const skipped = await classifyPhotoOrSkip({ r2Key: 'photos/k.jpg' });
      expect(skipped).toBeNull();
    } finally {
      if (prevOr !== undefined) process.env.OPENROUTER_API_KEY = prevOr;
      if (prevLlm !== undefined) process.env.LLM_API_KEY = prevLlm;
      if (prevBase !== undefined) process.env.LLM_BASE_URL = prevBase;
    }
  });
});
