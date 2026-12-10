import { NextResponse } from 'next/server';
import {
  clearKapsoWebhookSecret,
  markWaDisconnected,
} from '@reeltor/db';
import { withAuth } from '@/lib/api';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { waPublisher } from '@/lib/wa-control';

export const runtime = 'nodejs';

/**
 * POST /api/whatsapp/disconnect
 *
 * Disconnects the agent's WhatsApp session cleanly (Meta Cloud or Evolution),
 * clears stored session secrets, marks the session disconnected in Postgres,
 * and signals the worker messaging module to close the active transport.
 */
export const POST = withAuth(async (user) => {
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    throw err;
  }

  await clearKapsoWebhookSecret(user.id);
  await markWaDisconnected(user.id, 'manual_disconnect');
  await waPublisher.publishCommand(user.id, { kind: 'disconnect' });

  return NextResponse.json({ accepted: true }, { status: 202 });
});
