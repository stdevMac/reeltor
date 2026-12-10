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
      <body style={{ margin: 0, backgroundColor: '#0C0B0A', color: '#F5F0E8', fontFamily: 'system-ui, sans-serif' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '100dvh', padding: '1.5rem', textAlign: 'center' }}>
          <p style={{ fontSize: '12px', fontWeight: 500, color: '#E7CC8B' }}>
            {c.label}
          </p>
          <h1 style={{ marginTop: '12px', fontSize: '30px', fontWeight: 600, letterSpacing: '-0.02em', color: '#F5F0E8' }}>
            {c.title}
          </h1>
          <p style={{ marginTop: '16px', maxWidth: '48ch', fontSize: '14px', lineHeight: 1.6, color: '#A3A3A3' }}>
            {c.body}
          </p>
          <div style={{ marginTop: '32px', display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '12px' }}>
            <button
              type="button"
              onClick={reset}
              style={{ minHeight: '44px', display: 'inline-flex', alignItems: 'center', padding: '10px 20px', borderRadius: '8px', border: 'none', backgroundColor: '#E7CC8B', color: '#0C0B0A', fontSize: '14px', fontWeight: 500, cursor: 'pointer' }}
            >
              {c.retry}
            </button>
            <a
              href={`/${locale}`}
              style={{ minHeight: '44px', display: 'inline-flex', alignItems: 'center', padding: '10px 20px', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.08)', backgroundColor: '#1C1A17', color: '#F5F0E8', fontSize: '14px', fontWeight: 500, textDecoration: 'none' }}
            >
              {c.home}
            </a>
          </div>
        </div>
      </body>
    </html>
  );
}
