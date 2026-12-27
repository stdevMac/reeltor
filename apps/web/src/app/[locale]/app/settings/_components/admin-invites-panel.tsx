'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Copy, Check, Plus, Trash } from '@phosphor-icons/react';
import {
  APP_BADGE,
  APP_BTN_PRIMARY,
  APP_BTN_SECONDARY,
  APP_CARD,
  APP_INPUT,
} from '@/components/app-chrome';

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
    <div className={`space-y-4 ${APP_CARD}`}>
      <div>
        <h3 className="font-display text-lg font-medium text-neutral-100">
          {t('adminInvites.title')}
        </h3>
        <p className="mt-1 text-sm text-neutral-400">
          {t('adminInvites.subtitle')}
        </p>
      </div>

      <form method="post" onSubmit={handleCreate} className="flex flex-wrap items-center gap-2.5">
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={t('adminInvites.emailPlaceholder')}
          className={`${APP_INPUT} min-w-[200px] flex-1`}
        />
        <select
          value={role}
          onChange={(e) => setRole(e.target.value as 'member' | 'admin')}
          aria-label={t('adminInvites.roleAria')}
          className={`${APP_INPUT} w-auto`}
        >
          <option value="member">{t('adminInvites.roleMember')}</option>
          <option value="admin">{t('adminInvites.roleAdmin')}</option>
        </select>
        <button
          type="submit"
          disabled={creating}
          className={APP_BTN_PRIMARY}
        >
          <Plus size={14} weight="bold" aria-hidden="true" />
          {creating ? t('adminInvites.creating') : t('adminInvites.createCta')}
        </button>
      </form>

      {error && (
        <p role="alert" className="text-xs text-rose-300">
          {error}
        </p>
      )}

      {loading ? (
        <p className="text-sm text-neutral-500">{t('adminInvites.loading')}</p>
      ) : invites.length === 0 ? (
        <p className="text-sm text-neutral-500">{t('adminInvites.empty')}</p>
      ) : (
        <ul className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.08] bg-surface-elevated">
          {invites.map((inv) => (
            <li
              key={inv.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="font-mono font-medium text-sand-100">{inv.code}</span>
                <span className={APP_BADGE}>
                  {inv.role === 'admin'
                    ? t('adminInvites.roleAdmin')
                    : t('adminInvites.roleMember')}
                </span>
                <span
                  className={`text-xs font-medium ${
                    inv.status === 'pending'
                      ? 'text-emerald-300'
                      : 'text-neutral-500'
                  }`}
                >
                  {statusLabel(inv.status)}
                </span>
                {inv.email && (
                  <span className="text-xs text-neutral-400">{inv.email}</span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {inv.status === 'pending' && (
                  <>
                    <button
                      type="button"
                      onClick={() => copyInviteLink(inv)}
                      className={`${APP_BTN_SECONDARY} min-h-8 px-2.5 py-1 text-xs`}
                    >
                      {copiedId === inv.id ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                      {copiedId === inv.id
                        ? t('adminInvites.copied')
                        : t('adminInvites.copyLink')}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRevoke(inv.id)}
                      aria-label={t('adminInvites.revokeAria')}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-rose-400/25 text-rose-300 transition-colors duration-150 ease-out hover:bg-rose-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400/40"
                    >
                      <Trash size={14} aria-hidden="true" />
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
