import { NextResponse } from 'next/server';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import {
  consumeRegistrationInvite,
  db,
  findUsableInvitation,
  hashPassword,
  needsInitialSetup,
  RegistrationInviteError,
  users,
  validatePasswordPolicy,
} from '@reeltor/db';
import { checkRateLimit, clientIpFromHeaders } from '@/lib/rate-limit';
import { getRegistrationMode } from '@/lib/instance-config';
import { runPostUserCreated } from '@/lib/post-user-created';

export const runtime = 'nodejs';

const registerBodySchema = z.object({
  email: z.string().trim().email().max(320),
  password: z.string().min(1).max(1024),
  name: z.string().trim().min(1).max(120).optional(),
  inviteCode: z.string().trim().min(1).max(128).optional(),
  /** Token of a team join link. Stands in for an invite code. */
  teamInvite: z.string().trim().min(1).max(128).optional(),
  locale: z.enum(['en', 'es-AR', 'pt-BR']).optional(),
});

class EmailAlreadyRegisteredError extends Error {
  constructor() {
    super('An account with this email already exists.');
    this.name = 'EmailAlreadyRegisteredError';
  }
}

export async function POST(req: Request) {
  const ip = clientIpFromHeaders(req.headers);
  const rl = await checkRateLimit(`auth:register:${ip}`, 10, 900);
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error: 'rate_limited',
        message: 'Too many registration attempts. Please wait a few minutes and try again.',
      },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: 'invalid_json', message: 'Request body must be valid JSON.' },
      { status: 400 },
    );
  }

  const parsed = registerBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'invalid_input',
        message: 'Please provide a valid email address and password.',
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 },
    );
  }

  const mode = await getRegistrationMode();
  if (mode === 'closed') {
    return NextResponse.json(
      { error: 'registration_closed', message: 'Registration is currently closed.' },
      { status: 403 },
    );
  }

  const { password, name, inviteCode, teamInvite, locale } = parsed.data;
  const email = parsed.data.email.trim().toLowerCase();

  // A team manager already vouched for this address by sending a join link, so
  // the invitee needs no second code. Only the invited email may use it, and it
  // never grants the admin role.
  const invitedToTeam =
    !inviteCode && teamInvite
      ? (await findUsableInvitation(teamInvite))?.email === email
      : false;

  if (mode === 'invite' && !inviteCode && !invitedToTeam) {
    return NextResponse.json(
      {
        error: 'invite_required',
        message: 'A valid invite code is required to register.',
      },
      { status: 403 },
    );
  }

  // The first user row closes /setup for good, so a member registering before
  // the operator would leave the instance without an admin. An invite (created
  // from the CLI) can still grant the admin role.
  if (!inviteCode && (await needsInitialSetup())) {
    return NextResponse.json(
      {
        error: 'setup_required',
        message: 'This instance has not been set up yet.',
      },
      { status: 409 },
    );
  }

  const policy = validatePasswordPolicy(password);
  if (!policy.ok) {
    return NextResponse.json(
      { error: 'weak_password', code: policy.code, message: policy.message },
      { status: 400 },
    );
  }

  const passwordHash = await hashPassword(password);

  let createdUser: { id: string; email: string; name: string | null; role: 'admin' | 'member' };
  try {
    createdUser = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      if (existing) {
        // Without a valid invite the caller must not learn which emails have an
        // account. The throw below rolls the consumption back.
        if (mode === 'invite' && !invitedToTeam) {
          await consumeRegistrationInvite(
            { code: inviteCode ?? '', email, userId: existing.id },
            tx,
          );
        }
        throw new EmailAlreadyRegisteredError();
      }

      const now = new Date();
      // Insert first with member role (upgraded if invite grants admin), keeping
      // emailVerified=null so an unverified credentials registration can NEVER
      // pre-claim and hijack a victim's Google OAuth login.
      const [inserted] = await tx
        .insert(users)
        .values({
          email,
          name: name ?? null,
          locale: locale ?? null,
          role: 'member',
          emailVerified: null,
          passwordHash,
          passwordUpdatedAt: now,
          sessionVersion: 1,
        })
        .returning({
          id: users.id,
          email: users.email,
          name: users.name,
          role: users.role,
        });

      if (!inserted) {
        throw new Error('Failed to create user');
      }

      if (!invitedToTeam && (mode === 'invite' || inviteCode)) {
        const consumed = await consumeRegistrationInvite(
          {
            code: inviteCode ?? '',
            email,
            userId: inserted.id,
          },
          tx,
        );
        if (consumed.role === 'admin') {
          await tx
            .update(users)
            .set({ role: 'admin' })
            .where(eq(users.id, inserted.id));
          return { ...inserted, role: 'admin' as const };
        }
      }

      return inserted;
    });
  } catch (err) {
    if (err instanceof EmailAlreadyRegisteredError) {
      return NextResponse.json(
        {
          error: 'email_already_registered',
          message: 'An account with this email address already exists.',
        },
        { status: 409 },
      );
    }
    if (err instanceof RegistrationInviteError) {
      return NextResponse.json(
        { error: err.code, message: err.message },
        { status: 403 },
      );
    }
    // Handle unique email constraint race cleanly.
    const pgCode = (err as { code?: string; cause?: { code?: string } })?.code ??
      (err as { cause?: { code?: string } })?.cause?.code;
    if (pgCode === '23505') {
      return NextResponse.json(
        {
          error: 'email_already_registered',
          message: 'An account with this email address already exists.',
        },
        { status: 409 },
      );
    }
    throw err;
  }

  // SECURITY: emailVerified is explicitly null for unverified credentials signup
  // so runPostUserCreated never auto-accepts pending team invitations.
  await runPostUserCreated({
    id: createdUser.id,
    email: createdUser.email,
    locale,
    emailVerified: null,
  });

  return NextResponse.json(
    {
      user: {
        id: createdUser.id,
        email: createdUser.email,
        name: createdUser.name,
        role: createdUser.role,
      },
    },
    { status: 201 },
  );
}
