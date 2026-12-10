'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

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

const box = 'rounded-md border border-white/[0.08] bg-white/[0.02] px-2 py-1 text-[13px] text-neutral-100';
const btn = 'rounded-md bg-sand-200 px-3 py-1 text-[12px] font-medium text-neutral-950 disabled:opacity-50';

export function UserActions({
  userId,
  email,
  locale,
}: {
  userId: string;
  email: string;
  locale: string;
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
    <div className="space-y-4 text-[13px]">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-neutral-500">Resend</span>
        {(['welcome', 'create_first_video', 'connect_whatsapp'] as const).map((k) => (
          <button
            key={k}
            className="rounded-md border border-white/[0.08] px-2 py-1 text-[12px] text-neutral-200 disabled:opacity-50"
            disabled={busy}
            onClick={() => run(() => post(`${base}/resend`, { kind: k }), `Sent ${k}`)}
          >
            {k}
          </button>
        ))}
      </div>

      <div className="rounded-md border border-rose-400/30 p-3">
        <div className="mb-2 text-[12px] text-rose-200">Danger: delete account</div>
        <input
          className={`${box} w-full`}
          placeholder={`Type: DELETE ${email}`}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
        <button
          className="mt-2 rounded-md bg-rose-500/80 px-3 py-1 text-[12px] font-medium text-white disabled:opacity-40"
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

      {msg && <p className="text-[12px] text-neutral-400">{msg}</p>}
    </div>
  );
}
