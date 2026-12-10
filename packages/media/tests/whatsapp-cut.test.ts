import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FFMPEG_PATH, FFPROBE_PATH, probeClip } from '../src/assemble';
import {
  WHATSAPP_MAX_BYTES,
  WHATSAPP_MAX_SECONDS,
  WHATSAPP_TARGET_HEIGHT,
  whatsappVideoBitrateKbps,
  renderWhatsAppCut,
} from '../src/whatsapp-cut';

describe('whatsappVideoBitrateKbps', () => {
  it('spends the whole byte budget over the clip duration', () => {
    // 16 MiB at 92% safety over 30s, minus the 96 kbps audio track.
    const kbps = whatsappVideoBitrateKbps(30, WHATSAPP_MAX_BYTES, 96);
    expect(kbps).toBeGreaterThan(3000);
    expect(kbps).toBeLessThan(4200);
  });

  it('never exceeds the visual quality ceiling on a very short clip', () => {
    expect(whatsappVideoBitrateKbps(2, WHATSAPP_MAX_BYTES, 96)).toBe(4500);
  });

  it('never drops below the readability floor on a long clip', () => {
    expect(whatsappVideoBitrateKbps(600, WHATSAPP_MAX_BYTES, 96)).toBe(400);
  });
});

describe('renderWhatsAppCut', () => {
  let source: string;
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'reeltor-wa-'));
    source = join(dir, 'source.mp4');
    execFileSync(FFMPEG_PATH, [
      '-nostdin',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=1920x1080:rate=30:duration=45',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=45',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      source,
    ]);
  }, 120_000);

  it(
    'produces a 720p cut under 30s and under 16MB',
    async () => {
      const out = join(dir, 'wa.mp4');
      const result = await renderWhatsAppCut(source, out);
      const size = (await stat(result.path)).size;
      expect(size).toBeLessThanOrEqual(WHATSAPP_MAX_BYTES);
      expect(result.bytes).toBe(size);
      const probe = await probeClip(result.path);
      expect(probe.durationSeconds).toBeLessThanOrEqual(
        WHATSAPP_MAX_SECONDS + 0.5,
      );
      expect(probe.height).toBe(WHATSAPP_TARGET_HEIGHT);
    },
    180_000,
  );

  it(
    'skips AI-generated metadata when generative=false ($0 Ken-Burns slideshow)',
    async () => {
      const out = join(dir, 'wa-slideshow.mp4');
      await renderWhatsAppCut(source, out, { maxSeconds: 3, generative: false });
      const raw = execFileSync(
        FFPROBE_PATH,
        ['-v', 'quiet', '-show_format', '-of', 'json', out],
        { encoding: 'utf8' },
      );
      const parsed = JSON.parse(raw) as { format?: { tags?: Record<string, string> } };
      const comment = parsed.format?.tags?.comment ?? parsed.format?.tags?.COMMENT ?? '';
      expect(comment).toBe('Listing video (Realtor)');
      expect(comment).not.toContain('AI-generated');
    },
    60_000,
  );
});
