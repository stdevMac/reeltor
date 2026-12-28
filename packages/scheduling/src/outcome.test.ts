import { describe, expect, it } from 'vitest';
import { parseOutcomeReply, statusForOutcome, computeNoShowRate, buildOutcomePrompt } from './outcome';

describe('parseOutcomeReply', () => {
  it('reads the numbered options in every market language', () => {
    expect(parseOutcomeReply('1')).toBe('attended');
    expect(parseOutcomeReply(' 2 ')).toBe('no_show');
    expect(parseOutcomeReply('3')).toBe('cancelled_onsite');
  });

  it('reads plain-language answers (en / es-AR voseo / pt-BR)', () => {
    expect(parseOutcomeReply('vino')).toBe('attended');
    expect(parseOutcomeReply('veio')).toBe('attended');
    expect(parseOutcomeReply('no show')).toBe('no_show');
    expect(parseOutcomeReply('no vino')).toBe('no_show');
    expect(parseOutcomeReply('não veio')).toBe('no_show');
  });

  it('returns null for anything else so the reply falls through to the normal command path', () => {
    expect(parseOutcomeReply('please call the owner')).toBeNull();
    expect(parseOutcomeReply('')).toBeNull();
    expect(parseOutcomeReply('4')).toBeNull();
    // A bare "no" is ambiguous (it could answer any prior question) so we do
    // NOT consume it as a no-show.
    for (const bare of ['no', 'yes', 'sí', 'Si', 'sim', 'yeah', 'ok']) {
      expect(parseOutcomeReply(bare)).toBeNull();
    }
  });
});

describe('statusForOutcome', () => {
  it('finally writes the completed status the enum has always carried', () => {
    expect(statusForOutcome('attended')).toBe('completed');
    expect(statusForOutcome('no_show')).toBe('completed');
  });
  it('maps an on-site cancellation to cancelled', () => {
    expect(statusForOutcome('cancelled_onsite')).toBe('cancelled');
  });
});

describe('computeNoShowRate', () => {
  it('is null when there is nothing to divide by', () => {
    expect(computeNoShowRate({ attended: 0, noShow: 0 })).toBeNull();
  });
  it('divides no-shows by every recorded outcome', () => {
    expect(computeNoShowRate({ attended: 3, noShow: 1 })).toBeCloseTo(0.25);
  });
});

describe('buildOutcomePrompt', () => {
  it('lists numbered options in the agent locale with no banned dashes', () => {
    for (const locale of ['en', 'es-AR', 'pt-BR'] as const) {
      const text = buildOutcomePrompt({
        locale,
        when: 'mie 30 jul 15:00',
        label: 'Palermo 1200',
        buyerName: 'Ana',
      });
      expect(text).toContain('1');
      expect(text).toContain('2');
      expect(text).toContain('Palermo 1200');
      expect(text).not.toMatch(/[–—]/);
    }
  });
});
