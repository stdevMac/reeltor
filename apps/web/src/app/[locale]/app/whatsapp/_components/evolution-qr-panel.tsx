'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import QRCode from 'qrcode';
import { Warning } from '@phosphor-icons/react';
import { APP_CARD } from '@/components/app-chrome';

export function EvolutionQrPanel({
  locale,
  initialPaired,
}: {
  locale: string;
  initialPaired: boolean;
}) {
  const router = useRouter();
  const t = useTranslations('whatsapp');
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [statusKey, setStatusKey] = useState<'connected' | 'waiting' | 'scan' | 'reconnecting'>(
    initialPaired ? 'connected' : 'waiting',
  );
  const [paired, setPaired] = useState(initialPaired);

  useEffect(() => {
    // Also while a phone is linked: Reconnect may find out that it is not.
    if (typeof EventSource === 'undefined') return;
    const es = new EventSource('/api/whatsapp/status');

    // Sent first: the phone may have been scanned while this page was loading.
    es.addEventListener('status', (evt) => {
      try {
        const now = JSON.parse((evt as MessageEvent).data) as { paired: boolean };
        setPaired(now.paired);
        if (now.paired !== initialPaired) router.refresh();
      } catch {
        // ignore malformed event
      }
    });

    es.addEventListener('qr', (evt) => {
      try {
        const parsed = JSON.parse((evt as MessageEvent).data) as { qr?: string; code?: string };
        const raw = parsed.qr ?? parsed.code;
        if (!raw) return;
        setPaired(false);
        if (raw.startsWith('data:image/')) {
          setQrDataUrl(raw);
          setStatusKey('scan');
        } else {
          void QRCode.toDataURL(raw, { width: 240, margin: 2 }).then((url) => {
            setQrDataUrl(url);
            setStatusKey('scan');
          });
        }
      } catch {
        // ignore malformed event
      }
    });

    es.addEventListener('connected', () => {
      setPaired(true);
      setQrDataUrl(null);
      setStatusKey('connected');
      router.refresh();
    });

    es.addEventListener('disconnected', () => {
      setPaired(false);
      setQrDataUrl(null);
      setStatusKey('waiting');
      router.refresh();
    });

    // The browser reconnects by itself; the next QR code replaces this one.
    es.addEventListener('open', () => {
      setQrDataUrl(null);
      setStatusKey('waiting');
    });

    es.addEventListener('error', () => {
      setStatusKey('reconnecting');
    });

    return () => {
      es.close();
    };
  }, [router, initialPaired]);

  const statusText =
    statusKey === 'connected'
      ? t('evolution.statusConnected')
      : statusKey === 'scan'
        ? t('evolution.statusScan')
        : statusKey === 'reconnecting'
          ? t('evolution.statusReconnecting')
          : t('evolution.statusWaiting');

  return (
    <div className="mt-6 space-y-4">
      <div
        role="alert"
        data-testid="evolution-tos-warning"
        className="flex items-start gap-3 rounded-2xl border border-amber-400/40 bg-amber-500/10 p-4 text-sm leading-relaxed text-amber-100"
      >
        <Warning size={20} weight="fill" className="mt-0.5 shrink-0 text-amber-300" aria-hidden="true" />
        <div>
          <p className="font-semibold text-amber-50">
            {t('channels.evolutionTosTitle')}
          </p>
          <p className="mt-1 text-amber-100/90">
            {t('channels.evolutionTosWarning')}{' '}
            <Link
              href={`/${locale}/app/settings?tab=integrations`}
              className="font-medium text-sand-200 underline underline-offset-2 hover:text-sand-100"
            >
              {t('channels.openIntegrationsLink')}
            </Link>
          </p>
        </div>
      </div>

      {!paired && (
        <div className={`${APP_CARD} p-5`}>
          <p className="text-sm font-medium text-neutral-200">{statusText}</p>
          {qrDataUrl ? (
            <div className="mt-4 inline-block rounded-xl bg-white p-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={qrDataUrl} alt={t('evolution.qrAlt')} className="h-56 w-56" />
            </div>
          ) : (
            <p className="mt-2 text-xs text-neutral-400">
              {t('evolution.startProfileHint')}{' '}
              <code className="font-mono text-sand-200">--profile whatsapp-qr</code>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
