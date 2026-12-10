import { describe, expect, it } from 'vitest';
import en from '@reeltor/i18n/messages/en.json' with { type: 'json' };
import es from '@reeltor/i18n/messages/es-AR.json' with { type: 'json' };
import pt from '@reeltor/i18n/messages/pt-BR.json' with { type: 'json' };
import { LEAD_STAGES } from '@reeltor/db';

describe('lead stage labels', () => {
  it('every stage has a label in every locale', () => {
    for (const messages of [en, es, pt]) {
      const stages = (messages as unknown as { leads: { stage: Record<string, string> } }).leads.stage;
      for (const stage of LEAD_STAGES) {
        expect(typeof stages[stage]).toBe('string');
        expect(stages[stage]!.length).toBeGreaterThan(0);
      }
    }
  });

  it('no stage label leaks a raw enum key or an English word into es-AR / pt-BR', () => {
    for (const messages of [es, pt]) {
      const stages = (messages as unknown as { leads: { stage: Record<string, string> } }).leads.stage;
      for (const stage of LEAD_STAGES) {
        expect(stages[stage]).not.toBe(stage);
        expect(stages[stage]!.toLowerCase()).not.toContain('viewing');
      }
    }
  });
});
