import { MARKET_PROFILES } from '@reeltor/listings';

/** The name of every fee any market has, so the form never shows a raw key. */
export function feeLabels(tListings: (key: string) => string): Record<string, string> {
  return Object.fromEntries(
    Object.values(MARKET_PROFILES)
      .flatMap((profile) => profile.fees)
      .map((fee) => [fee.key, tListings(`fees.${fee.key}`)]),
  );
}
