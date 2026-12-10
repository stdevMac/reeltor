import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { agentCalendarConnections, db } from '@reeltor/db';
import { ensureUser } from '@/lib/ensure-user';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';

export const runtime = 'nodejs';

const Body = z.object({
  readBusyEnabled: z.boolean().optional(),
  writeEventsEnabled: z.boolean().optional(),
  disconnect: z.boolean().optional(),
});

export async function PATCH(req: Request) {
  let user: Awaited<ReturnType<typeof ensureUser>>;
  try {
    user = await ensureUser();
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }

  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid_json' }, { status: 400 });
  }
  const parsed = Body.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: 'invalid_body' }, { status: 400 });
  }

  if (parsed.data.disconnect) {
    await db
      .delete(agentCalendarConnections)
      .where(
        and(
          eq(agentCalendarConnections.userId, user.id),
          eq(agentCalendarConnections.provider, 'google'),
        ),
      );
    return NextResponse.json({ ok: true, connection: null });
  }

  const patch: Record<string, unknown> = { updatedAt: new Date() };
  if (typeof parsed.data.readBusyEnabled === 'boolean') {
    patch.readBusyEnabled = parsed.data.readBusyEnabled;
  }
  if (typeof parsed.data.writeEventsEnabled === 'boolean') {
    patch.writeEventsEnabled = parsed.data.writeEventsEnabled;
  }
  const [row] = await db
    .update(agentCalendarConnections)
    .set(patch)
    .where(
      and(
        eq(agentCalendarConnections.userId, user.id),
        eq(agentCalendarConnections.provider, 'google'),
      ),
    )
    .returning({
      accountEmail: agentCalendarConnections.accountEmail,
      readBusyEnabled: agentCalendarConnections.readBusyEnabled,
      writeEventsEnabled: agentCalendarConnections.writeEventsEnabled,
      lastSyncError: agentCalendarConnections.lastSyncError,
    });
  if (!row) {
    return NextResponse.json({ ok: false, error: 'not_found' }, { status: 404 });
  }
  return NextResponse.json({ ok: true, connection: row });
}
