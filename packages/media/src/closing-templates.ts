import type { Lang } from './voiceover-i18n';

export type ClosingTemplate = 'minimal-dark' | 'gradient' | 'editorial' | 'bold';
export type ClosingAspect = '16:9' | '9:16' | '1:1';

export const CLOSING_TEMPLATES: ClosingTemplate[] = [
  'minimal-dark',
  'gradient',
  'editorial',
  'bold',
];

export const DEFAULT_CLOSING_TEMPLATE: ClosingTemplate = 'minimal-dark';

export function isClosingTemplate(v: unknown): v is ClosingTemplate {
  return typeof v === 'string' && (CLOSING_TEMPLATES as string[]).includes(v);
}

export const ASPECT_DIMENSIONS: Record<
  ClosingAspect,
  { width: number; height: number }
> = {
  '16:9': { width: 1920, height: 1080 },
  '9:16': { width: 1080, height: 1920 },
  '1:1': { width: 1080, height: 1080 },
};

export interface TemplateStyle {
  /** Opaque CSS background (solid color or gradient). NEVER translucent. */
  background: string;
  /** Card panel background (opaque). */
  panelBackground: string;
  /** Panel border. */
  panelBorder: string;
  /** Default accent (overridden by the agent palette primary if present). */
  accent: string;
  /** Primary text color. */
  textColor: string;
  /** Secondary/muted text color. */
  mutedColor: string;
}

/** Localized closing-card call-to-action, keyed by voiceover language. */
export const CLOSING_CTA: Record<Lang, string> = {
  en: 'Schedule a Viewing',
  // Reads the same in Argentina, Mexico and Spain.
  es: 'Coordinemos una visita',
  pt: 'Agende uma visita',
};

export const TEMPLATE_STYLES: Record<ClosingTemplate, TemplateStyle> = {
  'minimal-dark': {
    background: '#12121c',
    panelBackground: '#1c1c28',
    panelBorder: '2px solid rgba(255,255,255,0.14)',
    accent: '#FFD580',
    textColor: '#ffffff',
    mutedColor: '#b8b8c4',
  },
  gradient: {
    background: 'linear-gradient(135deg, #1a1140 0%, #3a1f6b 100%)',
    panelBackground: '#241858',
    panelBorder: '2px solid rgba(255,255,255,0.18)',
    accent: '#FFD580',
    textColor: '#ffffff',
    mutedColor: '#cfc6ec',
  },
  editorial: {
    background: '#f5f1e8',
    panelBackground: '#ffffff',
    panelBorder: '2px solid #1b1b1b',
    accent: '#1b1b1b',
    textColor: '#1b1b1b',
    mutedColor: '#5a5a5a',
  },
  bold: {
    background: '#0b0b0b',
    panelBackground: '#161616',
    panelBorder: '3px solid #FFD580',
    accent: '#FFD580',
    textColor: '#ffffff',
    mutedColor: '#c9c9c9',
  },
};
