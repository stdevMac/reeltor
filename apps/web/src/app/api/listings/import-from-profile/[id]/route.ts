/**
 * Poll target for a bulk profile import. Ownership-checked; an unknown or
 * foreign id reads as status: null. Per-URL rows carry the closed failure
 * taxonomy only, never the raw provider message.
 */
import { isUuid } from '@/lib/uuid';
import { NextResponse } from 'next/server';
import {
  listImportBatchItems,
  loadImportBatch,
  resolveWorkspaceScope,
  workspaceOrgId,
} from '@reeltor/db';
import { ensureUser } from '@/lib/ensure-user';

export const runtime = 'nodejs';

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  let user;
  try {
    user = await ensureUser();
  } catch {
    return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  }

  const { id } = await params;
  if (!isUuid(id)) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  const scope = await resolveWorkspaceScope(user.id);
  const batch = await loadImportBatch(id, user.id, workspaceOrgId(scope));
  if (!batch) {
    return NextResponse.json({ status: null, items: [] });
  }

  return NextResponse.json({
    status: batch.status,
    source: batch.source,
    requestedCount: batch.requestedCount,
    queuedCount: batch.queuedCount,
    skippedCount: batch.skippedCount,
    failureCode: batch.failureCode,
    items: await listImportBatchItems(batch.id),
  });
}
