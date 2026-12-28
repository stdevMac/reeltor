import { isUuid } from '@/lib/uuid';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { db, users, recordAdminAction } from '@reeltor/db';
import {
  notifyWelcome,
  notifyConnectWhatsapp,
  notifyCreateFirstVideo,
} from '@reeltor/storage-notify/notify';
import { adminGuard } from '@/lib/admin';
import { env } from '@/env';

export const runtime = 'nodejs';

const Body = z.object({
  kind: z.enum(['welcome', 'create_first_video', 'connect_whatsapp']),
});

// welcome is transactional; the other two are promotional (respect opt-out).
const PROMOTIONAL = new Set(['create_first_video', 'connect_whatsapp']);

export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const g = await adminGuard();
  if ('response' in g) return g.response;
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

  const [u] = await db
    .select({
      id: users.id,
      email: users.email,
      locale: users.locale,
      marketingOptOutAt: users.marketingOptOutAt,
    })
    .from(users)
    .where(eq(users.id, id));
  if (!u?.email) return NextResponse.json({ error: 'no_email' }, { status: 404 });

  if (PROMOTIONAL.has(body.kind) && u.marketingOptOutAt != null) {
    return NextResponse.json({ error: 'opted_out' }, { status: 409 });
  }

  const appUrl = env.APP_URL;

  // M19: notify* RETURNS { sent, skipped? } and THROWS on a Resend API error.
  // A send can no-op (Resend unconfigured, or a promotional nudge suppressed by
  // the CAN-SPAM postal-address gate). We must NOT report a false success or
  // write a misleading audit entry — surface a 502 with the reason instead, and
  // only record the success entry when the email actually went out.
  let result: { sent: boolean; skipped?: string } = { sent: false };
  try {
    switch (body.kind) {
      case 'welcome':
        result = await notifyWelcome({ to: u.email, locale: u.locale ?? undefined, appUrl });
        break;
      case 'create_first_video':
        result = await notifyCreateFirstVideo({ to: u.email, userId: u.id, locale: u.locale, appUrl });
        break;
      case 'connect_whatsapp':
        result = await notifyConnectWhatsapp({ to: u.email, userId: u.id, locale: u.locale, appUrl });
        break;
    }
  } catch (err) {
    console.error('[admin/resend] notify threw for', id, body.kind, err);
    return NextResponse.json({ error: 'send_failed' }, { status: 502 });
  }

  if (!result.sent) {
    // The send was a no-op — don't claim success or log an audit entry.
    return NextResponse.json(
      { error: 'not_sent', reason: result.skipped ?? 'unknown' },
      { status: 502 },
    );
  }

  await recordAdminAction({
    actorUserId: g.actor.id,
    actorEmail: g.actor.email,
    action: 'email.resend',
    targetType: 'user',
    targetId: id,
    metadata: { kind: body.kind },
  });
  return NextResponse.json({ ok: true });
}
