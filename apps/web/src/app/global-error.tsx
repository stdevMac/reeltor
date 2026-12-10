'use client';

import * as Sentry from '@sentry/nextjs';
import { useEffect } from 'react';

// global-error replaces the root layout when it crashes, so next-intl and
// useParams() are unavailable here. Same static per-locale copy pattern as
// src/app/[locale]/error.tsx. The locale comes from the URL's first path
// segment; global-error only renders client-side, so window is available.

const COPY: Record<
  string,
  { label: string; title: string; body: string; retry: string; home: string }
> = {
  en: {
    label: 'Error',
    title: 'Something went wrong',
    body: 'An unexpected error occurred. You can try again or go back to the home page.',
    retry: 'Try again',
    home: 'Go home',
  },
  'es-AR': {
    label: 'Error',
    title: 'Algo salió mal',
    body: 'Ocurrió un error inesperado. Podés reintentar o volver al inicio.',
    retry: 'Reintentar',
    home: 'Ir al inicio',
  },
  'pt-BR': {
    label: 'Erro',
    title: 'Algo deu errado',
    body: 'Ocorreu um erro inesperado. Você pode tentar de novo ou voltar ao início.',
    retry: 'Tentar de novo',
    home: 'Ir ao início',
  },
};

function detectLocale(): string {
  if (typeof window === 'undefined') return 'en';
  const seg = window.location.pathname.split('/')[1] ?? '';
  return seg in COPY ? seg : 'en';
}

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  const locale = detectLocale();
  const c = COPY[locale] ?? COPY.en;

  return (
    <html lang={locale}>
      <body style={{ margin: 0, backgroundColor: '#0a0a0a', color: '#e5e5e5', fontFamily: 'system-ui, sans-serif' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '100dvh', padding: '1.5rem', textAlign: 'center' }}>
          <p style={{ fontSize: '11px', fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.1em', color: '#a3a3a3' }}>
            {c.label}
          </p>
          <h1 style={{ marginTop: '12px', fontSize: '28px', fontWeight: 600, letterSpacing: '-0.02em' }}>
            {c.title}
          </h1>
          <p style={{ marginTop: '16px', maxWidth: '48ch', fontSize: '14.5px', lineHeight: 1.6, color: '#a3a3a3' }}>
            {c.body}
          </p>
          <div style={{ marginTop: '32px', display: 'flex', gap: '12px' }}>
            <button
              onClick={reset}
              style={{ minHeight: '44px', display: 'inline-flex', alignItems: 'center', padding: '10px 20px', borderRadius: '9999px', border: 'none', backgroundColor: '#d4c5a9', color: '#0a0a0a', fontSize: '14px', fontWeight: 500, cursor: 'pointer' }}
            >
              {c.retry}
            </button>
            <a
              href={`/${locale}`}
              style={{ minHeight: '44px', display: 'inline-flex', alignItems: 'center', padding: '10px 20px', borderRadius: '9999px', border: '1px solid rgba(255,255,255,0.1)', backgroundColor: 'transparent', color: '#d4d4d4', fontSize: '14px', fontWeight: 500, textDecoration: 'none' }}
            >
              {c.home}
            </a>
          </div>
        </div>
      </body>
    </html>
  );
}
