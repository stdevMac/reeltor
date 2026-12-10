import { desc, eq } from 'drizzle-orm';
import { db } from './client';
import {
  leadEvents,
  type LeadEventKind,
  type LeadEventRow,
  type LeadEventSource,
} from './schema';

type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface RecordLeadEventInput {
  leadId: string;
  kind: LeadEventKind;
  /** Null / omitted for AI and sweep authorship. */
  actorUserId?: string | null;
  source?: LeadEventSource;
  body?: string | null;
  data?: Record<string, unknown>;
  /** Pass a transaction so the event commits with the change it describes. */
  executor?: Executor;
}

/** Max stored length of a timeline body. Long pastes are truncated, never rejected. */
export const LEAD_EVENT_BODY_MAX = 4000;

export async function recordLeadEvent(
  input: RecordLeadEventInput,
): Promise<void> {
  const executor = input.executor ?? db;
  await executor.insert(leadEvents).values({
    leadId: input.leadId,
    actorUserId: input.actorUserId ?? null,
    kind: input.kind,
    source: input.source ?? (input.actorUserId ? 'agent' : 'system'),
    body: input.body ? input.body.slice(0, LEAD_EVENT_BODY_MAX) : null,
    data: input.data ?? {},
  });
}

/** Newest-first timeline for one lead. Caller must already own the lead. */
export async function listLeadEvents(
  leadId: string,
  limit = 50,
): Promise<LeadEventRow[]> {
  return db
    .select()
    .from(leadEvents)
    .where(eq(leadEvents.leadId, leadId))
    .orderBy(desc(leadEvents.createdAt), desc(leadEvents.id))
    .limit(limit);
}
