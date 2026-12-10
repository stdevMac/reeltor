'use client';

import { useEffect, useState } from 'react';
import { CheckCircle, CircleNotch } from '@phosphor-icons/react';

interface AltchaChallenge {
  algorithm: string;
  challenge: string;
  maxnumber?: number;
  salt: string;
  signature: string;
}

const ALTCHA_LOCALE_COPY = {
  en: {
    verified: 'Verified (ALTCHA)',
    failed: 'Verification failed',
    verifying: 'Verifying browser...',
  },
  'es-AR': {
    verified: 'Verificado (ALTCHA)',
    failed: 'Error de verificación',
    verifying: 'Verificando navegador...',
  },
  'pt-BR': {
    verified: 'Verificado (ALTCHA)',
    failed: 'Falha na verificação',
    verifying: 'Verificando navegador...',
  },
} as const;

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const arr = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < arr.length; i++) {
    hex += arr[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

async function solveAltcha(
  ch: AltchaChallenge,
  signal: AbortSignal,
): Promise<string> {
  const max = typeof ch.maxnumber === 'number' && ch.maxnumber > 0 ? ch.maxnumber : 100_000;
  const started = Date.now();
  for (let n = 0; n <= max; n++) {
    if (signal.aborted) throw new Error('aborted');
    const hash = await sha256Hex(`${ch.salt}${n}`);
    if (hash === ch.challenge) {
      const payload = {
        algorithm: ch.algorithm || 'SHA-256',
        challenge: ch.challenge,
        number: n,
        salt: ch.salt,
        signature: ch.signature,
        took: Date.now() - started,
      };
      return btoa(JSON.stringify(payload));
    }
    // Yield periodically so the UI stays responsive.
    if (n % 500 === 499) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  throw new Error('altcha_no_solution');
}

export function AltchaField({
  challengeUrl = '/api/captcha/challenge',
  locale = 'en',
  labels,
  onToken,
  onError,
  resetNonce = 0,
}: {
  challengeUrl?: string;
  locale?: string;
  labels?: {
    verified?: string;
    failed?: string;
    verifying?: string;
  };
  onToken: (token: string | null) => void;
  onError?: () => void;
  resetNonce?: number;
}) {
  const [status, setStatus] = useState<'solving' | 'solved' | 'error'>('solving');

  const fallbackCopy =
    locale === 'es-AR'
      ? ALTCHA_LOCALE_COPY['es-AR']
      : locale === 'pt-BR'
        ? ALTCHA_LOCALE_COPY['pt-BR']
        : ALTCHA_LOCALE_COPY.en;

  const verifiedText = labels?.verified ?? fallbackCopy.verified;
  const failedText = labels?.failed ?? fallbackCopy.failed;
  const verifyingText = labels?.verifying ?? fallbackCopy.verifying;

  useEffect(() => {
    const controller = new AbortController();
    setStatus('solving');
    onToken(null);

    (async () => {
      try {
        const res = await fetch(challengeUrl, {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const challenge = (await res.json()) as AltchaChallenge;
        const token = await solveAltcha(challenge, controller.signal);
        if (!controller.signal.aborted) {
          setStatus('solved');
          onToken(token);
        }
      } catch {
        if (!controller.signal.aborted) {
          setStatus('error');
          onToken(null);
          onError?.();
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }, [challengeUrl, onToken, onError, resetNonce]);

  return (
    <div
      data-testid="altcha-widget"
      className="inline-flex items-center gap-2 rounded-lg border border-white/[0.08] bg-surface-elevated px-2.5 py-1.5 text-xs text-neutral-300"
    >
      {status === 'solved' ? (
        <>
          <CheckCircle size={14} weight="fill" className="text-emerald-300" />
          <span>{verifiedText}</span>
        </>
      ) : status === 'error' ? (
        <span className="text-rose-300">{failedText}</span>
      ) : (
        <>
          <CircleNotch size={14} className="animate-spin motion-reduce:animate-none text-sand-300" />
          <span>{verifyingText}</span>
        </>
      )}
    </div>
  );
}
