import { z } from 'zod';
import type { AgentKnowledge } from '@reeltor/db';

// AgentKnowledge is the Wave-0 canonical type (string[] — an ordered list of
// short self-contained facts, one per line), owned + exported by @reeltor/db.
const AgentKnowledgeSchema = z.array(z.string().transform((s) => s.trim()));

/** Zod-validate raw agent_profile.agent_knowledge jsonb. Malformed/empty → null
 *  (never throw: this runs on the hot conversation path, mirroring
 *  parseRentalRequirements). Blank facts are dropped. */
export function parseAgentKnowledge(raw: unknown): AgentKnowledge | null {
  if (raw == null) return null;
  const parsed = AgentKnowledgeSchema.safeParse(raw);
  if (!parsed.success) {
    console.warn('[agent-knowledge] malformed config ignored:', parsed.error.message);
    return null;
  }
  const entries = parsed.data.filter((s) => s.length > 0);
  return entries.length > 0 ? entries : null;
}

/** Stable bullet-list block woven into the system prompt. The LLM answers in
 *  the buyer's language; KEEP IN SYNC with packages/evals KB case fixtures. */
export function renderKnowledgeBlock(kb: AgentKnowledge): string {
  return kb.map((f) => `- ${f}`).join('\n');
}
