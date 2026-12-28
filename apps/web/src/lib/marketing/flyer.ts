// WIRED 2026-07-24: maps listing fields into flyer-poster input for
// POST /api/listings/[id]/flyer (zero-credit satori + sharp render).
import type { FlyerInput } from '@reeltor/media/flyer-poster';
import type { PosterLang } from './language';

/** The single flyer template shipped in Wave 2. */
export const FLYER_TEMPLATE = 'listing_sheet';

const EYEBROW: Record<PosterLang, string> = {
  en: 'JUST LISTED',
  es: 'RECIÉN PUBLICADO',
  pt: 'RECÉM-LANÇADO',
};

const DESCRIPTION_MAX = 160;

/** Static, zero-COGS localized one-line tagline for the flyer headline. */
export function flyerHeadline(lang: PosterLang, where?: string): string {
  switch (lang) {
    case 'es':
      return `Recién publicado${where ? ` en ${where}` : ''}`;
    case 'pt':
      return `Recém-lançado${where ? ` em ${where}` : ''}`;
    default:
      return `Just listed${where ? ` in ${where}` : ''}`;
  }
}

function truncate(text: string | undefined, max: number): string | undefined {
  if (!text) return undefined;
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1).trimEnd()}…`;
}

export interface BuildFlyerInputArgs {
  lang: PosterLang;
  heroPhoto?: Buffer;
  price?: string;
  addressPublic?: string;
  /** The street or area for the headline, when the listing shows one. */
  where?: string;
  stats?: { beds?: number; baths?: number; m2?: number };
  /** Unit the listing's market uses; the stats stay in m². */
  areaUnit?: FlyerInput['areaUnit'];
  description?: string;
  agentName?: string;
  agentPhone?: string;
  agentEmail?: string;
  brandName?: string;
  brandLogo?: Buffer;
  palette?: FlyerInput['palette'];
  qrUrl?: string;
}

export function buildFlyerPosterInput(args: BuildFlyerInputArgs): FlyerInput {
  return {
    heroPhoto: args.heroPhoto,
    eyebrow: EYEBROW[args.lang],
    headline: flyerHeadline(args.lang, args.where),
    price: args.price,
    addressPublic: args.addressPublic,
    stats: args.stats,
    areaUnit: args.areaUnit,
    description: truncate(args.description, DESCRIPTION_MAX),
    agentName: args.agentName,
    agentPhone: args.agentPhone,
    agentEmail: args.agentEmail,
    brandName: args.brandName,
    brandLogo: args.brandLogo,
    palette: args.palette,
    lang: args.lang,
    qrUrl: args.qrUrl,
  };
}
