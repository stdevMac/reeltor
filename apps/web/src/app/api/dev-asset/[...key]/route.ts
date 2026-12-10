// Dev-only asset route that mirrors R2 presignDownload URLs when R2 is
// unconfigured. Reads files from <saas-root>/.local-r2/<key> and streams
// them with the right content-type. Returns 404 outside dev/test.

import { NextResponse } from 'next/server';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export const runtime = 'nodejs';

const ALLOWED = process.env.NODE_ENV !== 'production';

function contentTypeFor(key: string): string {
  const k = key.toLowerCase();
  if (k.endsWith('.png')) return 'image/png';
  if (k.endsWith('.jpg') || k.endsWith('.jpeg')) return 'image/jpeg';
  if (k.endsWith('.webp')) return 'image/webp';
  if (k.endsWith('.mp4')) return 'video/mp4';
  if (k.endsWith('.mov')) return 'video/quicktime';
  if (k.endsWith('.webm')) return 'video/webm';
  return 'application/octet-stream';
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ key: string[] }> },
) {
  if (!ALLOWED) return new NextResponse('not found', { status: 404 });
  const { key } = await params;
  const rel = key.map(decodeURIComponent).join('/');
  // Prevent path traversal — strip leading slashes and any '..' segments.
  const safe = rel.replace(/^\/+/, '').split('/').filter((p) => p && p !== '..').join('/');
  // saas/.local-r2 lives 4 levels above this file:
  // apps/web/src/app/api/dev-asset/[...key]/route.ts → apps/web/src/app/api → apps/web/src → apps/web → saas
  const SAAS_ROOT = resolve(process.cwd(), '..', '..');
  const path = resolve(SAAS_ROOT, '.local-r2', safe);
  try {
    const buf = await readFile(path);
    return new NextResponse(buf, {
      headers: {
        'Content-Type': contentTypeFor(safe),
        'Cache-Control': 'public, max-age=600',
      },
    });
  } catch {
    return new NextResponse('not found', { status: 404 });
  }
}
