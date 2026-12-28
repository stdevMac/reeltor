import { formatAreaUnit } from '@/lib/format-area';
import type { LlmClient } from '@reeltor/conversation';
import type {
  MarketingCreativeAngle,
  MarketingPosterFontPreset,
  MarketingPosterCreative,
  MarketingVisualStyle,
} from '@reeltor/media/marketing-poster';
import type { MarketingTemplate } from './model';
import {
  normalizePostLanguage,
  type MarketingDialect,
  type PostLang,
} from './language';
import {
  MARKETING_CAMPAIGN_VARIANT_IDS,
  type MarketingCampaignVariantId,
} from './campaign';

export interface CreativeBriefInput {
  lang: PostLang;
  template: MarketingTemplate;
  propertyType?: string;
  addressPublic?: string;
  neighborhood?: string;
  price?: string;
  oldPrice?: string;
  stats?: { beds?: number; baths?: number; m2?: number; areaUnit?: 'm2' | 'sqft' };
  amenities?: string[];
  toneSummary?: string;
  agentFocus?: string;
  agentCity?: string;
  brandName?: string;
  templateInputs?: Record<string, unknown>;
  apiKeyConfigured?: boolean;
}

export interface CreativeBriefResult {
  creative: MarketingPosterCreative;
  meta?: { fallback: boolean; model?: string; costUsd?: number };
}

export interface CampaignPosterCreative {
  fontPreset?: MarketingPosterFontPreset;
  headline: string;
  subheadline: string;
  featureBadge: string;
  proofLine: string;
}

export interface CampaignCreativeVariant {
  id: MarketingCampaignVariantId;
  label: string;
  visualStyle: MarketingVisualStyle;
  angle: MarketingCreativeAngle;
  targetBuyer: string;
  selectedPhotoRole: string;
  recommendationReason: string;
  creative: CampaignPosterCreative;
}

export interface CampaignCreativeBriefResult {
  recommendedVariantId: MarketingCampaignVariantId;
  recommendationReason: string;
  variants: CampaignCreativeVariant[];
  meta?: { fallback: boolean; model?: string; costUsd?: number };
}

const VISUAL_STYLES: MarketingVisualStyle[] = [
  'editorial_luxury',
  'modern_brokerage',
  'warm_lifestyle',
  'direct_response',
];
const ANGLES: MarketingCreativeAngle[] = [
  'property_first',
  'lifestyle_first',
  'price_first',
  'proof_first',
  'event_first',
  'agent_brand',
];
const FONT_PRESETS: MarketingPosterFontPreset[] = [
  'inter',
  'editorial',
  'modern',
  'bold',
];

const SYSTEM: Record<MarketingDialect, string> = {
  'en-US':
    'You are a real-estate social creative director writing American English. Create poster direction that feels paid, designed, and scroll-stopping. Do not invent facts. Output strict JSON.',
  'en-GB':
    'You are a real-estate social creative director writing British English. Create poster direction that feels paid, designed, and scroll-stopping. Do not invent facts. Output strict JSON.',
  'es-AR':
    'Sos director creativo de marketing inmobiliario y escribís en Argentine Spanish. Creá dirección visual para un post pago, diseñado y atractivo. No inventes datos. Devolvé JSON estricto.',
  'es-MX':
    'Eres director creativo de marketing inmobiliario y escribes en Mexican Spanish. Crea dirección visual para un post pagado, diseñado y atractivo. No inventes datos. Devuelve JSON estricto.',
  'es-ES':
    'Eres director creativo de marketing inmobiliario y escribes en Spanish from Spain. Crea dirección visual para un post pagado, diseñado y atractivo. No inventes datos. Devuelve JSON estricto.',
  'pt-BR':
    'Você é diretor criativo de marketing imobiliário e escreve em Brazilian Portuguese. Crie direção visual para um post pago, bem desenhado e atrativo. Não invente fatos. Retorne JSON estrito.',
};

const RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'visualStyle',
    'angle',
    'fontPreset',
    'headline',
    'subheadline',
    'featureBadge',
    'proofLine',
  ],
  properties: {
    visualStyle: { type: 'string', enum: VISUAL_STYLES },
    angle: { type: 'string', enum: ANGLES },
    fontPreset: { type: 'string', enum: FONT_PRESETS },
    headline: { type: 'string' },
    subheadline: { type: 'string' },
    featureBadge: { type: 'string' },
    proofLine: { type: 'string' },
  },
} as const;

const CAMPAIGN_RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['recommendedVariantId', 'recommendationReason', 'variants'],
  properties: {
    recommendedVariantId: {
      type: 'string',
      enum: MARKETING_CAMPAIGN_VARIANT_IDS,
    },
    recommendationReason: { type: 'string' },
    variants: {
      type: 'array',
      minItems: 3,
      maxItems: 3,
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'label',
          'visualStyle',
          'angle',
          'fontPreset',
          'targetBuyer',
          'selectedPhotoRole',
          'recommendationReason',
          'headline',
          'subheadline',
          'featureBadge',
          'proofLine',
        ],
        properties: {
          id: { type: 'string', enum: MARKETING_CAMPAIGN_VARIANT_IDS },
          label: { type: 'string' },
          visualStyle: { type: 'string', enum: VISUAL_STYLES },
          angle: { type: 'string', enum: ANGLES },
          fontPreset: { type: 'string', enum: FONT_PRESETS },
          targetBuyer: { type: 'string' },
          selectedPhotoRole: { type: 'string' },
          recommendationReason: { type: 'string' },
          headline: { type: 'string' },
          subheadline: { type: 'string' },
          featureBadge: { type: 'string' },
          proofLine: { type: 'string' },
        },
      },
    },
  },
} as const;

const FIELD_LIMITS: Record<
  keyof Pick<
    MarketingPosterCreative,
    'headline' | 'subheadline' | 'featureBadge' | 'proofLine'
  >,
  number
> = {
  headline: 72,
  subheadline: 96,
  featureBadge: 42,
  proofLine: 72,
};

const UNSUPPORTED_CLAIM_TERMS = [
  'ocean',
  'sea',
  'beach',
  'waterfront',
  'mountain',
  'golf',
  'penthouse',
  'renovated',
  'designer',
  'award-winning',
  'over asking',
  'guaranteed',
  'private beach',
];

export function buildCreativeBriefPrompt(input: CreativeBriefInput): {
  system: string;
  user: string;
  responseSchema: Record<string, unknown>;
} {
  const lang = normalizePostLanguage(input.lang);
  const templateFacts = Object.entries(input.templateInputs ?? {})
    .map(([key, value]) => `${key}: ${String(value)}`)
    .join('\n');
  const facts = [
    `Template: ${input.template}`,
    input.propertyType && `Type: ${input.propertyType}`,
    input.addressPublic && `Area: ${input.addressPublic}`,
    input.neighborhood && `Neighborhood: ${input.neighborhood}`,
    input.price && `Price: ${input.price}`,
    input.oldPrice && `Old price: ${input.oldPrice}`,
    input.stats?.beds && `Beds: ${input.stats.beds}`,
    input.stats?.baths && `Baths: ${input.stats.baths}`,
    input.stats?.m2 && `Area: ${formatAreaUnit(input.stats.m2, input.stats.areaUnit ?? 'm2', input.lang)}`,
    input.amenities?.length && `Amenities: ${input.amenities.slice(0, 8).join(', ')}`,
    input.toneSummary && `Agent voice/memory: ${input.toneSummary}`,
    input.agentFocus && `Agent focus: ${input.agentFocus}`,
    input.agentCity && `Agent city: ${input.agentCity}`,
    input.brandName && `Brand: ${input.brandName}`,
    templateFacts,
  ]
    .filter(Boolean)
    .join('\n');

  return {
    system: SYSTEM[lang],
    user:
      `Create the visualStyle, angle, and on-poster text for a premium real-estate social post.\n` +
      `The poster must feel more valuable than a simple text overlay: choose composition intent and short, designed copy.\n` +
      `When useful, choose fontPreset: editorial for luxury/editorial emotion, modern for clean brokerage authority, bold for direct-response urgency, inter for neutral lifestyle.\n` +
      `Use only the supplied facts. Keep headline <= ${FIELD_LIMITS.headline} chars, subheadline <= ${FIELD_LIMITS.subheadline} chars, featureBadge <= ${FIELD_LIMITS.featureBadge} chars, proofLine <= ${FIELD_LIMITS.proofLine} chars.\n\n` +
      facts,
    responseSchema: RESPONSE_SCHEMA as unknown as Record<string, unknown>,
  };
}

export function buildCampaignCreativeBriefPrompt(input: CreativeBriefInput): {
  system: string;
  user: string;
  responseSchema: Record<string, unknown>;
} {
  const lang = normalizePostLanguage(input.lang);
  const templateFacts = Object.entries(input.templateInputs ?? {})
    .map(([key, value]) => `${key}: ${String(value)}`)
    .join('\n');
  const facts = [
    `Template: ${input.template}`,
    input.propertyType && `Type: ${input.propertyType}`,
    input.addressPublic && `Area: ${input.addressPublic}`,
    input.neighborhood && `Neighborhood: ${input.neighborhood}`,
    input.price && `Price: ${input.price}`,
    input.oldPrice && `Old price: ${input.oldPrice}`,
    input.stats?.beds && `Beds: ${input.stats.beds}`,
    input.stats?.baths && `Baths: ${input.stats.baths}`,
    input.stats?.m2 && `Area: ${formatAreaUnit(input.stats.m2, input.stats.areaUnit ?? 'm2', input.lang)}`,
    input.amenities?.length && `Amenities: ${input.amenities.slice(0, 8).join(', ')}`,
    input.toneSummary && `Agent voice/memory: ${input.toneSummary}`,
    input.agentFocus && `Agent focus: ${input.agentFocus}`,
    input.agentCity && `Agent city: ${input.agentCity}`,
    input.brandName && `Brand: ${input.brandName}`,
    templateFacts,
  ]
    .filter(Boolean)
    .join('\n');

  return {
    system:
      SYSTEM[lang] +
      ' Build three meaningfully different campaign variants for the same listing.',
    user:
      `Create exactly three campaign variants in this order: recommended, emotional, direct.\n` +
      `Each variant must choose a distinct buyer angle, visual style, fontPreset, poster copy, and reason a realtor can trust.\n` +
      `Use fontPreset editorial for luxury/editorial emotion, modern for clean brokerage authority, bold for direct-response urgency, and inter for neutral lifestyle.\n` +
      `The recommended variant should be the strongest default for the supplied listing facts.\n` +
      `Use only supplied facts. Do not invent views, renovations, scarcity, guarantees, status, or neighborhood claims.\n` +
      `Keep headline <= ${FIELD_LIMITS.headline} chars, subheadline <= ${FIELD_LIMITS.subheadline} chars, featureBadge <= ${FIELD_LIMITS.featureBadge} chars, proofLine <= ${FIELD_LIMITS.proofLine} chars.\n\n` +
      facts,
    responseSchema: CAMPAIGN_RESPONSE_SCHEMA as unknown as Record<
      string,
      unknown
    >,
  };
}

function isSpanish(lang: MarketingDialect): boolean {
  return lang.startsWith('es-');
}

function isPortuguese(lang: MarketingDialect): boolean {
  return lang === 'pt-BR';
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

function statsLine(
  stats: CreativeBriefInput['stats'] | undefined,
  lang: MarketingDialect,
): string {
  if (!stats) return '';
  const bits: string[] = [];
  if (stats.beds) {
    if (isPortuguese(lang)) bits.push(`${stats.beds} qto${stats.beds === 1 ? '' : 's'}`);
    else if (isSpanish(lang)) bits.push(`${stats.beds} dorm.`);
    else bits.push(`${stats.beds} bd`);
  }
  if (stats.baths) {
    if (isPortuguese(lang)) bits.push(`${stats.baths} banh.`);
    else if (isSpanish(lang)) bits.push(`${stats.baths} baño${stats.baths === 1 ? '' : 's'}`);
    else bits.push(`${stats.baths} ba`);
  }
  if (stats.m2) bits.push(formatAreaUnit(stats.m2, stats.areaUnit ?? 'm2', lang));
  return bits.join(' · ');
}

function primaryPlace(input: CreativeBriefInput): string {
  return input.addressPublic ?? input.neighborhood ?? input.agentCity ?? '';
}

function primaryAmenity(input: CreativeBriefInput): string {
  return input.amenities?.find((value) => value.trim())?.trim() ?? '';
}

function factBlob(input: CreativeBriefInput): string {
  return [
    input.propertyType,
    input.addressPublic,
    input.neighborhood,
    input.price,
    input.oldPrice,
    input.agentCity,
    input.brandName,
    ...(input.amenities ?? []),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

function hasUnsupportedClaim(
  input: CreativeBriefInput,
  creative: MarketingPosterCreative,
): boolean {
  const facts = factBlob(input);
  const text = [
    creative.headline,
    creative.subheadline,
    creative.featureBadge,
    creative.proofLine,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return UNSUPPORTED_CLAIM_TERMS.some(
    (term) => text.includes(term) && !facts.includes(term),
  );
}

function newPostHeadline(lang: MarketingDialect, where: string): string {
  if (isPortuguese(lang)) return where ? `Novo em ${where}` : 'Novo imóvel';
  if (isSpanish(lang)) return where ? `Nuevo en ${where}` : 'Nueva propiedad';
  return where ? `New in ${where}` : 'New listing';
}

function priceHeadline(
  lang: MarketingDialect,
  price: string | undefined,
): string {
  if (isPortuguese(lang)) return price ? `Novo preço: ${price}` : 'Novo preço';
  if (isSpanish(lang)) return price ? `Nuevo precio: ${price}` : 'Nuevo precio';
  return price ? `New price: ${price}` : 'New price';
}

function soldHeadline(lang: MarketingDialect, where: string): string {
  if (isPortuguese(lang)) return where ? `Vendido em ${where}` : 'Vendido';
  if (isSpanish(lang)) return where ? `Vendido en ${where}` : 'Vendido';
  return where ? `Sold in ${where}` : 'Sold';
}

function openHouseHeadline(lang: MarketingDialect, when: string): string {
  if (when) return when;
  if (isPortuguese(lang)) return 'Visita aberta';
  return 'Open house';
}

/** Facts for the poster, minus the ones its other lines already show. */
function fallbackSubheadline(
  input: CreativeBriefInput,
  lang: MarketingDialect,
  shown: ('place' | 'price')[] = [],
): string {
  const place = primaryPlace(input);
  const stats = statsLine(input.stats, lang);
  const bits = [
    shown.includes('place') && stats ? '' : place,
    stats,
    shown.includes('price') ? '' : input.price,
  ].filter(Boolean);
  if (bits.length) return bits.join(' · ');
  return contactLine(lang);
}

/** For a poster with nothing else to say. Buyers read it, not the agent. */
function contactLine(lang: MarketingDialect): string {
  if (isPortuguese(lang)) return 'Fale comigo para tirar qualquer dúvida.';
  if (isSpanish(lang)) return 'Consultas por mensaje.';
  return 'Message me with any questions.';
}

function fontPresetForStyle(
  style: MarketingVisualStyle | undefined,
): MarketingPosterFontPreset {
  switch (style) {
    case 'editorial_luxury':
      return 'editorial';
    case 'modern_brokerage':
      return 'modern';
    case 'direct_response':
      return 'bold';
    case 'warm_lifestyle':
    default:
      return 'inter';
  }
}

function fontPresetValue(
  value: unknown,
  style: MarketingVisualStyle,
): MarketingPosterFontPreset {
  return typeof value === 'string' &&
    (FONT_PRESETS as readonly string[]).includes(value)
    ? (value as MarketingPosterFontPreset)
    : fontPresetForStyle(style);
}

export function fallbackCreativeBrief(
  input: CreativeBriefInput,
): CreativeBriefResult {
  const lang = normalizePostLanguage(input.lang);
  const where = primaryPlace(input);
  const amenity = primaryAmenity(input);
  const stats = statsLine(input.stats, lang);
  const when =
    typeof input.templateInputs?.openHouseWhen === 'string'
      ? input.templateInputs.openHouseWhen
      : '';

  let creative: MarketingPosterCreative;
  switch (input.template) {
    case 'open_house':
      creative = {
        visualStyle: 'modern_brokerage',
        angle: 'event_first',
        headline: openHouseHeadline(lang, when),
        subheadline: fallbackSubheadline(input, lang),
        featureBadge: isPortuguese(lang)
          ? 'Agende uma visita'
          : isSpanish(lang)
            ? 'Coordinemos una visita'
            : 'Book a tour',
        proofLine: '',
      };
      break;
    case 'price_improved':
      creative = {
        visualStyle: 'direct_response',
        angle: 'price_first',
        headline: priceHeadline(lang, input.price),
        subheadline: fallbackSubheadline(input, lang, ['price']),
        featureBadge: input.oldPrice
          ? isPortuguese(lang)
            ? `Antes ${input.oldPrice}`
            : isSpanish(lang)
              ? `Antes ${input.oldPrice}`
              : `Was ${input.oldPrice}`
          : '',
        proofLine: isPortuguese(lang)
          ? 'Oportunidade atualizada'
          : isSpanish(lang)
            ? 'Oportunidad actualizada'
            : 'Updated opportunity',
      };
      break;
    case 'just_sold':
      creative = {
        visualStyle: 'editorial_luxury',
        angle: 'proof_first',
        headline: soldHeadline(lang, where),
        subheadline: input.brandName
          ? isPortuguese(lang)
            ? `${input.brandName} preparou a estratégia.`
            : isSpanish(lang)
              ? `${input.brandName} preparó la estrategia.`
              : `${input.brandName} handled the launch.`
          : fallbackSubheadline(input, lang, ['price']),
        featureBadge: stats,
        proofLine: isPortuguese(lang)
          ? 'Mais um imóvel com plano de marketing'
          : isSpanish(lang)
            ? 'Otra propiedad con estrategia de marketing'
            : 'Another listing with a marketing plan',
      };
      break;
    case 'brand_card':
      creative = {
        visualStyle: 'modern_brokerage',
        angle: 'agent_brand',
        headline:
          typeof input.templateInputs?.brandHeadline === 'string'
            ? input.templateInputs.brandHeadline
            : isPortuguese(lang)
              ? 'Marketing imobiliário pronto para vender'
              : isSpanish(lang)
                ? 'Marketing inmobiliario listo para vender'
                : 'Market-ready real estate content',
        subheadline:
          typeof input.templateInputs?.brandCta === 'string'
            ? input.templateInputs.brandCta
            : isPortuguese(lang)
              ? 'Conteúdo, copy e presença visual em um só lugar.'
              : isSpanish(lang)
                ? 'Contenido, copy y presencia visual en un solo lugar.'
                : 'Content, copy, and visual presence in one place.',
        featureBadge: input.brandName ?? '',
        proofLine: '',
      };
      break;
    case 'just_listed':
      creative = {
        visualStyle: amenity ? 'warm_lifestyle' : 'editorial_luxury',
        angle: amenity ? 'lifestyle_first' : 'property_first',
        headline: newPostHeadline(lang, where),
        subheadline: fallbackSubheadline(input, lang, ['place', 'price']),
        featureBadge: amenity,
        proofLine:
          input.price ??
          (isPortuguese(lang)
            ? 'Pronto para visitas'
            : isSpanish(lang)
              ? 'Listo para visitas'
              : 'Ready for tours'),
      };
      break;
  }

  return {
    creative: {
      visualStyle: creative.visualStyle,
      angle: creative.angle,
      fontPreset: fontPresetForStyle(creative.visualStyle),
      headline: cleanText(creative.headline, FIELD_LIMITS.headline),
      subheadline: cleanText(creative.subheadline, FIELD_LIMITS.subheadline),
      featureBadge: cleanText(creative.featureBadge, FIELD_LIMITS.featureBadge),
      proofLine: cleanText(creative.proofLine, FIELD_LIMITS.proofLine),
    },
    meta: { fallback: true },
  };
}

function requiredCreative(creative: MarketingPosterCreative): CampaignPosterCreative {
  return {
    fontPreset: creative.fontPreset ?? fontPresetForStyle(creative.visualStyle),
    headline: cleanText(creative.headline, FIELD_LIMITS.headline),
    subheadline: cleanText(creative.subheadline, FIELD_LIMITS.subheadline),
    featureBadge: cleanText(creative.featureBadge, FIELD_LIMITS.featureBadge),
    proofLine: cleanText(creative.proofLine, FIELD_LIMITS.proofLine),
  };
}

function emotionalHeadline(lang: MarketingDialect, where: string): string {
  if (isPortuguese(lang)) return where ? `Um jeito melhor de viver em ${where}` : 'Um jeito melhor de viver';
  if (isSpanish(lang)) return where ? `Una forma más calma de vivir en ${where}` : 'Una forma más calma de vivir';
  return where ? `A calmer way to live in ${where}` : 'A calmer way to live';
}

function directFeatureBadge(lang: MarketingDialect, template: CreativeBriefInput['template']): string {
  if (template === 'open_house') {
    if (isPortuguese(lang)) return 'Agende uma visita';
    if (isSpanish(lang)) return 'Coordinemos una visita';
    return 'Book a tour';
  }
  if (template === 'price_improved') {
    if (isPortuguese(lang)) return 'Novo preço';
    if (isSpanish(lang)) return 'Nuevo precio';
    return 'New price';
  }
  if (isPortuguese(lang)) return 'Peça os detalhes';
  if (isSpanish(lang)) return 'Más detalles por mensaje';
  return 'Ask for details';
}

export function fallbackCampaignCreativeBrief(
  input: CreativeBriefInput,
): CampaignCreativeBriefResult {
  const lang = normalizePostLanguage(input.lang);
  const where = primaryPlace(input);
  const stats = statsLine(input.stats, lang);
  const amenity = primaryAmenity(input);
  const recommended = fallbackCreativeBrief(input).creative;
  const directHeadline =
    input.template === 'price_improved'
      ? priceHeadline(lang, input.price)
      : input.price || newPostHeadline(lang, where);
  // A post about the agent has no home, price or address to tell.
  const brand = input.template === 'brand_card';
  // These announce one thing, and every variant has to say it.
  const announced =
    input.template === 'open_house' || input.template === 'just_sold'
      ? recommended.headline
      : undefined;
  const sold = input.template === 'just_sold';

  const variants: CampaignCreativeVariant[] = [
    {
      id: 'recommended',
      label: isPortuguese(lang)
        ? 'Recomendado'
        : isSpanish(lang)
          ? 'Recomendado'
          : 'Recommended',
      visualStyle: recommended.visualStyle ?? 'warm_lifestyle',
      angle: recommended.angle ?? 'lifestyle_first',
      targetBuyer: isPortuguese(lang)
        ? 'Comprador principal'
        : isSpanish(lang)
          ? 'Comprador principal'
          : 'Primary buyer',
      selectedPhotoRole: amenity ? 'hero_lifestyle' : 'hero_property',
      recommendationReason: isPortuguese(lang)
        ? 'Melhor equilíbrio entre apelo visual e dados do imóvel.'
        : isSpanish(lang)
          ? 'Mejor equilibrio entre atractivo visual y datos de la propiedad.'
          : 'Best balance of visual appeal and known listing facts.',
      creative: requiredCreative(recommended),
    },
    {
      id: 'emotional',
      label: isPortuguese(lang)
        ? 'Mais emocional'
        : isSpanish(lang)
          ? 'Más emocional'
          : 'More emotional',
      visualStyle: 'editorial_luxury',
      angle: 'property_first',
      targetBuyer: isPortuguese(lang)
        ? 'Comprador por estilo de vida'
        : isSpanish(lang)
          ? 'Comprador por estilo de vida'
          : 'Lifestyle buyer',
      selectedPhotoRole: 'hero_living',
      recommendationReason: isPortuguese(lang)
        ? 'Enquadra o imóvel como uma escolha de vida, não só uma ficha técnica.'
        : isSpanish(lang)
          ? 'Presenta la propiedad como una decisión de estilo de vida, no solo datos.'
          : 'Frames the property as a lifestyle choice, not only a spec sheet.',
      creative: {
        fontPreset: 'editorial',
        headline: cleanText(announced || emotionalHeadline(lang, where), FIELD_LIMITS.headline),
        subheadline: cleanText(
          [amenity, stats].filter(Boolean).join(' · ') || contactLine(lang),
          FIELD_LIMITS.subheadline,
        ),
        featureBadge: cleanText(amenity || stats || where, FIELD_LIMITS.featureBadge),
        proofLine: cleanText(where || stats || input.price, FIELD_LIMITS.proofLine),
      },
    },
    {
      id: 'direct',
      label: isPortuguese(lang)
        ? 'Mais direto'
        : isSpanish(lang)
          ? 'Más directo'
          : 'More direct',
      visualStyle: 'direct_response',
      angle: input.template === 'open_house' ? 'event_first' : 'price_first',
      targetBuyer: isPortuguese(lang)
        ? 'Comprador ativo'
        : isSpanish(lang)
          ? 'Comprador activo'
          : 'Active buyer',
      selectedPhotoRole: 'hero_exterior',
      recommendationReason: isPortuguese(lang)
        ? 'Prioriza preço, dados e um próximo passo claro.'
        : isSpanish(lang)
          ? 'Prioriza precio, datos y un siguiente paso claro.'
          : 'Prioritizes price, facts, and a clear next step.',
      creative: {
        fontPreset: 'bold',
        headline: cleanText(announced || directHeadline, FIELD_LIMITS.headline),
        subheadline: cleanText(
          [where, stats].filter(Boolean).join(' · '),
          FIELD_LIMITS.subheadline,
        ),
        featureBadge: cleanText(
          sold ? stats : directFeatureBadge(lang, input.template),
          FIELD_LIMITS.featureBadge,
        ),
        proofLine: cleanText((sold ? '' : input.price) || stats || where, FIELD_LIMITS.proofLine),
      },
    },
  ];

  if (brand) {
    // Only the look differs: what it says is about the agent in all three.
    const { headline, subheadline, featureBadge, proofLine } = requiredCreative(recommended);
    for (const v of variants) {
      v.angle = 'agent_brand';
      Object.assign(v.creative, { headline, subheadline, featureBadge, proofLine });
    }
  }

  return {
    recommendedVariantId: 'recommended',
    recommendationReason: variants[0]?.recommendationReason ?? '',
    variants,
    meta: { fallback: true },
  };
}

function parseModelCreative(
  parsed: Record<string, unknown>,
): MarketingPosterCreative | null {
  const keys = Object.keys(parsed);
  const allowedKeys = new Set(Object.keys(RESPONSE_SCHEMA.properties));
  if (keys.some((key) => !allowedKeys.has(key))) return null;
  const visualStyle = parsed.visualStyle;
  const angle = parsed.angle;
  if (
    typeof visualStyle !== 'string' ||
    !(VISUAL_STYLES as readonly string[]).includes(visualStyle)
  ) {
    return null;
  }
  if (typeof angle !== 'string' || !(ANGLES as readonly string[]).includes(angle)) {
    return null;
  }
  const headline = cleanText(parsed.headline, FIELD_LIMITS.headline);
  const subheadline = cleanText(parsed.subheadline, FIELD_LIMITS.subheadline);
  const featureBadge = cleanText(parsed.featureBadge, FIELD_LIMITS.featureBadge);
  const proofLine = cleanText(parsed.proofLine, FIELD_LIMITS.proofLine);
  if (!headline) return null;
  const typedVisualStyle = visualStyle as MarketingVisualStyle;
  return {
    visualStyle: typedVisualStyle,
    angle: angle as MarketingCreativeAngle,
    fontPreset: fontPresetValue(parsed.fontPreset, typedVisualStyle),
    headline,
    subheadline,
    featureBadge,
    proofLine,
  };
}

function isCampaignVariantId(
  value: unknown,
): value is MarketingCampaignVariantId {
  return (
    typeof value === 'string' &&
    (MARKETING_CAMPAIGN_VARIANT_IDS as readonly string[]).includes(value)
  );
}

function parseCampaignVariant(
  parsed: unknown,
  index: number,
): CampaignCreativeVariant | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  const expectedId = MARKETING_CAMPAIGN_VARIANT_IDS[index];
  if (record.id !== expectedId || !isCampaignVariantId(record.id)) return null;
  const visualStyle = record.visualStyle;
  const angle = record.angle;
  if (
    typeof visualStyle !== 'string' ||
    !(VISUAL_STYLES as readonly string[]).includes(visualStyle)
  ) {
    return null;
  }
  if (typeof angle !== 'string' || !(ANGLES as readonly string[]).includes(angle)) {
    return null;
  }

  const creative = {
    fontPreset: fontPresetValue(
      record.fontPreset,
      visualStyle as MarketingVisualStyle,
    ),
    headline: cleanText(record.headline, FIELD_LIMITS.headline),
    subheadline: cleanText(record.subheadline, FIELD_LIMITS.subheadline),
    featureBadge: cleanText(record.featureBadge, FIELD_LIMITS.featureBadge),
    proofLine: cleanText(record.proofLine, FIELD_LIMITS.proofLine),
  };
  const label = cleanText(record.label, 48);
  const targetBuyer = cleanText(record.targetBuyer, 96);
  const selectedPhotoRole = cleanText(record.selectedPhotoRole, 48);
  const recommendationReason = cleanText(record.recommendationReason, 180);
  if (
    !label ||
    !targetBuyer ||
    !selectedPhotoRole ||
    !recommendationReason ||
    !creative.headline
  ) {
    return null;
  }

  return {
    id: record.id,
    label,
    visualStyle: visualStyle as MarketingVisualStyle,
    angle: angle as MarketingCreativeAngle,
    targetBuyer,
    selectedPhotoRole,
    recommendationReason,
    creative,
  };
}

function parseCampaignCreativeBrief(
  parsed: Record<string, unknown>,
): CampaignCreativeBriefResult | null {
  const recommendedVariantId = parsed.recommendedVariantId;
  if (!isCampaignVariantId(recommendedVariantId)) return null;
  const recommendationReason = cleanText(parsed.recommendationReason, 220);
  if (!recommendationReason) return null;
  if (!Array.isArray(parsed.variants) || parsed.variants.length !== 3) {
    return null;
  }
  const variants = parsed.variants.map((variant, index) =>
    parseCampaignVariant(variant, index),
  );
  if (variants.some((variant) => variant === null)) return null;
  return {
    recommendedVariantId,
    recommendationReason,
    variants: variants as CampaignCreativeVariant[],
  };
}

/** Generate the visual/poster creative direction; never throws. */
export async function generateCreativeBrief(
  llm: LlmClient,
  input: CreativeBriefInput,
): Promise<CreativeBriefResult> {
  if (input.apiKeyConfigured === false) return fallbackCreativeBrief(input);

  const prompt = buildCreativeBriefPrompt(input);
  try {
    const res = await llm.complete({
      system: prompt.system,
      user: prompt.user,
      temperature: 0.65,
      maxTokens: 420,
      responseSchema: prompt.responseSchema,
    });
    const parsed = JSON.parse(res.text) as Record<string, unknown>;
    const creative = parseModelCreative(parsed);
    if (!creative || hasUnsupportedClaim(input, creative)) {
      return fallbackCreativeBrief(input);
    }
    return {
      creative,
      meta: { fallback: false, model: res.model, costUsd: res.costUsd },
    };
  } catch {
    return fallbackCreativeBrief(input);
  }
}

/** Generate three distinct campaign creative directions; never throws. */
/** An open house poster without its day and hour is no use. */
function withEvent<T extends MarketingPosterCreative>(input: CreativeBriefInput, creative: T): T {
  const when = input.template === 'open_house' ? input.templateInputs?.openHouseWhen : null;
  if (typeof when !== 'string' || !when) return creative;
  const { headline, subheadline, featureBadge, proofLine } = creative;
  const plain = (text: string) => text.replace(/\s+/g, ' ');
  if ([headline, subheadline, featureBadge, proofLine].some((text) => text && plain(text).includes(plain(when)))) {
    return creative;
  }
  return {
    ...creative,
    subheadline: cleanText([when, subheadline].filter(Boolean).join(' · '), FIELD_LIMITS.subheadline),
  };
}

export async function generateCampaignCreativeBrief(
  llm: LlmClient,
  input: CreativeBriefInput,
  options: { providerFailureMode?: 'fallback' | 'throw' } = {},
): Promise<CampaignCreativeBriefResult> {
  if (input.apiKeyConfigured === false) return fallbackCampaignCreativeBrief(input);

  const prompt = buildCampaignCreativeBriefPrompt(input);
  let res: Awaited<ReturnType<LlmClient['complete']>>;
  try {
    res = await llm.complete({
      system: prompt.system,
      user: prompt.user,
      temperature: 0.72,
      maxTokens: 1200,
      responseSchema: prompt.responseSchema,
    });
  } catch (error) {
    if (options.providerFailureMode === 'throw') throw error;
    return fallbackCampaignCreativeBrief(input);
  }
  try {
    const parsed = JSON.parse(res.text) as Record<string, unknown>;
    const campaign = parseCampaignCreativeBrief(parsed);
    if (
      !campaign ||
      campaign.variants.some((variant) =>
        hasUnsupportedClaim(input, variant.creative),
      )
    ) {
      return fallbackCampaignCreativeBrief(input);
    }
    return {
      ...campaign,
      variants: campaign.variants.map((variant) => ({
        ...variant,
        creative: withEvent(input, variant.creative),
      })),
      meta: { fallback: false, model: res.model, costUsd: res.costUsd },
    };
  } catch {
    return fallbackCampaignCreativeBrief(input);
  }
}
