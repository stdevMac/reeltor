'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export function ConnectButton({
  locale,
  label,
  redirectingLabel,
  connectedLabel,
  errorLabel,
  configLabel,
  rateLimitedLabel,
  contactHref,
  contactSupportLabel,
  variant = 'primary',
}: {
  locale: string;
  label: string;
  redirectingLabel: string;
  /** Shown after a successful direct OSS connect ({ ok: true, mode }). */
  connectedLabel?: string;
  errorLabel: string;
  /** Shown when the server reports an operator misconfig (missing Meta/Evolution settings). */
  configLabel: string;
  rateLimitedLabel: string;
  /** Contact mailto surfaced under the config error. */
  contactHref: string;
  /** Label for the contact link shown beneath configLabel. */
  contactSupportLabel: string;
  /** 'primary' = filled sand; 'secondary' = outlined (used when already connected) */
  variant?: 'primary' | 'secondary';
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [connectedMessage, setConnectedMessage] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<
    'rate_limited' | 'config' | 'generic' | null
  >(null);

  async function onClick() {
    setPending(true);
    setErrorKind(null);
    setConnectedMessage(null);
    try {
      const res = await fetch('/api/whatsapp/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-locale': locale },
        body: '{}',
      });
      if (res.status === 429) {
        setErrorKind('rate_limited');
        setPending(false);
        return;
      }
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        mode?: string;
        url?: string;
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        setErrorKind(json.error === 'config' ? 'config' : 'generic');
        setPending(false);
        return;
      }
      if (json.url) {
        window.location.assign(json.url);
        return;
      }
      if (json.ok) {
        setConnectedMessage(connectedLabel ?? json.message ?? label);
        setPending(false);
        router.refresh();
        return;
      }
      setErrorKind('generic');
      setPending(false);
    } catch {
      setErrorKind('generic');
      setPending(false);
    }
  }

  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={onClick}
        disabled={pending}
        className={
          variant === 'secondary'
            ? 'inline-flex items-center gap-2 rounded-full border border-white/[0.14] bg-white/[0.04] px-5 py-2.5 text-[14px] font-medium text-neutral-300 transition active:scale-[0.98] hover:border-white/[0.22] hover:text-neutral-100 disabled:cursor-not-allowed disabled:opacity-60'
            : 'inline-flex items-center gap-2 rounded-full bg-sand-200 px-5 py-2.5 text-[14px] font-medium text-neutral-950 transition active:scale-[0.98] hover:bg-sand-100 disabled:cursor-not-allowed disabled:opacity-60'
        }
      >
        {pending && (
          <span
            aria-hidden="true"
            className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-neutral-900/30 border-t-neutral-900"
          />
        )}
        {pending ? redirectingLabel : label}
      </button>
      {connectedMessage && (
        <p
          role="status"
          data-testid="whatsapp-connect-success"
          className="rounded-xl border border-emerald-400/30 bg-emerald-500/[0.08] px-3.5 py-2.5 text-[13px] text-emerald-200"
        >
          {connectedMessage}
        </p>
      )}
      {errorKind === 'rate_limited' && (
        <p role="alert" className="text-[13px] text-amber-300">{rateLimitedLabel}</p>
      )}
      {errorKind === 'config' && (
        <div className="space-y-2">
          <p role="alert" className="text-[13px] text-rose-300">{configLabel}</p>
          <a
            href={contactHref}
            className="block font-mono text-[11px] uppercase tracking-[0.16em] text-sand-200 hover:text-sand-100"
          >
            {contactSupportLabel}
          </a>
        </div>
      )}
      {errorKind === 'generic' && (
        <p role="alert" className="text-[13px] text-rose-300">{errorLabel}</p>
      )}
    </div>
  );
}
