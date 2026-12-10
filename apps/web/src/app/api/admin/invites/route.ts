import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  createRegistrationInvite,
  deleteRegistrationInvite,
  listRegistrationInvites,
  recordAdminAction,
} from '@reeltor/db';
import { adminGuard } from '@/lib/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const createInviteSchema = z.object({
  email: z.string().trim().email().max(320).optional().nullable(),
  role: z.enum(['member', 'admin']).optional(),
  expiresInHours: z.number().int().min(1).max(24 * 365).nullable().optional(),
});

const uuidSchema = z.string().uuid();

function inviteStatus(invite: {
  usedAt: Date | null;
  expiresAt: Date | null;
}): 'used' | 'expired' | 'pending' {
  if (invite.usedAt) return 'used';
  if (invite.expiresAt && invite.expiresAt <= new Date()) return 'expired';
  return 'pending';
}

export async function GET() {
  const guard = await adminGuard();
  if ('response' in guard) return guard.response;

  const invites = await listRegistrationInvites();
  return NextResponse.json(
    {
      invites: invites.map((inv) => ({
        id: inv.id,
        code: inv.code,
        email: inv.email,
        role: inv.role,
        status: inviteStatus(inv),
        createdBy: inv.createdBy,
        usedBy: inv.usedBy,
        usedAt: inv.usedAt?.toISOString() ?? null,
        expiresAt: inv.expiresAt?.toISOString() ?? null,
        createdAt: inv.createdAt.toISOString(),
      })),
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function POST(req: Request) {
  const guard = await adminGuard();
  if ('response' in guard) return guard.response;

  let body: unknown = {};
  const raw = await req.text().catch(() => '');
  if (raw.trim()) {
    try {
      body = JSON.parse(raw);
    } catch {
      return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
    }
  }

  const parsed = createInviteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'invalid_input', details: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  const invite = await createRegistrationInvite({
    email: parsed.data.email ?? null,
    role: parsed.data.role ?? 'member',
    createdBy: guard.actor.id,
    expiresInHours: parsed.data.expiresInHours,
  });

  await recordAdminAction({
    actorUserId: guard.actor.id,
    actorEmail: guard.actor.email,
    action: 'invite.create',
    targetType: 'registration_invite',
    targetId: invite.id,
    metadata: { email: invite.email, role: invite.role },
  });

  return NextResponse.json(
    {
      invite: {
        id: invite.id,
        code: invite.code,
        email: invite.email,
        role: invite.role,
        status: inviteStatus(invite),
        expiresAt: invite.expiresAt?.toISOString() ?? null,
        createdAt: invite.createdAt.toISOString(),
      },
    },
    { status: 201 },
  );
}

export async function DELETE(req: Request) {
  const guard = await adminGuard();
  if ('response' in guard) return guard.response;

  const url = new URL(req.url);
  let id = url.searchParams.get('id') ?? '';

  if (!id) {
    const raw = await req.text().catch(() => '');
    if (raw.trim()) {
      try {
        const parsed = z.object({ id: z.string() }).safeParse(JSON.parse(raw));
        if (parsed.success) id = parsed.data.id;
      } catch {
        return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
      }
    }
  }

  const idCheck = uuidSchema.safeParse(id);
  if (!idCheck.success) {
    return NextResponse.json({ error: 'invalid_invite_id' }, { status: 400 });
  }

  const deleted = await deleteRegistrationInvite(idCheck.data);
  if (!deleted) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  await recordAdminAction({
    actorUserId: guard.actor.id,
    actorEmail: guard.actor.email,
    action: 'invite.revoke',
    targetType: 'registration_invite',
    targetId: idCheck.data,
  });

  return NextResponse.json({ ok: true, id: idCheck.data });
}
