import type { LeadStage } from '@reeltor/db';

export type ExtractionLocale = 'es' | 'pt' | 'en';

export interface AutoStageInput {
  previousState: 'soft' | 'qualified';
  nextState: 'soft' | 'qualified';
  qualificationReason: string | null;
  locale: ExtractionLocale;
  signals: { budget: boolean; beds: boolean; neighborhood: boolean; timeline: boolean };
}

/**
 * A stage move is never silent. The extractor is asked for a one-sentence
 * justification; when it omits one (older responses, a terse model), we build a
 * deterministic localized sentence from the SIGNALS it did emit, so the
 * timeline entry is always readable in the buyer's market language.
 */
const SIGNAL_WORDS: Record<
  ExtractionLocale,
  Record<keyof AutoStageInput['signals'], string>
> = {
  es: {
    budget: 'presupuesto',
    beds: 'ambientes',
    neighborhood: 'zona',
    timeline: 'plazo',
  },
  pt: {
    budget: 'orcamento',
    beds: 'quartos',
    neighborhood: 'bairro',
    timeline: 'prazo',
  },
  en: {
    budget: 'budget',
    beds: 'bedrooms',
    neighborhood: 'neighborhood',
    timeline: 'timeline',
  },
};
const SENTENCE: Record<ExtractionLocale, (list: string) => string> = {
  es: (list) => `Pasa a contactado: el comprador compartio ${list}.`,
  pt: (list) => `Passa para contatado: o comprador informou ${list}.`,
  en: (list) => `Moving to contacted: the buyer shared ${list}.`,
};

export function autoStageForExtraction(
  input: AutoStageInput,
): { toStage: LeadStage; reason: string } | null {
  if (input.previousState === 'qualified') return null;
  if (input.nextState !== 'qualified') return null;

  const reason = input.qualificationReason?.trim();
  if (reason) return { toStage: 'contacted', reason: reason.slice(0, 500) };

  const words = SIGNAL_WORDS[input.locale];
  const present = (
    Object.keys(input.signals) as (keyof AutoStageInput['signals'])[]
  )
    .filter((k) => input.signals[k])
    .map((k) => words[k]);
  if (present.length === 0) return null;
  return {
    toStage: 'contacted',
    reason: SENTENCE[input.locale](present.join(', ')),
  };
}
