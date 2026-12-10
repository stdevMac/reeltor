import { NextResponse } from 'next/server';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import {
  POST as handleInboxReply,
  __setBeforeManualIntentForTests,
} from '@/app/api/inbox/reply/route';

export const runtime = 'nodejs';
export { __setBeforeManualIntentForTests };

/**
 * POST /api/whatsapp/send
 *
 * Delegates to the unified `POST /api/inbox/reply` handler supporting
 * `web`, `telegram`, and `whatsapp` conversations.
 */
export async function POST(request: Request) {
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    throw err;
  }
  return handleInboxReply(request);
}
