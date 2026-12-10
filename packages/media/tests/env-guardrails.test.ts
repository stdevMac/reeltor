import { describe, it, expect } from 'vitest';
import { assertR2PublicBaseUrlForProduction } from '@reeltor/storage-notify/env';
import {
  assertVeoGuardrails,
  ALLOWED_VIDEO_MODELS,
  ALLOWED_VEO_MODELS,
} from '../src/env';

// L41: VEO_MODEL was a documented cost guardrail (runbook says it must be
// veo-3.1-fast-generate-preview) but had NO allowlist — only OPENROUTER_VIDEO_MODEL
// and VEO_DURATION_SECONDS were enforced, so VEO_MODEL was a silent no-op knob.
// An operator who "verifies VEO_MODEL" per the runbook got false assurance.
// assertVeoGuardrails now enforces all three so the documented guardrail is real.
const base = {
  OPENROUTER_VIDEO_MODEL: 'google/veo-3.1-fast',
  VEO_DURATION_SECONDS: 6,
  VEO_MODEL: 'veo-3.1-fast-generate-preview',
};

describe('assertVeoGuardrails (L41)', () => {
  it('accepts the cost-controlled defaults', () => {
    expect(() => assertVeoGuardrails(base)).not.toThrow();
  });

  it('rejects the standard (expensive) OpenRouter video model', () => {
    expect(() =>
      assertVeoGuardrails({ ...base, OPENROUTER_VIDEO_MODEL: 'google/veo-3.1' }),
    ).toThrow(/OPENROUTER_VIDEO_MODEL/);
  });

  it('rejects a disallowed duration', () => {
    expect(() => assertVeoGuardrails({ ...base, VEO_DURATION_SECONDS: 5 })).toThrow(
      /VEO_DURATION_SECONDS/,
    );
  });

  it('rejects a VEO_MODEL outside the cost-controlled allowlist', () => {
    // Previously this silently passed (VEO_MODEL was never checked). The
    // standard non-preview Veo tier must be refused.
    expect(() =>
      assertVeoGuardrails({ ...base, VEO_MODEL: 'veo-3.1-generate-preview' }),
    ).toThrow(/VEO_MODEL/);
  });

  it('accepts every model on the VEO_MODEL allowlist', () => {
    for (const m of ALLOWED_VEO_MODELS) {
      expect(() => assertVeoGuardrails({ ...base, VEO_MODEL: m })).not.toThrow();
    }
  });

  it('exposes the OpenRouter video-model allowlist (fast/lite only)', () => {
    expect(ALLOWED_VIDEO_MODELS).toContain('google/veo-3.1-fast');
    expect(ALLOWED_VIDEO_MODELS).toContain('google/veo-3.1-lite');
    expect(ALLOWED_VIDEO_MODELS).not.toContain('google/veo-3.1');
  });
});

describe('assertR2PublicBaseUrlForProduction', () => {
  it('accepts a public http(s) media URL in production', () => {
    expect(() =>
      assertR2PublicBaseUrlForProduction({
        NODE_ENV: 'production',
        R2_PUBLIC_BASE_URL: 'https://media.reeltor.test',
      }),
    ).not.toThrow();
  });

  it('allows unset R2_PUBLIC_BASE_URL in production (local / same-origin proxy default)', () => {
    expect(() =>
      assertR2PublicBaseUrlForProduction({
        NODE_ENV: 'production',
        R2_PUBLIC_BASE_URL: undefined,
      }),
    ).not.toThrow();
  });

  it('rejects localhost public media URLs in production', () => {
    expect(() =>
      assertR2PublicBaseUrlForProduction({
        NODE_ENV: 'production',
        R2_PUBLIC_BASE_URL: 'http://localhost:3000',
      }),
    ).toThrow(/R2_PUBLIC_BASE_URL/);
  });

  it('rejects non-http public media URLs in production', () => {
    expect(() =>
      assertR2PublicBaseUrlForProduction({
        NODE_ENV: 'production',
        R2_PUBLIC_BASE_URL: 's3://reeltor',
      }),
    ).toThrow(/R2_PUBLIC_BASE_URL/);
  });

  it('does not require R2_PUBLIC_BASE_URL outside production', () => {
    expect(() =>
      assertR2PublicBaseUrlForProduction({
        NODE_ENV: 'test',
        R2_PUBLIC_BASE_URL: undefined,
      }),
    ).not.toThrow();
  });
});
