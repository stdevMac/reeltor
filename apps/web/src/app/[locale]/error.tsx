'use client';

import { useParams } from 'next/navigation';

// Error boundaries must never depend on context providers that might themselves
// be the source of the error. Static per-locale maps avoid next-intl.

const COPY: Record<string, { label: string; title: string; body: string; retry: string; home: string }> = {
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

export default function LocaleError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const params = useParams<{ locale: string }>();
  const locale = params?.locale ?? 'en';
  const c = COPY[locale] ?? COPY.en;

  return (
    <div className="flex min-h-[60dvh] flex-col items-center justify-center px-6 text-center">
      <p className="text-[11.5px] font-medium uppercase tracking-[0.1em] text-sand-200">
        {c.label}
      </p>
      <h1 className="mt-3 font-display text-[28px] font-semibold tracking-tighter text-neutral-50 md:text-[34px]">
        {c.title}
      </h1>
      <p className="mt-4 max-w-[48ch] text-[14.5px] leading-relaxed text-neutral-400">
        {c.body}
      </p>
      <div className="mt-8 flex gap-3">
        <button
          onClick={reset}
          className="inline-flex min-h-11 items-center rounded-full bg-sand-200 px-5 py-2.5 text-[14px] font-medium text-neutral-950 transition active:scale-[0.98] hover:bg-sand-100"
        >
          {c.retry}
        </button>
        <a
          href={`/${locale}`}
          className="inline-flex min-h-11 items-center rounded-full border border-white/10 px-5 py-2.5 text-[14px] font-medium text-neutral-200 transition hover:border-white/20 hover:text-neutral-100"
        >
          {c.home}
        </a>
      </div>
    </div>
  );
}
