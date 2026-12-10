import { describe, expect, it } from 'vitest';
import {
  escalationPreviewText,
  extractEscalationAsk,
  isVoicePlaceholderBody,
} from './inbox-format';

describe('extractEscalationAsk', () => {
  it('pulls the quoted buyer question out of the raw runner escalation string', () => {
    const raw =
      '[Realtor · 04:05] (unknown) (puerto-madero · +971521703229) asked: > ' +
      '"cuantos pisos tiene" What should I tell them? [#POQ] ' +
      'https://example.com/en/app/inbox/abc';
    expect(extractEscalationAsk(raw)).toBe('cuantos pisos tiene');
  });

  it('falls back to a trimmed 160-char slice when there is no quoted ask', () => {
    const raw = 'Buyer needs a callback about the Recoleta unit';
    expect(extractEscalationAsk(raw)).toBe(raw);
  });

  it('never returns the internal [#POQ] token or the command-channel URL', () => {
    const raw =
      'asked: > "is parking included?" What should I tell them? [#POQ] https://x.y/z';
    const out = extractEscalationAsk(raw);
    expect(out).toBe('is parking included?');
    expect(out).not.toMatch(/#POQ|https?:/);
  });

  it('handles empty input', () => {
    expect(extractEscalationAsk('')).toBe('');
    expect(extractEscalationAsk('   ')).toBe('');
  });

  it('A3: extractEscalationAsk yields a voice placeholder for audio escalations (caller renders chip)', () => {
    const body = `[Realtor · 04:18] C asked:\n> "Audio attached (a.ogg) [Size: 4.3 KB | Type: audio/opus] URL: https://app.kapso.ai/x/a.ogg"`;
    const ask = extractEscalationAsk(body);
    expect(isVoicePlaceholderBody(ask)).toBe(true);
  });

  it('strips the runner "> " continuation markers from a multi-line ask', () => {
    // The runner only closes the quote on the LAST line and prefixes every
    // continuation line with "> ". The captured block therefore carries those
    // markers and embedded newlines — neither should leak into the preview.
    const raw =
      '[Realtor · 14:32] Priya (puerto-madero · +971521703229) asked:\n' +
      '> "do the expenses include heating,\n' +
      '> and is the unit available from June\n' +
      '> with a 12-month lease?"\n' +
      'What should I tell them? [#POQ] https://x.y/z';
    const out = extractEscalationAsk(raw);
    expect(out).toBe(
      'do the expenses include heating, and is the unit available from June with a 12-month lease?',
    );
    expect(out).not.toMatch(/>\s/);
    expect(out).not.toMatch(/\n/);
    expect(out).not.toMatch(/#POQ|https?:/);
  });
});

describe('escalationPreviewText (inbox conversation-list preview)', () => {
  // The full command-channel summary the runner persists as an escalation_out
  // bodyText: a "[Realtor · …] … asked:" header, the buyer's quoted ask, an
  // internal "[#token]", and a raw deep link. The list preview must surface
  // ONLY the quoted ask — none of the plumbing the detail view already hides.
  const RAW =
    '[Realtor · 14:32] Priya (puerto-madero · +971521703229) asked:\n' +
    '> "is parking included?"\n' +
    'What should I tell them? [#POQ]\n' +
    'https://example.com/en/app/inbox/abc';

  it('surfaces only the quoted ask — no token, URL, or [Realtor ·] header', () => {
    const out = escalationPreviewText(RAW, 'Voice message');
    expect(out).toBe('is parking included?');
    expect(out).not.toMatch(/#POQ/);
    expect(out).not.toMatch(/https?:/);
    expect(out).not.toMatch(/\[Realtor ·/);
  });

  it('returns the voice label for a voice-note escalation, not the raw blob', () => {
    const raw =
      '[Realtor · 04:18] C asked:\n' +
      '> "Audio attached (a.ogg) [Size: 4.3 KB | Type: audio/opus] URL: https://app.kapso.ai/x/a.ogg"';
    const out = escalationPreviewText(raw, 'Voice message');
    expect(out).toBe('Voice message');
    expect(out).not.toMatch(/app\.kapso\.ai/);
  });

  it('handles null / empty preview safely', () => {
    expect(escalationPreviewText(null, 'Voice message')).toBe('');
    expect(escalationPreviewText('', 'Voice message')).toBe('');
  });
});

describe('isVoicePlaceholderBody', () => {
  it('detects the Kapso "Audio attached (...)" placeholder', () => {
    expect(
      isVoicePlaceholderBody(
        'Audio attached (audio_cc0409e0ed1.ogg) [Size: 4.3 KB | Type: audio/opus]',
      ),
    ).toBe(true);
  });

  it('detects the synthetic [audio] / [audio message] placeholders', () => {
    expect(isVoicePlaceholderBody('[audio]')).toBe(true);
    expect(isVoicePlaceholderBody('[audio message]')).toBe(true);
    expect(isVoicePlaceholderBody('  [AUDIO MESSAGE]  ')).toBe(true);
  });

  it('leaves real text bodies untouched', () => {
    expect(isVoicePlaceholderBody('hola, sigue disponible?')).toBe(false);
    expect(isVoicePlaceholderBody(null)).toBe(false);
    expect(isVoicePlaceholderBody('')).toBe(false);
  });
});
