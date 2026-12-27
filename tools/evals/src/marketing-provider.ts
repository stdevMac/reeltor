/**
 * promptfoo custom provider for the marketing caption AI component.
 *
 * This deliberately calls the real web caption generator rather than copying
 * its prompt into evals, so parser/fallback/schema changes are exercised by the
 * same promptfoo run the concierge uses.
 */
import {
  OpenRouterClient,
  type LlmClient,
} from '../../../packages/conversation/src/llm-client';
import {
  generateCaption,
  type CaptionInput,
  type CaptionResult,
} from '../../../apps/web/src/lib/marketing/caption';

export interface MarketingCaseVars {
  lang: CaptionInput['lang'];
  template: CaptionInput['template'];
  propertyType?: string;
  addressPublic?: string;
  neighborhood?: string;
  price?: string;
  oldPrice?: string;
  beds?: number | string;
  baths?: number | string;
  m2?: number | string;
  amenities?: string;
  toneSummary?: string;
  agentFocus?: string;
  agentCity?: string;
  openHouseWhen?: string;
  brandHeadline?: string;
  brandCta?: string;
}

export interface MarketingCaseOutput {
  result: CaptionResult;
}

function maybeNumber(value: number | string | undefined): number | undefined {
  if (value === undefined || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function parseAmenities(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  return value
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

export function varsToCaptionInput(vars: MarketingCaseVars): CaptionInput {
  return {
    lang: vars.lang,
    template: vars.template,
    propertyType: vars.propertyType,
    addressPublic: vars.addressPublic,
    neighborhood: vars.neighborhood,
    price: vars.price,
    oldPrice: vars.oldPrice,
    stats: {
      beds: maybeNumber(vars.beds),
      baths: maybeNumber(vars.baths),
      m2: maybeNumber(vars.m2),
    },
    amenities: parseAmenities(vars.amenities),
    toneSummary: vars.toneSummary,
    agentFocus: vars.agentFocus,
    agentCity: vars.agentCity,
    templateInputs: {
      ...(vars.openHouseWhen ? { openHouseWhen: vars.openHouseWhen } : {}),
      ...(vars.brandHeadline ? { brandHeadline: vars.brandHeadline } : {}),
      ...(vars.brandCta ? { brandCta: vars.brandCta } : {}),
    },
  };
}

export async function runMarketingCaptionCase(
  vars: MarketingCaseVars,
  llm: LlmClient,
): Promise<MarketingCaseOutput> {
  return {
    result: await generateCaption(llm, varsToCaptionInput(vars)),
  };
}

class MarketingCaptionProvider {
  private readonly model: string;

  constructor(options: { config?: { model?: string } }) {
    this.model =
      options.config?.model ??
      (process.env.EVAL_MODEL as string | undefined) ??
      'google/gemini-2.5-flash';
  }

  id() {
    return `marketing-caption-${this.model}`;
  }

  async callApi(prompt: string, context?: { vars: MarketingCaseVars }) {
    const llm = new OpenRouterClient({
      apiKey: process.env.OPENROUTER_API_KEY ?? '',
      model: this.model,
    });
    const out = context?.vars
      ? await runMarketingCaptionCase(context.vars, llm)
      : { result: { caption: '', hashtags: [], meta: { fallback: true } } };
    return { output: JSON.stringify(out) };
  }
}

export default MarketingCaptionProvider;
