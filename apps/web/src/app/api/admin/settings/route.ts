import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  isSettingsLocked,
  listSettingsForAdmin,
  recordAdminAction,
  setSettings,
  SETTINGS_CATALOG_BY_KEY,
  SettingsLockedError,
} from '@reeltor/db';
import { adminGuard } from '@/lib/admin';
import { ensureSettingsPubSubWired } from '@/lib/instance-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const patchSettingsSchema = z.object({
  settings: z.record(z.string(), z.string().nullable()),
});

/**
 * List all instance settings with secret values masked. Admin-only.
 */
export async function GET() {
  const guard = await adminGuard();
  if ('response' in guard) return guard.response;

  ensureSettingsPubSubWired();
  const settings = await listSettingsForAdmin();
  return NextResponse.json(
    {
      locked: isSettingsLocked(),
      settings,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

/**
 * Update encrypted instance settings and broadcast Redis cache invalidation.
 * Admin-only; rejected with 403 when SETTINGS_LOCK_ENV=true.
 */
export async function PATCH(req: Request) {
  const guard = await adminGuard();
  if ('response' in guard) return guard.response;

  if (isSettingsLocked()) {
    return NextResponse.json(
      {
        error: 'settings_locked_by_env',
        message: 'Instance settings are read-only while SETTINGS_LOCK_ENV=true.',
      },
      { status: 403 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }

  const parsed = patchSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'invalid_input', details: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  const unknownKeys = Object.keys(parsed.data.settings).filter(
    (key) => !SETTINGS_CATALOG_BY_KEY.has(key),
  );
  if (unknownKeys.length > 0) {
    return NextResponse.json(
      { error: 'unknown_setting_keys', keys: unknownKeys },
      { status: 400 },
    );
  }

  ensureSettingsPubSubWired();
  let updatedKeys: string[];
  try {
    updatedKeys = await setSettings(parsed.data.settings, {
      updatedBy: guard.actor.id,
    });
  } catch (err) {
    if (err instanceof SettingsLockedError) {
      return NextResponse.json({ error: 'settings_locked_by_env' }, { status: 403 });
    }
    throw err;
  }

  if (updatedKeys.length > 0) {
    // Audit ONLY key names, never secret values.
    // Note: setSettings() already published invalidation via the wired Redis publisher.
    await recordAdminAction({
      actorUserId: guard.actor.id,
      actorEmail: guard.actor.email,
      action: 'settings.update',
      targetType: 'instance_settings',
      metadata: { updatedKeys },
    });
  }

  const settings = await listSettingsForAdmin();
  return NextResponse.json({
    ok: true,
    updatedKeys,
    locked: false,
    settings,
  });
}
