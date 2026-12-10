import type { QualificationQuestionOverride } from '@reeltor/db';

/**
 * Hard bound on how many questions and how much text reach the prompt. The
 * per-reply cost model (docs/PRICING.md §5) assumes ~1,800 input tokens; an
 * unbounded agent-authored list would quietly double the blended reply cost.
 */
const MAX_QUESTIONS = 8;
const MAX_LABEL_CHARS = 70;

/**
 * Render an agent's enabled qualification questions as a prompt block.
 * Returns NULL when there is nothing to ask, so the caller can keep the prompt
 * byte-identical to the pre-qualification assembly for unconfigured agents.
 *
 * Labels are English (the LLM answers in the buyer's language) exactly like
 * renderRequisitosBlock — the two blocks are siblings, not competitors: this
 * one is what the AI ASKS, that one is what the AI ANSWERS about rentals.
 */
export function renderQualificationBlock(
  questions: QualificationQuestionOverride[] | null | undefined,
): string | null {
  if (!questions || questions.length === 0) return null;
  const lines = questions
    .filter((entry) => entry.enabled !== false)
    .slice(0, MAX_QUESTIONS)
    .map((entry) => `- ${entry.label.trim().slice(0, MAX_LABEL_CHARS)}`)
    .filter((line) => line.length > 2);
  if (lines.length === 0) return null;
  return [
    'QUALIFICATION QUESTIONS (ask at most one per reply, only when it fits naturally):',
    ...lines,
  ].join('\n');
}
