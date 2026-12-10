'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Copy, Check, Plus, Trash } from '@phosphor-icons/react';

interface InviteRow {
  id: string;
  code: string;
  email: string | null;
  role: 'member' | 'admin';
  status: 'pending' | 'used' | 'expired';
  expiresAt: string | null;
  createdAt: string;
}

export function AdminInvitesPanel({ locale }: { locale: string }) {
  const t = useTranslations('settings');
  const [invites, setInvites] = useState<InviteRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');
  const [creating, setCreating] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/invites', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as { invites: InviteRow[] };
        setInvites(data.invites ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setCreating(true);
    try {
      const res = await fetch('/api/admin/invites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim() || null,
          role,
          expiresInHours: 168,
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
        setError(data.message || data.error || t('adminInvites.createError'));
      } else {
        setEmail('');
        await load();
      }
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke(id: string) {
    const res = await fetch(`/api/admin/invites?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      setInvites((prev) => prev.filter((i) => i.id !== id));
    }
  }

  function copyInviteLink(inv: InviteRow) {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const link = `${origin}/${locale}/register?invite=${encodeURIComponent(inv.code)}`;
    void navigator.clipboard?.writeText(link).then(() => {
      setCopiedId(inv.id);
      setTimeout(() => setCopiedId((cur) => (cur === inv.id ? null : cur)), 2000);
    });
  }

  function statusLabel(status: InviteRow['status']): string {
    if (status === 'pending') return t('adminInvites.statusPending');
    if (status === 'used') return t('adminInvites.statusUsed');
    return t('adminInvites.statusExpired');
  }

  return (
    <div className="space-y-4 rounded-2xl border border-white/[0.08] bg-white/[0.02] p-5">
      <div>
        <h3 className="font-display text-[17px] font-medium text-neutral-100">
          {t('adminInvites.title')}
        </h3>
        <p className="mt-1 text-[13px] text-neutral-400">
          {t('adminInvites.subtitle')}
        </p>
      </div>

      <form onSubmit={handleCreate} className="flex flex-wrap items-center gap-2.5">
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={t('adminInvites.emailPlaceholder')}
          className="min-w-[200px] flex-1 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-[13.5px] text-neutral-100 placeholder:text-neutral-500 outline-none focus:border-sand-300/50"
        />
        <select
          value={role}
          onChange={(e) => setRole(e.target.value as 'member' | 'admin')}
          aria-label={t('adminInvites.roleAria')}
          className="rounded-lg border border-white/10 bg-canvas px-3 py-2 text-[13.5px] text-neutral-100"
        >
          <option value="member">{t('adminInvites.roleMember')}</option>
          <option value="admin">{t('adminInvites.roleAdmin')}</option>
        </select>
        <button
          type="submit"
          disabled={creating}
          className="inline-flex items-center gap-1.5 rounded-full bg-sand-200 px-4 py-2 text-[13px] font-medium text-neutral-950 transition hover:bg-sand-100 disabled:opacity-50"
        >
          <Plus size={14} weight="bold" />
          {creating ? t('adminInvites.creating') : t('adminInvites.createCta')}
        </button>
      </form>

      {error && (
        <p role="alert" className="text-[12.5px] text-rose-300">
          {error}
        </p>
      )}

      {loading ? (
        <p className="text-[13px] text-neutral-500">{t('adminInvites.loading')}</p>
      ) : invites.length === 0 ? (
        <p className="text-[13px] text-neutral-500">{t('adminInvites.empty')}</p>
      ) : (
        <ul className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.06]">
          {invites.map((inv) => (
            <li
              key={inv.id}
              className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-[13px]"
            >
              <div className="min-w-0">
                <span className="font-mono font-medium text-sand-100">{inv.code}</span>
                <span className="ml-2 rounded-full border border-white/10 px-2 py-0.5 font-mono text-[10px] uppercase text-neutral-400">
                  {inv.role === 'admin'
                    ? t('adminInvites.roleAdmin')
                    : t('adminInvites.roleMember')}
                </span>
                <span
                  className={`ml-2 font-mono text-[10.5px] uppercase ${
                    inv.status === 'pending'
                      ? 'text-emerald-300'
                      : 'text-neutral-500'
                  }`}
                >
                  {statusLabel(inv.status)}
                </span>
                {inv.email && (
                  <span className="ml-2 text-[12px] text-neutral-400">{inv.email}</span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {inv.status === 'pending' && (
                  <>
                    <button
                      type="button"
                      onClick={() => copyInviteLink(inv)}
                      className="inline-flex items-center gap-1 rounded-full border border-white/10 px-2.5 py-1 text-[12px] text-neutral-300 hover:border-sand-300/40 hover:text-sand-100"
                    >
                      {copiedId === inv.id ? <Check size={13} /> : <Copy size={13} />}
                      {copiedId === inv.id
                        ? t('adminInvites.copied')
                        : t('adminInvites.copyLink')}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRevoke(inv.id)}
                      aria-label={t('adminInvites.revokeAria')}
                      className="inline-flex items-center rounded-full border border-rose-400/20 p-1.5 text-rose-300 hover:bg-rose-500/10"
                    >
                      <Trash size={14} />
                    </button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
