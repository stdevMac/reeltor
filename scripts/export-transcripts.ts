/**
 * Export buyer conversations as PII-redacted JSONL for eval error-analysis.
 *
 * Usage:
 *   DATABASE_URL=postgres://… pnpm export-transcripts > packages/evals/raw/transcripts.jsonl
 *
 * Output: one JSON object per conversation:
 *   { conversationId, locale, listingTitle, turns: [{ who, text, aiMeta? }] }
 *
 * Names/phones/emails are redacted BEFORE anything is written. The raw/ dir is
 * gitignored regardless — only hand-curated cases derived from this file are
 * ever committed.
 */
import { asc, eq } from 'drizzle-orm';
import { conversations, db, listings, messages } from '../packages/db/src';
import { createRedactor } from '../tools/evals/src/redact';
import { safeAiMeta } from '../tools/evals/src/export-helpers';

async function main(): Promise<void> {
  const convs = await db.select().from(conversations);
  for (const conv of convs) {
    const rows = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conv.id))
      .orderBy(asc(messages.createdAt));
    if (rows.length === 0) continue;

    // Use the (public, coarse) neighborhood as the listing label — NOT
    // addressFull, which is the exact street address (PII the redactor does not
    // and cannot scrub). Neighborhood is enough context for error-analysis.
    const [listing] = conv.listingId
      ? await db
          .select({ title: listings.neighborhood })
          .from(listings)
          .where(eq(listings.id, conv.listingId))
          .limit(1)
      : [undefined];

    const redactor = createRedactor({
      names: conv.buyerName ? [conv.buyerName] : [],
    });

    const turns = rows
      .filter((m) => m.bodyText)
      .map((m) => {
        const meta = m.aiMeta as Record<string, unknown> | null;
        // For voice notes the engine writes bodyText='[audio message]' (a
        // placeholder) and stashes the real transcribed words in
        // aiMeta.transcript. Prefer the transcript (redacted) as the turn
        // text — it's the substance; safeAiMeta then strips it from aiMeta.
        const transcript = meta?.transcript;
        const rawText =
          typeof transcript === 'string' && transcript.length > 0 ? transcript : m.bodyText!;
        const aiMeta = safeAiMeta(meta, redactor);
        return {
          who:
            m.direction === 'in'
              ? 'buyer'
              : m.direction === 'out'
                ? ((meta as { source?: string } | null)?.source === 'ai_assist'
                    ? 'ai'
                    : 'agent')
                : m.direction, // escalation_out / agent_reply_in / system kept verbatim for analysis
          text: redactor.redact(rawText),
          ...(aiMeta ? { aiMeta } : {}),
        };
      });

    process.stdout.write(
      `${JSON.stringify({
        conversationId: conv.id,
        locale: conv.buyerLocale,
        listingTitle: listing?.title ? redactor.redact(listing.title) : null,
        turns,
      })}\n`,
    );
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
