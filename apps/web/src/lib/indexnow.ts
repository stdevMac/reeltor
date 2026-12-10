import { getSettings } from '@reeltor/db';
import { locales } from '@reeltor/i18n';
import { env } from '@/env';
import { invalidateSitemapCache } from '@/app/sitemap';

const INDEXNOW_KEY_RE = /^[A-Za-z0-9-]{8,128}$/;

export function isValidIndexNowKey(key: string | undefined | null): key is string {
  return Boolean(key && INDEXNOW_KEY_RE.test(key.trim()));
}

/**
 * Best-effort IndexNow ping (Bing, Yandex, Seznam, Naver, ChatGPT Search via
 * Bing index) whenever a public listing or storefront changes. Never throws or
 * blocks mutations.
 */
export async function notifyIndexNowPaths(pathsAfterLocale: string[]): Promise<{
  sent: boolean;
  reason?: string;
  urlCount?: number;
}> {
  invalidateSitemapCache();

  const settings = await getSettings(['INDEXNOW_KEY', 'APP_URL']).catch(
    () => ({} as Record<string, string | undefined>),
  );
  const rawKey = settings.INDEXNOW_KEY?.trim();
  if (!isValidIndexNowKey(rawKey)) {
    return { sent: false, reason: 'not_configured' };
  }

  const rawBase = (settings.APP_URL || env.APP_URL || '').trim().replace(/\/$/, '');
  let parsedBase: URL;
  try {
    parsedBase = new URL(rawBase);
  } catch {
    return { sent: false, reason: 'invalid_app_url' };
  }
  if (
    parsedBase.hostname === 'localhost' ||
    parsedBase.hostname === '127.0.0.1' ||
    parsedBase.hostname.endsWith('.local')
  ) {
    return { sent: false, reason: 'local_host' };
  }

  const urlList = Array.from(
    new Set(
      pathsAfterLocale.flatMap((path) => {
        const cleanPath = path.startsWith('/') ? path : `/${path}`;
        return locales.map((locale) => `${parsedBase.origin}/${locale}${cleanPath}`);
      }),
    ),
  );
  if (urlList.length === 0) return { sent: false, reason: 'empty' };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const res = await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        host: parsedBase.host,
        key: rawKey,
        keyLocation: `${parsedBase.origin}/indexnow-key.txt`,
        urlList,
      }),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
    return { sent: res.ok, urlCount: urlList.length };
  } catch {
    return { sent: false, reason: 'network_error', urlCount: urlList.length };
  }
}
