'use server';

import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { ensureUser } from '@/lib/ensure-user';
import { assertNotViewer } from '@/lib/org-context';
import {
  deleteDemoThreads,
  pauseAllAutoConversations,
  resumeAllPausedConversations,
  setConversationMode,
  type ConversationMode,
} from '@/lib/threads';
import { demoClearedCookieKey } from './_demo-cookie';

export async function setModeAction(
  locale: string,
  conversationId: string,
  mode: ConversationMode,
): Promise<void> {
  const user = await ensureUser();
  // Read-only (role 'viewer') team members cannot change conversation control.
  // Throws ViewerReadOnlyError before any write; no-op for solo/manager/agent.
  await assertNotViewer();
  await setConversationMode(user.id, conversationId, mode);
  revalidatePath(`/${locale}/app/inbox`);
  revalidatePath(`/${locale}/app/inbox/${conversationId}`);
}

// MISS-4: global pause toggle. Flips every auto conversation to paused,
// or every paused conversation back to auto. Manual take-over and
// escalation states are left untouched so the bulk action never undoes
// a human-in-the-loop decision.
export async function pauseAllAction(locale: string): Promise<void> {
  const user = await ensureUser();
  await assertNotViewer();
  await pauseAllAutoConversations(user.id);
  revalidatePath(`/${locale}/app/inbox`);
}

export async function resumeAllAction(locale: string): Promise<void> {
  const user = await ensureUser();
  await assertNotViewer();
  await resumeAllPausedConversations(user.id);
  revalidatePath(`/${locale}/app/inbox`);
}

// D3: one-tap clear of the seeded demo thread. Deletes only is_demo=true rows
// for the caller; messages cascade. Never touches real conversations.
// Sets a long-lived cookie so maybeSeedDemoThread skips re-seeding on the
// next inbox render — without it the seed-on-load would immediately undo the
// clear for any user whose only conversation was the demo thread.
export async function clearDemoThreadAction(locale: string): Promise<void> {
  const user = await ensureUser();
  await assertNotViewer();
  await deleteDemoThreads(user.id);
  // Durable cleared marker: 1-year TTL, same-site lax, httpOnly so JS can't
  // accidentally clear it, path-scoped to /app/inbox to minimize cookie size
  // on other routes.
  const cookieStore = await cookies();
  cookieStore.set(demoClearedCookieKey(user.id), '1', {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 365, // 1 year
  });
  revalidatePath(`/${locale}/app/inbox`);
}
