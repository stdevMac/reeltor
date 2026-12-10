// apps/web/src/content/competitors.ts
import type { MarketCode } from '@reeltor/listings';
import type { Locale } from '@reeltor/i18n';

/**
 * Comparison-page registry.
 *
 * THE HONESTY RULE IS A TEST, NOT A GUIDELINE. Realtor and every competitor
 * answer the SAME closed capability list, and competitors.test.ts fails the
 * build unless each competitor is better than Realtor on at least one of them.
 * A page that claims total superiority converts worse and invites a complaint
 * from the vendor, so we make it impossible to ship one.
 *
 * MARKET-KEYED, NOT ARGENTINA-KEYED. Local competitor sets differ per market.
 * A visitor in the UAE must never be shown Argentine CRMs, and adding a UK
 * competitor must be a registry entry rather than a code change.
 *
 * PRICES ARE QUOTED, NEVER INFERRED. Every pricing claim carries the URL it
 * came from and the date it was observed, because these pages are exactly the
 * ones a competitor reads. When a vendor publishes no self-serve price we say
 * so (`kind: 'not_published'`) instead of guessing.
 */

export type LocalizedText = Record<Locale, string>;

/** The closed capability list both sides answer. Order is display order. */
export const COMPARISON_CAPABILITIES = [
  'aiWhatsapp',
  'listingVideo',
  'portalImport',
  'portalPublish',
  'backOffice',
  'agentWebsite',
  'multiLocale',
] as const;
export type ComparisonCapability = (typeof COMPARISON_CAPABILITIES)[number];

/** `partial` means "some of it, with a caveat the page states in prose". */
export type CapabilitySupport = 'yes' | 'partial' | 'no';

export type CompetitorPricing =
  | {
      kind: 'published';
      display: LocalizedText;
      sourceUrl: string;
      /** ISO date the sourceUrl was actually read. Re-check before editing. */
      observedOn: string;
    }
  | { kind: 'not_published'; sourceUrl: string; observedOn: string };

export interface CompetitorEntry {
  slug: string;
  name: string;
  /** Markets where the vendor actually sells. Never a guess. */
  markets: MarketCode[];
  capabilities: Record<ComparisonCapability, CapabilitySupport>;
  pricing: CompetitorPricing;
  summary: LocalizedText;
  reeltorAdvantages: LocalizedText[];
  /** Mandatory. The test fails on an empty array. */
  competitorAdvantages: LocalizedText[];
  chooseThemWhen: LocalizedText;
  chooseUsWhen: LocalizedText;
}

/**
 * Realtor's own answers. `no` on portalPublish and backOffice is deliberate and
 * true: we import listings, we do not syndicate them back out, and we are not a
 * brokerage back office. Softening either one would break the honesty test,
 * which is the point.
 */
export const REALTOR_CAPABILITIES: Record<ComparisonCapability, CapabilitySupport> = {
  aiWhatsapp: 'yes',
  listingVideo: 'yes',
  portalImport: 'yes',
  portalPublish: 'no',
  backOffice: 'no',
  agentWebsite: 'partial',
  multiLocale: 'yes',
};

export const COMPETITORS: CompetitorEntry[] = [
  {
    slug: 'tokko-broker',
    name: 'Tokko Broker',
    markets: ['AR', 'MX', 'ES'],
    capabilities: {
      aiWhatsapp: 'no',
      listingVideo: 'no',
      portalImport: 'partial',
      portalPublish: 'yes',
      backOffice: 'yes',
      agentWebsite: 'yes',
      multiLocale: 'partial',
    },
    pricing: {
      kind: 'not_published',
      sourceUrl: 'https://www.tokkobroker.com/precios',
      observedOn: '2026-07-24',
    },
    summary: {
      en: 'Tokko Broker is a real-estate CRM built for brokerage operations: property and contact records, portal publishing, an agent website and commission reporting. Realtor is not a CRM. It answers the WhatsApp your CRM never opens, and turns listing photos into video.',
      'es-AR':
        'Tokko Broker es un CRM inmobiliario pensado para la operación de la inmobiliaria: fichas de propiedades y contactos, publicación en portales, sitio web y reportes de comisiones. Realtor no es un CRM. Contesta el WhatsApp que tu CRM nunca abre y convierte las fotos de la propiedad en video.',
      'pt-BR':
        'O Tokko Broker é um CRM imobiliário voltado à operação da imobiliária: fichas de imóveis e contatos, publicação em portais, site próprio e relatórios de comissão. O Realtor não é um CRM. Ele responde o WhatsApp que o seu CRM nunca abre e transforma as fotos do imóvel em vídeo.',
    },
    reeltorAdvantages: [
      {
        en: 'A buyer who writes at 22:40 gets a grounded answer about that listing, not a form. Tokko records the lead; it does not reply to it.',
        'es-AR':
          'Un comprador que escribe a las 22:40 recibe una respuesta concreta sobre esa propiedad, no un formulario. Tokko registra el lead; no lo contesta.',
        'pt-BR':
          'Um comprador que escreve às 22:40 recebe uma resposta concreta sobre aquele imóvel, não um formulário. O Tokko registra o lead; ele não responde.',
      },
      {
        en: 'Listing video from the photos you already published, in minutes, without a videographer.',
        'es-AR':
          'Video de la propiedad a partir de las fotos que ya publicaste, en minutos, sin contratar un videasta.',
        'pt-BR':
          'Vídeo do imóvel a partir das fotos que você já publicou, em minutos, sem contratar um videomaker.',
      },
    ],
    competitorAdvantages: [
      {
        en: 'Tokko publishes out to the portals. Realtor only reads them. If one tool has to push your listings to Zonaprop and Argenprop, that tool is Tokko.',
        'es-AR':
          'Tokko publica hacia los portales. Realtor solo los lee. Si una sola herramienta tiene que subir tus propiedades a Zonaprop y Argenprop, esa herramienta es Tokko.',
        'pt-BR':
          'O Tokko publica nos portais. O Realtor apenas os lê. Se uma única ferramenta precisa subir seus imóveis para os portais, essa ferramenta é o Tokko.',
      },
      {
        en: 'Brokerage back office: commission splits, office reporting and an agent website builder. Realtor has none of that and is not planning to.',
        'es-AR':
          'Back office de la inmobiliaria: reparto de comisiones, reportes de oficina y armado del sitio web. Realtor no tiene nada de eso y no lo planea.',
        'pt-BR':
          'Back office da imobiliária: divisão de comissões, relatórios do escritório e construtor de site. O Realtor não tem nada disso e não pretende ter.',
      },
    ],
    chooseThemWhen: {
      en: 'Choose Tokko Broker if your bottleneck is running the office: syndicating listings, splitting commissions and reporting to owners.',
      'es-AR':
        'Elegí Tokko Broker si tu cuello de botella es la operación: publicar en portales, repartir comisiones y reportarle al propietario.',
      'pt-BR':
        'Escolha o Tokko Broker se o seu gargalo é tocar o escritório: publicar em portais, dividir comissões e prestar contas ao proprietário.',
    },
    chooseUsWhen: {
      en: 'Choose Realtor if your bottleneck is response time: enquiries arriving on WhatsApp faster than anyone can answer them.',
      'es-AR':
        'Elegí Realtor si tu cuello de botella es el tiempo de respuesta: consultas que llegan por WhatsApp más rápido de lo que alguien puede contestarlas.',
      'pt-BR':
        'Escolha o Realtor se o seu gargalo é o tempo de resposta: consultas chegando pelo WhatsApp mais rápido do que alguém consegue responder.',
    },
  },
  {
    slug: 'xintel',
    name: 'Xintel',
    markets: ['AR'],
    capabilities: {
      aiWhatsapp: 'no',
      listingVideo: 'no',
      portalImport: 'partial',
      portalPublish: 'yes',
      backOffice: 'yes',
      agentWebsite: 'yes',
      multiLocale: 'no',
    },
    pricing: {
      kind: 'not_published',
      sourceUrl: 'https://www.xintel.com.ar/',
      observedOn: '2026-07-24',
    },
    summary: {
      en: 'Xintel bundles a real-estate CRM with a built and hosted agency website and portal publishing. Realtor replaces none of that. It adds the 24/7 answering layer on top of whatever site and CRM you already run.',
      'es-AR':
        'Xintel combina un CRM inmobiliario con el sitio web de la inmobiliaria, armado y hosteado, más publicación en portales. Realtor no reemplaza nada de eso. Agrega la capa que contesta 24/7 sobre el sitio y el CRM que ya tenés.',
      'pt-BR':
        'A Xintel junta um CRM imobiliário com o site da imobiliária, construído e hospedado, mais publicação em portais. O Realtor não substitui nada disso. Ele acrescenta a camada que responde 24 horas sobre o site e o CRM que você já usa.',
    },
    reeltorAdvantages: [
      {
        en: 'The AI reads your own listings and answers in the buyer language, then hands you the ambiguous ones on your personal WhatsApp.',
        'es-AR':
          'La IA lee tus propias propiedades y contesta en el idioma del comprador, y te pasa las dudosas a tu WhatsApp personal.',
        'pt-BR':
          'A IA lê os seus próprios imóveis e responde no idioma do comprador, e te repassa as ambíguas no seu WhatsApp pessoal.',
      },
      {
        en: 'Works in Spanish, Portuguese and English, so a foreign buyer is not a lost lead.',
        'es-AR':
          'Funciona en español, portugués e inglés, así un comprador del exterior no es un lead perdido.',
        'pt-BR':
          'Funciona em espanhol, português e inglês, então um comprador estrangeiro não vira um lead perdido.',
      },
    ],
    competitorAdvantages: [
      {
        en: 'Xintel builds and hosts the agency website for you. Realtor gives you a public storefront page per agent, which is far less.',
        'es-AR':
          'Xintel te arma y hostea el sitio de la inmobiliaria. Realtor te da una página pública por agente, que es mucho menos.',
        'pt-BR':
          'A Xintel constrói e hospeda o site da imobiliária. O Realtor entrega uma página pública por corretor, que é bem menos.',
      },
      {
        en: 'It has been serving Argentine agencies for far longer, with local phone support and portal integrations Realtor does not attempt.',
        'es-AR':
          'Lleva mucho más tiempo trabajando con inmobiliarias argentinas, con soporte telefónico local e integraciones de portales que Realtor no intenta.',
        'pt-BR':
          'Atende imobiliárias argentinas há muito mais tempo, com suporte telefônico local e integrações de portais que o Realtor nem tenta.',
      },
    ],
    chooseThemWhen: {
      en: 'Choose Xintel if you still need the website, the listing load and the office system in one supplier.',
      'es-AR':
        'Elegí Xintel si todavía necesitás el sitio web, la carga de propiedades y el sistema de oficina en un solo proveedor.',
      'pt-BR':
        'Escolha a Xintel se você ainda precisa do site, da carga de imóveis e do sistema do escritório em um único fornecedor.',
    },
    chooseUsWhen: {
      en: 'Choose Realtor if the site and the CRM are fine and the problem is that nobody answers WhatsApp after 19:00.',
      'es-AR':
        'Elegí Realtor si el sitio y el CRM están bien y el problema es que nadie contesta el WhatsApp después de las 19:00.',
      'pt-BR':
        'Escolha o Realtor se o site e o CRM já estão bem e o problema é que ninguém responde o WhatsApp depois das 19:00.',
    },
  },
];

/** Competitors present in a given market. Empty is a valid, non-error answer. */
export function competitorsForMarket(market: MarketCode): CompetitorEntry[] {
  return COMPETITORS.filter((c) => c.markets.includes(market));
}

export function competitorBySlug(slug: string): CompetitorEntry | null {
  return COMPETITORS.find((c) => c.slug === slug) ?? null;
}

/** Every slug, for generateStaticParams and the sitemap. */
export function competitorSlugs(): string[] {
  return COMPETITORS.map((c) => c.slug);
}
