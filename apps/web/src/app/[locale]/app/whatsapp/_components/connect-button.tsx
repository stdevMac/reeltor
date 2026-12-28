'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { APP_BTN_PRIMARY, APP_BTN_SECONDARY } from '@/components/app-chrome';

export function ConnectButton({
  locale,
  label,
  redirectingLabel,
  connectedLabel,
  errorLabel,
  configLabel,
  rateLimitedLabel,
  numberInUseLabel,
  contactHref,
  contactSupportLabel,
  variant = 'primary',
}: {
  locale: string;
  label: string;
  redirectingLabel: string;
  /** Shown when the number works from now on; Evolution still waits for a phone. */
  connectedLabel?: string;
  errorLabel: string;
  /** Shown when the server reports an operator misconfig (missing Meta/Evolution settings). */
  configLabel: string;
  rateLimitedLabel: string;
  /** Another agent on this instance already holds the configured number. */
  numberInUseLabel: string;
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
    'rate_limited' | 'config' | 'number_in_use' | 'generic' | null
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
        setErrorKind(
          json.error === 'config' || json.error === 'number_in_use'
            ? json.error
            : 'generic',
        );
        setPending(false);
        return;
      }
      if (json.url) {
        window.location.assign(json.url);
        return;
      }
      if (json.ok) {
        if (json.mode !== 'evolution') {
          setConnectedMessage(connectedLabel ?? json.message ?? label);
        }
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
          variant === 'secondary' ? APP_BTN_SECONDARY : APP_BTN_PRIMARY
        }
      >
        {pending && (
          <span
            aria-hidden="true"
            className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-neutral-900/30 border-t-neutral-900 motion-reduce:animate-none"
          />
        )}
        {pending ? redirectingLabel : label}
      </button>
      {connectedMessage && (
        <p
          role="status"
          data-testid="whatsapp-connect-success"
          className="rounded-xl border border-emerald-400/30 bg-emerald-500/[0.08] px-3.5 py-2.5 text-sm text-emerald-200"
        >
          {connectedMessage}
        </p>
      )}
      {errorKind === 'rate_limited' && (
        <p role="alert" className="text-sm text-amber-300">{rateLimitedLabel}</p>
      )}
      {errorKind === 'config' && (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-rose-300">{configLabel}</p>
          <a
            href={contactHref}
            className="inline-block text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100"
          >
            {contactSupportLabel}
          </a>
        </div>
      )}
      {errorKind === 'number_in_use' && (
        <p role="alert" className="text-sm text-rose-300">{numberInUseLabel}</p>
      )}
      {errorKind === 'generic' && (
        <p role="alert" className="text-sm text-rose-300">{errorLabel}</p>
      )}
    </div>
  );
}
