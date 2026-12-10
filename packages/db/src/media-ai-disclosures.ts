import { sql } from 'drizzle-orm';
import { db } from './client';
import { mediaAiDisclosures } from './schema';

export type MediaAiSubjectKind = 'listing_photo' | 'video' | 'marketing_post';

export interface MediaAiDisclosureInput {
  userId: string;
  orgId: string | null;
  subjectKind: MediaAiSubjectKind;
  subjectId: string;
  originalR2Key: string | null;
  alteredR2Key: string | null;
  provider: string;
  model: string | null;
  technique: string;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Append the AI-alteration provenance record for one artifact.
 *
 * Call this in the SAME transaction that makes the altered artifact visible, so
 * a rollback drops both. Idempotent on `altered_r2_key`, which is unique per
 * paid attempt, so a job or HTTP retry never double-records.
 */
export async function recordMediaAiDisclosure(
  tx: Tx,
  input: MediaAiDisclosureInput,
): Promise<void> {
  await tx
    .insert(mediaAiDisclosures)
    .values({
      userId: input.userId,
      orgId: input.orgId,
      subjectKind: input.subjectKind,
      subjectId: input.subjectId,
      originalR2Key: input.originalR2Key,
      alteredR2Key: input.alteredR2Key,
      provider: input.provider,
      model: input.model,
      technique: input.technique,
    })
    .onConflictDoNothing({
      target: mediaAiDisclosures.alteredR2Key,
      where: sql`${mediaAiDisclosures.alteredR2Key} IS NOT NULL`,
    });
}
