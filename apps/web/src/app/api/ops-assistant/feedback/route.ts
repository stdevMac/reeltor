import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import { db, opsAssistantFeedback, opsAssistantMessages } from '@reeltor/db';
import { withAuth } from '@/lib/api';

export const POST = withAuth(async (user, req: NextRequest) => {
  const parsed = z
    .object({
      messageId: z.string().uuid(),
      rating: z.union([z.literal(1), z.literal(-1)]),
    })
    .safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'bad_request' }, { status: 400 });
  }

  const [msg] = await db
    .select({ id: opsAssistantMessages.id })
    .from(opsAssistantMessages)
    .where(
      and(
        eq(opsAssistantMessages.id, parsed.data.messageId),
        eq(opsAssistantMessages.userId, user.id),
      ),
    )
    .limit(1);
  if (!msg) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  await db
    .insert(opsAssistantFeedback)
    .values({
      messageId: parsed.data.messageId,
      userId: user.id,
      rating: parsed.data.rating,
    })
    .onConflictDoUpdate({
      target: [opsAssistantFeedback.messageId, opsAssistantFeedback.userId],
      set: { rating: parsed.data.rating },
    });

  return NextResponse.json({ ok: true });
});
