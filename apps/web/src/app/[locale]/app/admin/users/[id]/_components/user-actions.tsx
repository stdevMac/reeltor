'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { APP_BTN_SECONDARY, APP_INPUT } from '@/components/app-chrome';

async function post(url: string, body: unknown, method = 'POST'): Promise<string | null> {
  try {
    const res = await fetch(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.ok) return null;
    const j = await res.json().catch(() => ({}));
    return j.error ?? `HTTP ${res.status}`;
  } catch {
    // Network failure (fetch rejected). Return a message so `run` clears the
    // busy state instead of leaving the button spinning.
    return 'Network error';
  }
}

const box = APP_INPUT;

export function UserActions({
  userId,
  email,
  locale,
  ownedTeam,
}: {
  userId: string;
  email: string;
  locale: string;
  ownedTeam: { name: string; members: number } | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const base = `/api/admin/users/${userId}`;

  // delete
  const [confirm, setConfirm] = useState('');

  async function run(fn: () => Promise<string | null>, ok: string, afterSuccess?: () => void) {
    setBusy(true);
    setMsg(null);
    let err: string | null;
    try {
      err = await fn();
    } catch {
      err = 'Network error';
    }
    setBusy(false);
    setMsg(err ? `Error: ${err}` : ok);
    if (!err) {
      if (afterSuccess) afterSuccess();
      else router.refresh();
    }
  }

  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-neutral-500">Resend</span>
        {(['welcome', 'create_first_video', 'connect_whatsapp'] as const).map((k) => (
          <button
            key={k}
            type="button"
            className={`${APP_BTN_SECONDARY} min-h-8 px-2.5 py-1 text-xs`}
            disabled={busy}
            onClick={() => run(() => post(`${base}/resend`, { kind: k }), `Sent ${k}`)}
          >
            {k}
          </button>
        ))}
      </div>

      <div className="rounded-xl border border-rose-400/30 bg-rose-500/[0.04] p-3">
        <div className="mb-2 text-xs font-medium text-rose-200">Danger: delete account</div>
        {ownedTeam && ownedTeam.members > 1 && (
          <p className="mb-2 text-xs text-rose-200/80">
            This also deletes the team “{ownedTeam.name}” and the shared listings, leads and
            conversations of all {ownedTeam.members} members.
          </p>
        )}
        <input
          className={box}
          placeholder={`Type: DELETE ${email}`}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
        <button
          type="button"
          className="mt-2 inline-flex min-h-9 items-center justify-center rounded-lg bg-rose-500/90 px-3 py-1.5 text-xs font-medium text-neutral-950 transition-colors duration-150 ease-out hover:bg-rose-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400/50 disabled:cursor-not-allowed disabled:opacity-40"
          disabled={busy || confirm !== `DELETE ${email}`}
          onClick={() =>
            run(
              () => post(base, { confirm }, 'DELETE'),
              'Account deleted',
              () => router.push(`/${locale}/app/admin/users`),
            )
          }
        >
          Delete permanently
        </button>
      </div>

      {msg && <p className="text-xs text-neutral-400">{msg}</p>}
    </div>
  );
}
