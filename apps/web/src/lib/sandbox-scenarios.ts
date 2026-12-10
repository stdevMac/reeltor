export interface ListingData {
  title: string;
  address: string;
  price: string;
  beds: number | null;
  baths: number | null;
  m2: number | null;
  amenities: string[];
  status: string;
  agentName: string;
  /** Optional assistant name so the sandbox preview matches production identity. */
  aiName?: string | null;
}

/**
 * Localized reply templates for the sandbox demo. Strings come from the
 * `sandbox.reply.*` i18n catalog (resolved server-side) and contain
 * `{placeholder}` tokens filled in by `fill()`. This keeps the matcher
 * language-agnostic so the demo answers in the buyer's locale (ES/PT/EN) —
 * the product's core promise — instead of hardcoded English.
 */
export interface ReplyTemplates {
  greeting: string;
  available: string;
  unavailable: string;
  price: string;
  beds: string;
  size: string;
  amenityYes: string;
  amenityCheck: string;
  escalationAsk: string;
  escalationAmenity: string;
  escalationFallback: string;
  fallbackReply: string;
}

export interface SandboxResponse {
  kind: 'answer' | 'escalation';
  buyerReply: string | null;
  escalationPing: string | null;
}

type Vars = Record<string, string | number | null | undefined>;

/**
 * Replace `%token%` placeholders in a template; null/undefined → "".
 * Uses `%…%` rather than `{…}` so the templates can live in the next-intl
 * catalog as plain strings — `t()` would otherwise parse `{token}` as an ICU
 * argument and throw MISSING_VALUE since these are interpolated client-side
 * (the buyer's `%message%` isn't known at server render time).
 */
function fill(template: string, vars: Vars): string {
  return template.replace(/%(\w+)%/g, (_, key: string) => {
    const v = vars[key];
    return v == null ? '' : String(v);
  });
}

function listingVars(l: ListingData, message: string): Vars {
  return {
    title: l.title,
    address: l.address,
    price: l.price,
    beds: l.beds,
    baths: l.baths,
    m2: l.m2,
    status: l.status,
    agentName: l.agentName,
    message,
  };
}

/**
 * The sandbox is the agent's 30-second preview of what buyers will receive, so
 * it must use the SAME identity rules as production: named disclosure when an
 * assistant name exists, unnamed otherwise, opt-out hint always.
 */
export function sandboxSignature(aiName: string | null | undefined): string {
  const name = (aiName ?? '').trim();
  return name ? `\n\n${name}` : '';
}

function answer(text: string, listing?: ListingData): SandboxResponse {
  const signed = listing
    ? text + sandboxSignature(listing.aiName)
    : text;
  return { kind: 'answer', buyerReply: signed, escalationPing: null };
}

function signBuyerReply(
  text: string | null,
  listing: ListingData,
): string | null {
  if (!text) return text;
  return text + sandboxSignature(listing.aiName);
}

/**
 * Amenity slug → localized aliases (EN / es-AR / pt-BR). The sample listing
 * stores amenities as English slugs (e.g. 'balcony'), but the demo chips ask in
 * the buyer's locale ("¿Tiene balcón?", "Tem varanda?"). Without this table the
 * matcher only resolves the English chip, so the flagship "AI answers instantly"
 * moment silently escalated in the launch locales (es-AR/pt-BR). Aliases are
 * lowercased; lookup is substring-based so word forms ("balcones") still hit.
 */
const AMENITY_ALIASES: Record<string, string[]> = {
  balcony: ['balcony', 'balcón', 'balcon', 'varanda'],
  elevator: ['elevator', 'ascensor', 'elevador'],
  laundry: ['laundry', 'lavadero', 'lavarropas', 'lavanderia', 'lavandería'],
  pool: ['pool', 'pileta', 'piscina'],
  garage: ['garage', 'garaje', 'cochera', 'garagem'],
  garden: ['garden', 'jardín', 'jardin', 'jardim'],
  terrace: ['terrace', 'terraza', 'terraço', 'terraco'],
  gym: ['gym', 'gimnasio', 'academia'],
};

/**
 * True when `message` mentions the given amenity slug in any supported locale.
 * Falls back to the bare slug when the slug isn't in the alias table so custom
 * (real-listing) amenities still match on their English term.
 */
export function messageMentionsAmenity(message: string, slug: string): boolean {
  const key = slug.toLowerCase();
  const aliases = AMENITY_ALIASES[key] ?? [key];
  return aliases.some((alias) => message.includes(alias));
}

interface Scenario {
  patterns: RegExp[];
  respond: (
    listing: ListingData,
    message: string,
    tpl: ReplyTemplates,
  ) => SandboxResponse;
}

const SCENARIOS: Scenario[] = [
  {
    patterns: [/\b(hi|hello|hey|hola|oi|olá)\b/i],
    respond: (l, msg, tpl) => answer(fill(tpl.greeting, listingVars(l, msg)), l),
  },
  {
    patterns: [/\b(available|still for sale|todavía|disponible|disponível)\b/i],
    respond: (l, msg, tpl) =>
      l.status === 'active'
        ? answer(fill(tpl.available, listingVars(l, msg)), l)
        : answer(fill(tpl.unavailable, listingVars(l, msg)), l),
  },
  {
    patterns: [
      /\b(discount|less|lower|offer|negoci|descuento|rebaj|desconto|abaixar|come down)\b/i,
      /\b\d+\s*%/,
    ],
    respond: (l, msg, tpl) => ({
      kind: 'escalation',
      buyerReply: null,
      escalationPing: fill(tpl.escalationAsk, listingVars(l, msg)),
    }),
  },
  {
    patterns: [/\b(price|how much|cuánto|cuesta|preço|quanto)\b/i],
    respond: (l, msg, tpl) =>
      l.price
        ? answer(fill(tpl.price, listingVars(l, msg)), l)
        : {
            kind: 'escalation',
            buyerReply: null,
            escalationPing: fill(tpl.escalationAsk, listingVars(l, msg)),
          },
  },
  {
    patterns: [/\b(bed|room|bedroom|dormitorio|habitación|quarto)\b/i],
    respond: (l, msg, tpl) =>
      l.beds != null
        ? answer(fill(tpl.beds, listingVars(l, msg)), l)
        : {
            kind: 'escalation',
            buyerReply: null,
            escalationPing: fill(tpl.escalationAsk, listingVars(l, msg)),
          },
  },
  {
    patterns: [/\b(size|square|m2|metros|área|area)\b/i],
    respond: (l, msg, tpl) =>
      l.m2 != null
        ? answer(fill(tpl.size, listingVars(l, msg)), l)
        : {
            kind: 'escalation',
            buyerReply: null,
            escalationPing: fill(tpl.escalationAsk, listingVars(l, msg)),
          },
  },
  {
    patterns: [
      /\b(visit|see it|showing|tour|visita|ver el|conhecer|agendar)\b/i,
      /\b(saturday|sunday|tomorrow|weekend|sábado|domingo|mañana|amanhã)\b/i,
    ],
    respond: (l, msg, tpl) => ({
      kind: 'escalation',
      buyerReply: null,
      escalationPing: fill(tpl.escalationAsk, listingVars(l, msg)),
    }),
  },
  {
    patterns: [
      /\b(pool|garage|parking|garden|balcony|terrace|laundry|gym|elevator)\b/i,
      /\b(pileta|cochera|jardín|balcón|terraza|lavadero|gimnasio|ascensor)\b/i,
      /\b(piscina|garagem|jardim|varanda|terraço|lavanderia|academia|elevador)\b/i,
    ],
    respond: (l, msg, tpl) => {
      const amenity = msg.toLowerCase();
      const found = l.amenities.some((slug) =>
        messageMentionsAmenity(amenity, slug),
      );
      if (found) return answer(fill(tpl.amenityYes, listingVars(l, msg)), l);
      return {
        kind: 'escalation' as const,
        buyerReply: signBuyerReply(fill(tpl.amenityCheck, listingVars(l, msg)), l),
        escalationPing: fill(tpl.escalationAmenity, listingVars(l, msg)),
      };
    },
  },
  {
    patterns: [
      /\b(mortgage|financing|loan|hipoteca|financiamiento|financiamento)\b/i,
      /\b(legal|contract|contrato|escritura)\b/i,
      /\b(commission|comisión|comissão)\b/i,
    ],
    respond: (l, msg, tpl) => ({
      kind: 'escalation',
      buyerReply: null,
      escalationPing: fill(tpl.escalationAsk, listingVars(l, msg)),
    }),
  },
];

export function matchScenario(
  message: string,
  listing: ListingData,
  tpl: ReplyTemplates,
): SandboxResponse {
  for (const scenario of SCENARIOS) {
    if (scenario.patterns.some((p) => p.test(message))) {
      return scenario.respond(listing, message, tpl);
    }
  }
  return {
    kind: 'escalation',
    buyerReply: signBuyerReply(
      fill(tpl.fallbackReply, listingVars(listing, message)),
      listing,
    ),
    escalationPing: fill(tpl.escalationFallback, listingVars(listing, message)),
  };
}
