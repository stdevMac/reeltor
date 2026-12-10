import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  completeInitialSetup,
  getSettings,
  isSettingsLocked,
  needsInitialSetup,
  setSettings,
  SETTINGS_CATALOG_BY_KEY,
  SetupAlreadyCompletedError,
  validatePasswordPolicy,
} from '@reeltor/db';
import { checkRateLimit, clientIpFromHeaders } from '@/lib/rate-limit';
import { ensureSettingsPubSubWired } from '@/lib/instance-config';
import { runPostUserCreated } from '@/lib/post-user-created';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const setupBodySchema = z.object({
  email: z.string().trim().email().max(320),
  password: z.string().min(1).max(1024),
  name: z.string().trim().min(1).max(120).optional(),
  brandName: z.string().trim().min(1).max(120).optional(),
  locale: z.enum(['en', 'es-AR', 'pt-BR']).optional(),
  settings: z.record(z.string(), z.string().nullable()).optional(),
});

/**
 * First-run setup check. Returns 404 immediately once ANY user exists.
 */
export async function GET() {
  const needed = await needsInitialSetup();
  if (!needed) {
    return new NextResponse(null, { status: 404 });
  }

  const defaults = await getSettings([
    'PRODUCT_NAME',
    'APP_URL',
    'REGISTRATION_MODE',
    'STORAGE_DRIVER',
    'VIDEO_ENGINE',
    'EMAIL_PROVIDER',
  ]);

  return NextResponse.json(
    {
      needsSetup: true,
      settingsLocked: isSettingsLocked(),
      defaults: {
        productName: defaults.PRODUCT_NAME ?? 'Realtor',
        appUrl: defaults.APP_URL ?? 'http://localhost:3000',
        registrationMode: defaults.REGISTRATION_MODE ?? 'invite',
        storageDriver: defaults.STORAGE_DRIVER ?? 'local',
        videoEngine: defaults.VIDEO_ENGINE ?? 'slideshow',
        emailProvider: defaults.EMAIL_PROVIDER ?? 'log',
      },
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

/**
 * First-run admin bootstrap. Active ONLY while `SELECT count(*) FROM users === 0`
 * behind `pg_advisory_xact_lock`, returning 404 thereafter.
 */
export async function POST(req: Request) {
  const ip = clientIpFromHeaders(req.headers);
  const rl = await checkRateLimit(`auth:setup:${ip}`, 10, 900);
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error: 'rate_limited',
        message: 'Too many setup attempts. Please wait a few minutes and try again.',
      },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }

  // Fast-path stealth 404 before parsing/hashing when setup is already complete.
  if (!(await needsInitialSetup())) {
    return new NextResponse(null, { status: 404 });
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

  const parsed = setupBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'invalid_input',
        message: 'Please provide a valid admin email address and password.',
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 },
    );
  }

  const { email, password, name, brandName, locale, settings } = parsed.data;
  const policy = validatePasswordPolicy(password);
  if (!policy.ok) {
    return NextResponse.json(
      { error: 'weak_password', code: policy.code, message: policy.message },
      { status: 400 },
    );
  }

  // Validate any initial settings keys against the known catalog before creating the admin.
  let filteredSettings: Record<string, string | null> | null = null;
  if (settings && Object.keys(settings).length > 0) {
    const unknownKeys = Object.keys(settings).filter(
      (k) => !SETTINGS_CATALOG_BY_KEY.has(k),
    );
    if (unknownKeys.length > 0) {
      return NextResponse.json(
        {
          error: 'unknown_setting_keys',
          message: `Unknown setting keys: ${unknownKeys.join(', ')}.`,
          keys: unknownKeys,
        },
        { status: 400 },
      );
    }
    filteredSettings = settings;
  }

  let createdUser;
  try {
    createdUser = await completeInitialSetup({
      email,
      password,
      name: name ?? null,
      brandName: brandName ?? null,
      locale: locale ?? null,
    });
  } catch (err) {
    if (err instanceof SetupAlreadyCompletedError) {
      return new NextResponse(null, { status: 404 });
    }
    throw err;
  }

  let savedSettingKeys: string[] = [];
  if (filteredSettings && !isSettingsLocked()) {
    ensureSettingsPubSubWired();
    savedSettingKeys = await setSettings(filteredSettings, {
      updatedBy: createdUser.id,
    });
  }

  await runPostUserCreated({
    id: createdUser.id,
    email: createdUser.email,
    locale,
    emailVerified: createdUser.emailVerified ?? null,
  });

  return NextResponse.json(
    {
      user: {
        id: createdUser.id,
        email: createdUser.email,
        name: createdUser.name,
        role: createdUser.role,
      },
      savedSettingKeys,
    },
    { status: 201 },
  );
}
