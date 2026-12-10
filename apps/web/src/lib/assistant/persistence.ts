import { assistantEscalations, db, insertOutbox } from '@reeltor/db';
import type { ToolHandler } from '@reeltor/agent';
import { escapeHtml } from '@/lib/escape-html';

function sanitizeField(v: unknown, max = 500): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t ? t.slice(0, max) : undefined;
}

export function createOpsWriteHandlers(deps: {
  userId: string;
  canEscalate: boolean;
  requestId: string;
}): Record<string, ToolHandler> {
  return {
    create_support_escalation: async (args, env) => {
      if (!deps.canEscalate || !env.permissions?.canEscalate) {
        return {
          summary: 'Support escalation requires write permission.',
          denied: true,
        };
      }
      const issue = sanitizeField(args.issue, 2000);
      if (!issue) return { summary: 'Issue required.', denied: true };
      await db.transaction(async (tx) => {
        await tx
          .insert(assistantEscalations)
          .values({
            id: deps.requestId,
            kind: 'support',
            userId: deps.userId,
            issue: escapeHtml(issue),
            transcriptSummary: sanitizeField(args.transcript_summary, 1000),
            metadata: { locale: env.locale, activeTab: env.activeTab },
          })
          .onConflictDoNothing({ target: assistantEscalations.id });
        await insertOutbox(tx, {
          topic: 'assistant-support-email',
          dedupeKey: `ops-support_${deps.requestId}`,
          payload: {
            escalationId: deps.requestId,
            userId: deps.userId,
            issue,
          },
        });
      });
      return {
        summary: 'Support escalation created.',
        data: { escalationId: deps.requestId },
      };
    },
  };
}
