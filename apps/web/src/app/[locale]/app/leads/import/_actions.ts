'use server';

import { revalidatePath } from 'next/cache';
import {
  AssignedRecordCollisionError,
  recordLeadEvent,
  resolveWorkspaceScope,
} from '@reeltor/db';
import { ensureUser } from '@/lib/ensure-user';
import { assertNotViewer } from '@/lib/org-context';
import { getAgentProfileByUserId } from '@reeltor/listings';
import { decodeImportFile, parseLeadImport } from '@/lib/lead-import-parse';
import { marketFromLocale } from '@/lib/market-inference';
import { upsertLead } from '@/lib/leads';

export interface ImportLeadsResult {
  ok: true;
  created: number;
  mergedIntoExisting: number;
  skipped: number;
  skipReasons: Record<string, number>;
}

export type ImportLeadsOutcome =
  | ImportLeadsResult
  | { ok: false; error: 'missing_file' | 'file_too_large' };

const MAX_BYTES = 1_000_000;

/**
 * Import a CSV or vCard file into the lead bank. One collision never aborts
 * the batch; each row is independent.
 */
export async function importLeadsAction(
  locale: string,
  formData: FormData,
): Promise<ImportLeadsOutcome> {
  const user = await ensureUser();
  await assertNotViewer();
  await resolveWorkspaceScope(user.id);

  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) {
    return { ok: false, error: 'missing_file' };
  }
  if (file.size > MAX_BYTES) {
    return { ok: false, error: 'file_too_large' };
  }

  const [text, profile] = await Promise.all([
    file.arrayBuffer().then(decodeImportFile),
    getAgentProfileByUserId(user.id),
  ]);
  const mime = file.type || file.name || 'text/csv';
  const parsed = parseLeadImport(
    text,
    mime,
    profile?.market ?? marketFromLocale(locale),
  );

  let created = 0;
  let mergedIntoExisting = 0;
  const skipReasons: Record<string, number> = {};

  for (const s of parsed.skipped) {
    skipReasons[s.reason] = (skipReasons[s.reason] ?? 0) + 1;
  }

  for (const contact of parsed.contacts) {
    const digits = contact.phoneE164.replace(/\D/g, '');
    const buyerJid = `${digits}@s.whatsapp.net`;
    try {
      const lead = await upsertLead({
        userId: user.id,
        conversationId: null,
        buyerJid,
        preferences: {
          source: 'import',
          phone: contact.phoneE164,
          name: contact.name?.trim().slice(0, 120) || undefined,
          agentNotes: contact.notes?.slice(0, 4000) || undefined,
        },
        state: 'soft',
      });
      // Fresh insert vs merge into existing: lastUpdated vs created within 2s.
      const isNew =
        Math.abs(lead.createdAt.getTime() - lead.lastUpdatedAt.getTime()) <
        2000;
      if (isNew) {
        created += 1;
        await recordLeadEvent({
          leadId: lead.id,
          kind: 'import',
          actorUserId: user.id,
          source: 'agent',
          data: { phone: contact.phoneE164, name: contact.name },
        });
      } else {
        mergedIntoExisting += 1;
        await recordLeadEvent({
          leadId: lead.id,
          kind: 'import',
          actorUserId: user.id,
          source: 'agent',
          data: {
            phone: contact.phoneE164,
            name: contact.name,
            updatedExisting: true,
          },
        });
      }
    } catch (err) {
      if (err instanceof AssignedRecordCollisionError) {
        skipReasons.collision = (skipReasons.collision ?? 0) + 1;
        continue;
      }
      skipReasons.error = (skipReasons.error ?? 0) + 1;
    }
  }

  revalidatePath(`/${locale}/app/leads`);
  return {
    ok: true,
    created,
    mergedIntoExisting,
    skipped: Object.values(skipReasons).reduce((a, b) => a + b, 0),
    skipReasons,
  };
}
