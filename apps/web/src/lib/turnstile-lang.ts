// Map an app locale (es-AR | en | pt-BR) to a Cloudflare Turnstile UI language
// code so the challenge renders in the page's language rather than the browser's
// Accept-Language (which made the widget show Spanish on an English page).
// Turnstile supports 'es', 'pt-br', and 'en' among others.
export function turnstileLang(locale: string): string {
  const l = locale.toLowerCase();
  if (l.startsWith('pt')) return 'pt-br';
  if (l.startsWith('es')) return 'es';
  return 'en';
}
