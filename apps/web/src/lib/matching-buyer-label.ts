import { formatBuyerLabel } from '@/lib/lead-temperature';

/** Same buyer label as inbox / leads — never a raw JID or `web:` session id. */
export function matchingBuyerLabel(input: {
  buyerJid: string;
  buyerName?: string | null;
  webFallback: string;
}): string {
  return formatBuyerLabel(input);
}
