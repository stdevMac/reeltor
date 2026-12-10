export const MARKETING_TEMPLATES = [
  'just_listed',
  'open_house',
  'price_improved',
  'just_sold',
  'brand_card',
] as const;

export type MarketingTemplate = (typeof MARKETING_TEMPLATES)[number];

export const LISTING_TEMPLATES: MarketingTemplate[] = [
  'just_listed',
  'open_house',
  'price_improved',
  'just_sold',
];

export const MARKETING_ASPECTS = ['1x1', '4x5', '9x16'] as const;
export type MarketingAspect = (typeof MARKETING_ASPECTS)[number];

/** Default exports for quick post: story + feed. */
export const DEFAULT_POST_ASPECTS: MarketingAspect[] = ['9x16', '1x1'];

/** One-tap commands on the Marketing page (not separate credit SKUs). */
export const QUICK_COMMANDS = [
  'just_listed',
  'open_house',
  'price_improved',
  'just_sold',
] as const;
export type QuickCommand = (typeof QUICK_COMMANDS)[number];

/** All templates selectable in the manual Marketing studio picker. */
export const MANUAL_TEMPLATES: MarketingTemplate[] = [
  ...LISTING_TEMPLATES,
  'brand_card',
];

export const ASPECT_DIMENSIONS: Record<MarketingAspect, { width: number; height: number }> = {
  '1x1': { width: 1080, height: 1080 },
  '4x5': { width: 1080, height: 1350 },
  '9x16': { width: 1080, height: 1920 },
};

export const MARKETING_STATUSES = ['ready', 'scheduled', 'published', 'archived'] as const;
export type MarketingStatus = (typeof MARKETING_STATUSES)[number];

export function normalizeTemplate(value: unknown): MarketingTemplate | null {
  return typeof value === 'string' && (MARKETING_TEMPLATES as readonly string[]).includes(value)
    ? (value as MarketingTemplate)
    : null;
}

export function isListingTemplate(template: MarketingTemplate): boolean {
  return LISTING_TEMPLATES.includes(template);
}

// Legacy tab keys — Copy/Flyer studios removed; posts only.
export const MARKETING_TABS = ['post'] as const;
export type MarketingTab = (typeof MARKETING_TABS)[number];

export function normalizeAspects(values: unknown): MarketingAspect[] {
  if (!Array.isArray(values) || values.length === 0) return [...MARKETING_ASPECTS];
  return values.filter((v): v is MarketingAspect =>
    typeof v === 'string' && (MARKETING_ASPECTS as readonly string[]).includes(v),
  );
}
