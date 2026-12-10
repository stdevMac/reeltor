import { NextResponse } from 'next/server';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { db, users, validateBrandName } from '@reeltor/db';
import { ensureUser } from '@/lib/ensure-user';
import { handleApiError } from '@/lib/api';
import { isOwnUploadKey } from '@/lib/r2-key-guard';
import { checkUploadedObjectSize } from '@/lib/upload-object-size';
import { assertNotViewer } from '@/lib/org-context';
import { toPublicMeUser } from '@/lib/me-api-payload';

export const runtime = 'nodejs';

const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };

// brandName: structural shape only. Length, controls, surrogates, and NFC are
// enforced by validateBrandName (canonical server contract) — not z.string().max
// which measures UTF-16 units and would accept controls / reject valid emoji.
const Body = z.object({
  brandName: z.string().nullable().optional(),
  brandLogoR2Key: z.string().max(300).nullable().optional(),
});

export async function GET() {
  try {
    const user = await ensureUser();
    return NextResponse.json({ user: toPublicMeUser(user) }, NO_STORE);
  } catch (err) {
    return handleApiError(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const user = await ensureUser();
    await assertNotViewer();
    let body: z.infer<typeof Body>;
    try {
      body = Body.parse(await req.json());
    } catch {
      // Stable client code only — never echo raw Zod / parser diagnostics.
      return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
    }
    // Validate that brandLogoR2Key is namespaced to the current user's
    // upload directory. Without this, a user could reference another user's
    // R2 asset by submitting an arbitrary key. Shared guard (no '..' traversal,
    // single trailing segment) — see lib/r2-key-guard.ts (H2/H4/H10).
    if (body.brandLogoR2Key && !isOwnUploadKey(user.id, body.brandLogoR2Key)) {
      return NextResponse.json({ error: 'invalid_key' }, { status: 400 });
    }
    if (body.brandLogoR2Key) {
      const sizeCheck = await checkUploadedObjectSize(body.brandLogoR2Key);
      if (!sizeCheck.ok) {
        return NextResponse.json(
          sizeCheck.error === 'file_too_large'
            ? {
                error: sizeCheck.error,
                maxBytes: sizeCheck.maxBytes,
                gotBytes: sizeCheck.gotBytes,
              }
            : { error: sizeCheck.error },
          { status: sizeCheck.status },
        );
      }
    }

    // undefined = leave unchanged; null / empty / whitespace = clear (null);
    // non-empty goes through the same validateBrandName contract as org brand.
    const nextBrandName =
      body.brandName === undefined
        ? user.brandName
        : validateBrandName(body.brandName);

    await db
      .update(users)
      .set({
        brandName: nextBrandName,
        brandLogoR2Key:
          body.brandLogoR2Key === undefined
            ? user.brandLogoR2Key
            : body.brandLogoR2Key,
      })
      .where(eq(users.id, user.id));
    return NextResponse.json({ ok: true });
  } catch (err) {
    return handleApiError(err);
  }
}
