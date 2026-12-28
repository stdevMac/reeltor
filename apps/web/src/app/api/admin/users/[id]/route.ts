import { isUuid } from '@/lib/uuid';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { db, users, recordAdminAction } from '@reeltor/db';
import { adminGuard } from '@/lib/admin';
import { deleteAccount } from '@/lib/account-deletion';
import { checkRateLimit } from '@/lib/rate-limit';

export const runtime = 'nodejs';

const Body = z.object({ confirm: z.string() });

export async function DELETE(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const g = await adminGuard();
  if ('response' in g) return g.response;
  // SEC-07: 30/min on admin account deletes.
  const rl = await checkRateLimit(`admin-delete:${g.actor.id}`, 30, 60);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAfter: rl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }
  const { id } = await ctx.params;
  if (!isUuid(id)) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await req.json());
  } catch (err) {
    return NextResponse.json({ error: 'invalid_body', details: String(err) }, { status: 400 });
  }

  const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, id));
  if (!u) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  if (body.confirm !== `DELETE ${u.email}`) {
    return NextResponse.json({ error: 'confirm_mismatch' }, { status: 400 });
  }

  const result = await deleteAccount(id);
  if (!result.ok) {
    return NextResponse.json({ error: result.reason }, { status: 409 });
  }

  await recordAdminAction({
    actorUserId: g.actor.id,
    actorEmail: g.actor.email,
    action: 'account.delete',
    targetType: 'user',
    targetId: id,
    metadata: { email: u.email },
  });
  return NextResponse.json({ ok: true });
}
