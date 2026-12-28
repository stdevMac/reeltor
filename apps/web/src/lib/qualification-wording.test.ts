import { getMessages, locales } from '@reeltor/i18n';
import { GENERIC_QUALIFICATION_SCHEMA, QUALIFICATION_SCHEMAS, getQualificationSchema } from '@reeltor/listings';
import { describe, expect, it } from 'vitest';
import { parseQualificationForm, shownWording } from './qualification-wording';

const all = [GENERIC_QUALIFICATION_SCHEMA, ...Object.values(QUALIFICATION_SCHEMAS)].flatMap(
  (schema) => schema.questions,
);

describe('qualification questions in Settings', () => {
  it.each(locales)('has every question in %s', (locale) => {
    const words: Record<string, string> = getMessages(locale).settings.ai.questions;
    for (const { key } of all) expect(words[key], key).toBeTruthy();
  });

  it('shows the agent language and stores the prompt label for untouched text', () => {
    const [question] = getQualificationSchema('BR').questions;
    const shown = shownWording(question!, 'BR', 'pt-BR');
    expect(shown).toMatch(/^Em qual bairro/);
    const form = new FormData();
    form.append('qualificationEnabled', 'bairro');
    form.append('qualificationLabel:bairro', shown);
    form.append('qualificationLabel:quartos', 'Quantas suítes?');
    const saved = parseQualificationForm(form, 'BR', 'pt-BR');
    expect(saved[0]).toEqual(question);
    expect(saved[1]).toEqual({ key: 'quartos', label: 'Quantas suítes?', enabled: false });
    expect(shownWording(saved[1]!, 'BR', 'pt-BR')).toBe('Quantas suítes?');
  });

  it('keeps the questions of a newly chosen country switched on', () => {
    const form = new FormData();
    form.append('qualificationLabel:bairro', 'x');
    expect(parseQualificationForm(form, 'ES', 'en').every((q) => q.enabled)).toBe(true);
  });
});
