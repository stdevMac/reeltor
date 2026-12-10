import { getRequestConfig } from 'next-intl/server';
import { hasLocale } from 'next-intl';
import { routing } from './routing';
import { getMessages, type Messages } from '@reeltor/i18n';
import { getInstanceConfig } from '@/lib/instance-config';

const interpolatedCache = new Map<string, Messages>();
const MAX_CACHE_ENTRIES = 24;

function interpolateNode(node: unknown, brand: string, supportEmail: string | null): unknown {
  if (typeof node === 'string') {
    let out = node.includes('{brand}') ? node.replaceAll('{brand}', brand) : node;
    if (supportEmail && out.includes('{supportEmail}')) {
      out = out.replaceAll('{supportEmail}', supportEmail);
    }
    return out;
  }
  if (Array.isArray(node)) {
    return node.map((item) => interpolateNode(item, brand, supportEmail));
  }
  if (node !== null && typeof node === 'object') {
    const res: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(node)) {
      res[key] = interpolateNode(val, brand, supportEmail);
    }
    return res;
  }
  return node;
}

function getBrandedMessages(locale: string, brand: string, supportEmail: string | null): Messages {
  // Strip ICU brace tokens from user-provided values so runtime strings never break MessageFormat.
  const safeBrand = (brand || 'Realtor').replace(/[{}]/g, '').trim() || 'Realtor';
  const safeSupport = supportEmail ? supportEmail.replace(/[{}]/g, '').trim() || null : null;
  const cacheKey = `${locale}|${safeBrand}|${safeSupport ?? ''}`;
  const cached = interpolatedCache.get(cacheKey);
  if (cached) return cached;

  const base = getMessages(locale as Parameters<typeof getMessages>[0]);
  const branded = interpolateNode(base, safeBrand, safeSupport) as Messages;
  if (interpolatedCache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = interpolatedCache.keys().next().value;
    if (firstKey !== undefined) interpolatedCache.delete(firstKey);
  }
  interpolatedCache.set(cacheKey, branded);
  return branded;
}

export default getRequestConfig(async ({ requestLocale }) => {
  const requested = await requestLocale;
  const locale = hasLocale(routing.locales, requested) ? requested : routing.defaultLocale;
  const instance = await getInstanceConfig().catch(() => null);
  const brand = instance?.productName || 'Realtor';
  const supportEmail = instance?.supportEmail ?? null;
  return {
    locale,
    messages: getBrandedMessages(locale, brand, supportEmail),
  };
});
