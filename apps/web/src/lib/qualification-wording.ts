import { defaultLocale, getMessages, isLocale } from '@reeltor/i18n';
import { getQualificationSchema, type MarketCode } from '@reeltor/listings';
import type { QualificationQuestionOverride } from '@reeltor/db';

function builtInWording(key: string, locale: string): string | undefined {
  const words: Record<string, string> = getMessages(
    isLocale(locale) ? locale : defaultLocale,
  ).settings.ai.questions;
  return words[key];
}

/**
 * How Settings shows a question: in the agent's own words, else in their
 * language. The registry's English label is what the model reads.
 */
export function shownWording(
  question: { key: string; label: string },
  market: MarketCode | null,
  locale: string,
): string {
  const builtIn = getQualificationSchema(market).questions.find(
    (def) => def.key === question.key,
  );
  return question.label === builtIn?.label 
    ? (builtInWording(question.key, locale) ?? question.label)
    : question.label;
}

/**
 * Reads the questions back. The full list is stored, so an unticked box is a
 * real `false`. A question the form did not show, as after a change of country,
 * starts as that country has it.
 */
export function parseQualificationForm(
  formData: FormData,
  market: MarketCode | null,
  locale: string,
): QualificationQuestionOverride[] {
  const enabled = new Set(formData.getAll('qualificationEnabled').map(String));
  return getQualificationSchema(market).questions.map((def) => {
    const posted = formData.get(`qualificationLabel:${def.key}`);
    if (posted === null) return def;
    const words = String(posted).trim();
    return {
      key: def.key,
      label: words && words !== builtInWording(def.key, locale) ? words.slice(0, 160) : def.label,
      enabled: enabled.has(def.key),
    };
  });
}
