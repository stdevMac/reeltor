import { describe, it, expect } from 'vitest';
import { sanitizeVideoError } from '../src/sanitize-video-error';

describe('sanitizeVideoError', () => {
  it('maps 429 / quota / rate-limit errors to "capacity"', () => {
    expect(sanitizeVideoError('429 Too Many Requests')).toBe('capacity');
    expect(sanitizeVideoError('quota exceeded for model veo-3.1')).toBe('capacity');
    expect(sanitizeVideoError('rate limit hit, retry after 60s')).toBe('capacity');
    expect(sanitizeVideoError('rateLimit exceeded')).toBe('capacity');
  });

  it('maps upload / R2 / S3 / PUT errors to "upload"', () => {
    expect(sanitizeVideoError('R2 PUT failed with status 500')).toBe('upload');
    expect(sanitizeVideoError('upload to storage failed')).toBe('upload');
    expect(sanitizeVideoError('S3 PutObject error')).toBe('upload');
    expect(sanitizeVideoError('PUT request to R2 returned 403')).toBe('upload');
  });

  it('maps ffmpeg / assemble / encode errors to "assemble"', () => {
    expect(sanitizeVideoError('ffmpeg exited with code 1')).toBe('assemble');
    expect(sanitizeVideoError('assemble step failed')).toBe('assemble');
    expect(sanitizeVideoError('encode error: invalid stream')).toBe('assemble');
    expect(sanitizeVideoError('mux: unexpected EOF')).toBe('assemble');
  });

  it('maps timeout / ETIMEDOUT / ECONNRESET to "timeout"', () => {
    expect(sanitizeVideoError('connect ETIMEDOUT 142.250.80.14')).toBe('timeout');
    expect(sanitizeVideoError('ECONNRESET during clip generation')).toBe('timeout');
    expect(sanitizeVideoError('request timeout after 120s')).toBe('timeout');
  });

  it('does not mistake words that merely contain a keyword', () => {
    expect(sanitizeVideoError('Invalid input data')).toBe('unknown');
    expect(sanitizeVideoError('render timed out')).toBe('timeout');
    expect(sanitizeVideoError('job 14290 crashed')).toBe('unknown');
  });

  it('returns "unknown" for unrecognized errors', () => {
    expect(sanitizeVideoError('something weird happened')).toBe('unknown');
    expect(sanitizeVideoError('null pointer exception in step 3')).toBe('unknown');
    expect(sanitizeVideoError('')).toBe('unknown');
  });
});
