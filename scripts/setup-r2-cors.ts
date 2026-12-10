/**
 * One-off operator script: install the CORS policy on the R2 media bucket so
 * the browser can upload listing photos directly to R2.
 *
 * WHY THIS EXISTS (the bug it fixes):
 *   Photo upload (the "Subir"/drag-drop control on /app/listings/new and the
 *   MediaManager on a listing) works like this:
 *     1. browser POSTs /api/upload-url  → server returns a presigned R2 PUT URL
 *     2. browser PUTs the file DIRECTLY to that R2 URL (cross-origin)
 *   Step 2 is a cross-origin request with a non-safelisted method (PUT) and a
 *   non-safelisted Content-Type (image/jpeg), so the browser fires a CORS
 *   preflight (OPTIONS) first. Cloudflare R2 only answers that preflight with
 *   the Access-Control-Allow-* headers when the BUCKET has a CORS policy that
 *   allows the app origin. With no policy, the preflight returns 403 with no
 *   CORS headers, the browser blocks the PUT, and the uploader shows a generic
 *   "upload failed" — i.e. "no me deja subir las fotos". Server-side puts
 *   (worker photo download, seeds) are unaffected because they are NOT browsers
 *   and never preflight, which is why imports could store photos while manual
 *   upload could not.
 *
 *   This is a bucket-level setting that lives in Cloudflare, NOT in the app
 *   code or in env, so it has to be (re)applied whenever the bucket is created.
 *   This script makes that reproducible.
 *
 * IMPORTANT — TOKEN SCOPE:
 *   PutBucketCors is a BUCKET-ADMIN operation. The R2 token the app/worker/
 *   deploy use (R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY in the prod env) is
 *   typically scoped "Object Read & Write" — enough to presign + PUT objects,
 *   but it returns 403 AccessDenied for PutBucketCors / GetBucketCors. Run this
 *   script with an ADMIN-scoped R2 token (Cloudflare dashboard → R2 → Manage R2
 *   API Tokens → "Admin Read & Write"), e.g. by exporting R2_ACCESS_KEY_ID /
 *   R2_SECRET_ACCESS_KEY to the admin token for this one run. If you'd rather
 *   not mint an admin token, set the same policy by hand in the dashboard:
 *   R2 → <bucket> → Settings → CORS Policy → Edit (paste the JSON this script
 *   prints in dry-run).
 *
 * ALLOWED ORIGINS:
 *   Defaults to R2_CORS_ORIGINS (comma-separated) if set, else PUBLIC_URL, else
 *   http://localhost:3000. Pass extra origins via R2_CORS_ORIGINS, e.g.
 *   R2_CORS_ORIGINS="https://example.com,http://localhost:3000".
 *
 * RUN (from saas/ root):
 *   set -a; source .env.r2prod; set +a            # bucket + endpoint
 *   export R2_ACCESS_KEY_ID=<admin-token-id>      # admin-scoped, overrides object token
 *   export R2_SECRET_ACCESS_KEY=<admin-token-secret>
 *   # dry run — prints current + proposed policy, writes nothing:
 *   pnpm -F @reeltor/db exec tsx ../../scripts/setup-r2-cors.ts
 *   # apply:
 *   pnpm -F @reeltor/db exec tsx ../../scripts/setup-r2-cors.ts --apply
 *
 * SAFETY:
 *   - Dry-run by default. Pass --apply to actually write the policy.
 *   - PutBucketCors REPLACES the bucket's CORS rules wholesale (it is not
 *     additive). The single rule below is all this app needs; if you maintain
 *     other rules out of band, merge them into ORIGINS/the rule before --apply.
 *   - Idempotent: re-running with the same origins is a no-op in effect.
 */

import {
  S3Client,
  PutBucketCorsCommand,
  GetBucketCorsCommand,
  type CORSRule,
} from '@aws-sdk/client-s3';

const APPLY = process.argv.includes('--apply');

function requiredEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`✗ missing required env ${name}`);
    process.exit(1);
  }
  return v;
}

function allowedOrigins(): string[] {
  const raw =
    process.env.R2_CORS_ORIGINS ??
    process.env.PUBLIC_URL ??
    'http://localhost:3000';
  const origins = raw
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (origins.length === 0) {
    console.error('✗ no allowed origins resolved (set R2_CORS_ORIGINS)');
    process.exit(1);
  }
  return origins;
}

function client(): S3Client {
  const endpoint =
    process.env.R2_ENDPOINT ??
    `https://${requiredEnv('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`;
  return new S3Client({
    region: 'auto',
    endpoint,
    credentials: {
      accessKeyId: requiredEnv('R2_ACCESS_KEY_ID'),
      secretAccessKey: requiredEnv('R2_SECRET_ACCESS_KEY'),
    },
    forcePathStyle: !!process.env.R2_ENDPOINT,
  });
}

async function main(): Promise<void> {
  const bucket = requiredEnv('R2_BUCKET');
  const origins = allowedOrigins();
  const s3 = client();

  const rule: CORSRule = {
    // Browser uploads (PUT) + any direct browser reads (GET/HEAD) for assets
    // not fronted by R2_PUBLIC_BASE_URL.
    AllowedOrigins: origins,
    AllowedMethods: ['GET', 'PUT', 'HEAD'],
    AllowedHeaders: ['*'],
    ExposeHeaders: ['ETag'],
    MaxAgeSeconds: 3600,
  };

  console.log(`bucket:  ${bucket}`);
  console.log(`origins: ${origins.join(', ')}`);
  console.log('');

  // Show the current policy so the operator can see what they're replacing.
  try {
    const current = await s3.send(new GetBucketCorsCommand({ Bucket: bucket }));
    console.log('current CORS policy:');
    console.log(JSON.stringify(current.CORSRules ?? [], null, 2));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/AccessDenied|Forbidden|403/.test(msg)) {
      console.log(
        'current CORS policy: <unreadable — token is not bucket-admin scoped>',
      );
      console.log(
        '  → this token cannot set CORS either. Re-run with an admin R2 token.',
      );
    } else if (/NoSuchCORSConfiguration|404/.test(msg)) {
      console.log('current CORS policy: <none set>');
    } else {
      console.log(`current CORS policy: <error reading: ${msg}>`);
    }
  }

  console.log('');
  console.log('proposed CORS policy:');
  console.log(JSON.stringify([rule], null, 2));
  console.log('');

  if (!APPLY) {
    console.log('DRY RUN — nothing written. Re-run with --apply to install.');
    return;
  }

  await s3.send(
    new PutBucketCorsCommand({
      Bucket: bucket,
      CORSConfiguration: { CORSRules: [rule] },
    }),
  );
  console.log('✓ CORS policy applied.');

  // Verify by reading it back.
  try {
    const after = await s3.send(new GetBucketCorsCommand({ Bucket: bucket }));
    console.log('verified — bucket now reports:');
    console.log(JSON.stringify(after.CORSRules ?? [], null, 2));
  } catch {
    console.log('(applied; readback skipped — token lacks GetBucketCors)');
  }
}

main().catch((err) => {
  console.error('✗ failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
