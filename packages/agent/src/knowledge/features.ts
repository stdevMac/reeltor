import { tokenize, tokenSet } from '../search-tokens';

export interface FeatureCategory {
  id: string;
  title: string;
  summary: string;
  featureIds: string[];
}

export interface ProductFeature {
  id: string;
  title: string;
  summary: string;
  status: 'shipped' | 'beta' | 'coming_soon';
  plan: 'solo' | 'pro' | 'all';
}

export const FEATURE_CATEGORIES: FeatureCategory[] = [
  {
    id: 'whatsapp-ai',
    title: 'WhatsApp AI assistant',
    summary: '24/7 buyer replies, qualification, and viewing offers.',
    featureIds: ['wa-auto-replies', 'wa-viewing-booking', 'wa-escalation', 'ai-identity', 'voice-replies'],
  },
  {
    id: 'listings',
    title: 'Listings & media',
    summary: 'Import, touch up photos, and generate cinematic listing videos.',
    featureIds: ['listing-import', 'photo-touchup', 'video-generation', 'video-library'],
  },
  {
    id: 'leads',
    title: 'Leads & inbox',
    summary: 'Unified inbox, lead bank, and match scoring.',
    featureIds: ['inbox', 'lead-bank', 'lead-matching'],
  },
  {
    id: 'marketing',
    title: 'Marketing studio',
    summary: 'Branded social posts with AI captions.',
    featureIds: ['marketing-posts', 'marketing-scheduling'],
  },
  {
    id: 'scheduling',
    title: 'Viewing scheduling',
    summary: 'Availability windows and public booking pages.',
    featureIds: ['availability', 'public-booking', 'agenda'],
  },
  {
    id: 'reporting',
    title: 'Reports',
    summary: 'Trailing performance numbers for leads, replies, and viewings.',
    featureIds: ['agent-reports', 'owner-reports'],
  },
  {
    id: 'workspace',
    title: 'Team & growth',
    summary: 'Multi-agent workspaces and the referral loop.',
    featureIds: ['team-workspace', 'referrals'],
  },
];

export const PRODUCT_FEATURES: Record<string, ProductFeature> = {
  'wa-auto-replies': {
    id: 'wa-auto-replies',
    title: 'Automatic WhatsApp replies',
    summary: 'Answers buyer questions about your listings in Spanish, Portuguese, or English.',
    status: 'shipped',
    plan: 'all',
  },
  'wa-viewing-booking': {
    id: 'wa-viewing-booking',
    title: 'AI viewing booking',
    summary: 'Offers open slots and books holds via WhatsApp or your public listing page.',
    status: 'shipped',
    plan: 'all',
  },
  'wa-escalation': {
    id: 'wa-escalation',
    title: 'Smart escalation',
    summary: 'Pulls you in when the AI is unsure or the buyer asks for a human.',
    status: 'shipped',
    plan: 'all',
  },
  'ai-identity': {
    id: 'ai-identity',
    title: 'AI name, tone & questions',
    summary:
      'Set the assistant name and tone it signs replies with, and override the qualification questions it asks.',
    status: 'shipped',
    plan: 'all',
  },
  'voice-replies': {
    id: 'voice-replies',
    title: 'Voice replies',
    summary:
      'Opt-in voice notes (Kokoro, OpenAI-compatible TTS, or ElevenLabs) instead of text on WhatsApp and Telegram, off by default and capped per day.',
    status: 'shipped',
    plan: 'all',
  },
  'listing-import': {
    id: 'listing-import',
    title: 'URL import',
    summary: 'Import listings from supported portals (Zonaprop, Bayut, and more).',
    status: 'shipped',
    plan: 'all',
  },
  'photo-touchup': {
    id: 'photo-touchup',
    title: 'AI photo touch-up',
    summary: 'Enhance listing photos before video generation.',
    status: 'shipped',
    plan: 'all',
  },
  'video-generation': {
    id: 'video-generation',
    title: '6-second listing videos',
    summary: 'Cinematic AI videos from your listing photos with voiceover.',
    status: 'shipped',
    plan: 'all',
  },
  'video-library': {
    id: 'video-library',
    title: 'Video library',
    summary: 'Every render in one place, filtered by queued, processing, ready, or failed.',
    status: 'shipped',
    plan: 'all',
  },
  inbox: {
    id: 'inbox',
    title: 'Unified inbox',
    summary: 'WhatsApp and web chat conversations in one place.',
    status: 'shipped',
    plan: 'all',
  },
  'lead-bank': {
    id: 'lead-bank',
    title: 'Lead bank',
    summary: 'Track buyer preferences, budget, and matched listings.',
    status: 'shipped',
    plan: 'all',
  },
  'lead-matching': {
    id: 'lead-matching',
    title: 'Lead matching campaigns',
    summary: 'Cross-listing match scores and buyer outreach helpers.',
    status: 'shipped',
    plan: 'pro',
  },
  'marketing-posts': {
    id: 'marketing-posts',
    title: 'Marketing post studio',
    summary: 'Generate branded social images with AI captions.',
    status: 'shipped',
    plan: 'all',
  },
  'marketing-scheduling': {
    id: 'marketing-scheduling',
    title: 'Post scheduling reminders',
    summary: 'Schedule a reminder to post — Realtor never publishes to a social network for you.',
    status: 'shipped',
    plan: 'all',
  },
  availability: {
    id: 'availability',
    title: 'Availability editor',
    summary: 'Weekly windows, slot length, buffers, and hold expiry.',
    status: 'shipped',
    plan: 'all',
  },
  'public-booking': {
    id: 'public-booking',
    title: 'Public booking pages',
    summary: 'Buyers book viewings from your listing detail page.',
    status: 'shipped',
    plan: 'all',
  },
  agenda: {
    id: 'agenda',
    title: 'Agenda calendar',
    summary: 'Week or day view of upcoming viewings, with attended / no-show logging.',
    status: 'shipped',
    plan: 'all',
  },
  'agent-reports': {
    id: 'agent-reports',
    title: 'Performance reports',
    summary:
      'Trailing 14, 30, or 90-day lead volume by source, response times, conversion, and no-show rate.',
    status: 'shipped',
    plan: 'all',
  },
  'owner-reports': {
    id: 'owner-reports',
    title: 'Owner reports',
    summary: 'Per-listing opt-in that shares that listing activity with the seller.',
    status: 'shipped',
    plan: 'all',
  },
  'team-workspace': {
    id: 'team-workspace',
    title: 'Team workspace',
    summary:
      'Invite members into a shared brokerage workspace with manager, agent, and viewer roles and optional per-member monthly usage limits.',
    status: 'shipped',
    plan: 'pro',
  },
  referrals: {
    id: 'referrals',
    title: 'Referral program',
    summary:
      'Share your referral link with colleagues to track invited agents and workspace growth.',
    status: 'shipped',
    plan: 'all',
  },
};

export function listFeatureCategories() {
  return FEATURE_CATEGORIES.map(({ id, title, summary, featureIds }) => ({
    id,
    title,
    summary,
    featureCount: featureIds.length,
  }));
}

export function getFeatureById(id: string) {
  return PRODUCT_FEATURES[id] ?? null;
}

/** A hit on the name outranks a hit buried in the prose; features outrank categories. */
const FEATURE_LABEL_WEIGHT = 3;
const FEATURE_SUMMARY_WEIGHT = 1;
const CATEGORY_WEIGHT_FACTOR = 0.5;

export function searchProductKnowledge(query: string, limit = 5) {
  const queryTokens = tokenize(query);
  const hits: Array<{ id: string; title: string; summary: string; score: number }> = [];

  // No usable query keeps the legacy behaviour: the first N catalog entries,
  // features before categories.
  if (queryTokens.length === 0) {
    for (const f of Object.values(PRODUCT_FEATURES)) {
      hits.push({ id: f.id, title: f.title, summary: f.summary, score: 0 });
    }
    for (const c of FEATURE_CATEGORIES) {
      hits.push({ id: c.id, title: c.title, summary: c.summary, score: 0.5 });
    }
    return hits.slice(0, limit);
  }

  const scoreEntry = (labels: string, summary: string, factor: number): number => {
    const labelTokens = tokenSet(labels);
    const summaryTokens = tokenSet(summary);
    let score = 0;
    for (const token of queryTokens) {
      if (labelTokens.has(token)) score += FEATURE_LABEL_WEIGHT;
      else if (summaryTokens.has(token)) score += FEATURE_SUMMARY_WEIGHT;
    }
    return score * factor;
  };

  const ranked: Array<{ hit: (typeof hits)[number]; index: number }> = [];
  let index = 0;
  for (const f of Object.values(PRODUCT_FEATURES)) {
    const score = scoreEntry(`${f.title} ${f.id}`, f.summary, 1);
    if (score > 0) {
      ranked.push({ hit: { id: f.id, title: f.title, summary: f.summary, score }, index });
    }
    index += 1;
  }
  for (const c of FEATURE_CATEGORIES) {
    const score = scoreEntry(`${c.title} ${c.id}`, c.summary, CATEGORY_WEIGHT_FACTOR);
    if (score > 0) {
      ranked.push({ hit: { id: c.id, title: c.title, summary: c.summary, score }, index });
    }
    index += 1;
  }

  // Ties fall back to catalog order so the same query always ranks the same.
  return ranked
    .sort((a, b) => b.hit.score - a.hit.score || a.index - b.index)
    .slice(0, limit)
    .map((x) => x.hit);
}
