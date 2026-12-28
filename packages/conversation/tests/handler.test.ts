import { describe, expect, it } from 'vitest';
import type { Listing } from '@reeltor/db';
import { buildNoModelFallbackReply, handleInbound } from '../src/handler';
import { FakeLlmClient } from '../src/llm-client';
import { buildPrompt, type HistoryEntry } from '../src/build-prompt';
import { PROMPT_VERSION } from '../src/build-prompt';

function makeListing(): Listing {
  return {
    id: 'l1',
    userId: 'u1',
    orgId: null,
    slug: 'recoleta-3-amb',
    title: null,
    status: 'active',
    addressFull: 'Av. Santa Fe 1234, Recoleta',
    addressPublicPart: 'Recoleta, CABA',
    priceCents: 28_000_000,
    currency: 'USD',
    beds: 3,
    baths: 2,
    m2: 78,
    m2Covered: null,
    market: null,
    fees: [],
    propertyType: null,
    operationType: null,
    lat: null,
    lng: null,
    neighborhood: null,
    parkingSpots: null,
    floor: null,
    age: null,
    orientation: null,
    disposition: null,
    publicSlug: null,
    amenities: [],
    descriptionLong: null,
    notes: null,
    fieldVisibility: {},
    isSample: false,
    isDemo: false,
    acceptsViewings: false,
    rentalRequirements: null,
    ownerReportEnabled: false,
    isPublished: true,
    publishedAt: new Date('2026-01-01T00:00:00Z'),
    createdAt: new Date(),
    updatedAt: new Date(),
  } as Listing;
}

function jsonAnswer(answer: string, confidence = 0.9) {
  return JSON.stringify({
    answer,
    confidence,
    mustEscalate: false,
    escalationReason: null,
  });
}

function jsonEscalate(reason: string) {
  return JSON.stringify({
    answer: null,
    confidence: 0.2,
    mustEscalate: true,
    escalationReason: reason,
  });
}

describe('handleInbound', () => {
  it('answers a simple ES enquiry with first-contact identification prepended', async () => {
    const llm = new FakeLlmClient(
      jsonAnswer('Sí, todavía está disponible.'),
    );
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: 'Ana',
      buyerMessage: '¿está disponible?',
      llm,
    });
    expect(action.kind).toBe('answer');
    if (action.kind !== 'answer') throw new Error('expected answer');
    expect(action.locale).toBe('es');
    // First-person AI self-ID: clearly states "soy el asistente de IA de {agent}" (PRODUCT.md).
    expect(action.text).toMatch(/soy el asistente de IA de Camila/i);
    expect(action.text).toContain('Sí, todavía está disponible.');
    // First-contact opt-out hint MUST appear (compliance with PRODUCT.md).
    expect(action.text).toContain('BAJA');
    expect(llm.calls[0]?.system).toContain('Spanish (Argentina)');
  });

  it('PT first-contact reply includes the SAIR opt-out hint', async () => {
    const llm = new FakeLlmClient(jsonAnswer('Sim, ainda está disponível.'));
    const action = await handleInbound({
      agentName: 'João',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: null,
      buyerMessage: 'ainda está disponível?',
      llm,
    });
    if (action.kind !== 'answer') throw new Error('expected answer');
    expect(action.locale).toBe('pt');
    expect(action.text).toContain('SAIR');
    // First-person AI self-ID in pt-BR: clearly states "sou o assistente de IA de {agent}" (PRODUCT.md).
    expect(action.text).toMatch(/sou o assistente de IA de João/i);
  });

  it('answers an EN enquiry and uses the EN identification template', async () => {
    const llm = new FakeLlmClient(jsonAnswer('Yes — still available.'));
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: null,
      buyerMessage: 'is this still available?',
      llm,
    });
    if (action.kind !== 'answer') throw new Error('expected answer');
    expect(action.locale).toBe('en');
    // First-person AI self-ID: clearly states "I'm {agent}'s AI assistant" (PRODUCT.md).
    expect(action.text).toMatch(/I'm Camila's AI assistant/i);
  });

  it('formats listing prices in the buyer locale (en → comma grouping) (KB-5)', async () => {
    const llm = new FakeLlmClient(jsonAnswer('Yes, still available.'));
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: null,
      buyerMessage: 'hi, how much is this and is it still available?',
      llm,
      toneSummary: null,
    });
    expect(action.kind).toBe('answer');
    // 'hi … how much … available' detects as English → price grouped with commas.
    expect(llm.calls[0]!.user).toContain('price: USD 280,000');
  });

  it('does NOT prepend identification on subsequent messages', async () => {
    const llm = new FakeLlmClient(jsonAnswer('Sí, jueves a las 4.'));
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [
        { who: 'buyer', text: '¿está disponible?' },
        { who: 'ai', text: 'Sí.' },
      ],
      buyerName: 'Ana',
      buyerMessage: '¿jueves a las 4?',
      llm,
    });
    if (action.kind !== 'answer') throw new Error('expected answer');
    expect(action.text).toBe('Sí, jueves a las 4.');
    // Thread already has a prior AI reply — no identification prepended.
    expect(action.text).not.toMatch(/asistente de IA|AI assistant/i);
  });

  // History that only has buyer + agent entries but no prior 'ai' entry is still
  // a first-turn — the first-person AI self-ID must appear.
  it('prepends identification when history has only buyer entries and no prior AI reply', async () => {
    const llm = new FakeLlmClient(jsonAnswer('Sí, está disponible.'));
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [
        { who: 'buyer', text: 'Hola' },
        // 'agent' entry (e.g. an agent manually replied before AI kicks in) —
        // still no prior AI reply, so this is still a first AI turn.
        { who: 'agent', text: 'Hola, ¿en qué te ayudo?' },
      ],
      buyerName: 'Ana',
      buyerMessage: '¿está disponible la propiedad?',
      llm,
    });
    if (action.kind !== 'answer') throw new Error('expected answer');
    // The AI is replying for the first time — first-person self-ID must appear.
    expect(action.text).toMatch(/soy el asistente de IA de Camila/i);
  });

  it('escalates when mustEscalate=true', async () => {
    const llm = new FakeLlmClient(jsonEscalate('price negotiation'));
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: 'Ana',
      buyerMessage: '¿hacés 5% off?',
      llm,
    });
    expect(action.kind).toBe('escalate');
    if (action.kind !== 'escalate') throw new Error('expected escalate');
    expect(action.reason).toBe('price negotiation');
  });

  it('escalates when confidence is below threshold', async () => {
    const llm = new FakeLlmClient(jsonAnswer('not sure', 0.4));
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: null,
      buyerMessage: 'is this above the 50th floor?',
      llm,
    });
    if (action.kind !== 'escalate') throw new Error('expected escalate');
    expect(action.reason).toMatch(/low_confidence/);
  });

  it('escalates when LLM returns malformed JSON', async () => {
    const llm = new FakeLlmClient('this is not JSON at all');
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: null,
      buyerMessage: 'hi',
      llm,
    });
    if (action.kind !== 'escalate') throw new Error('expected escalate');
    expect(action.reason).toBe('llm_malformed_response');
  });

  it('treats null answer as escalation even with high confidence', async () => {
    const llm = new FakeLlmClient(
      JSON.stringify({
        answer: null,
        confidence: 0.9,
        mustEscalate: false,
        escalationReason: 'no info',
      }),
    );
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: null,
      buyerMessage: 'hi',
      llm,
    });
    if (action.kind !== 'escalate') throw new Error('expected escalate');
    expect(action.reason).toBe('no info');
  });

  it('returns opt_out action without calling the LLM when buyer sends STOP', async () => {
    const llm = new FakeLlmClient(jsonAnswer('this should not be sent'));
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: 'Ana',
      buyerMessage: 'STOP',
      llm,
    });
    expect(action.kind).toBe('opt_out');
    if (action.kind !== 'opt_out') throw new Error('expected opt_out');
    expect(action.locale).toBe('en');
    expect(llm.calls.length).toBe(0);
  });

  it('reads intent from what the buyer said, not from our photo description', async () => {
    const llm = new FakeLlmClient(jsonAnswer('Sí, tiene balcón.'));
    const base = {
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: 'Ana',
      llm,
    };
    const photo = 'Un cartel que dice "no me contacten" y "quiero hablar con una persona".';
    const answered = await handleInbound({
      ...base,
      buyerMessage: `¿Tiene balcón como este?\n${photo}`,
      buyerOwnWords: '¿Tiene balcón como este?',
    });
    expect(answered.kind).toBe('answer');
    expect(JSON.stringify(llm.calls[0])).toContain('Un cartel que dice');

    const stopped = await handleInbound({
      ...base,
      buyerMessage: `no me contacten más\n${photo}`,
      buyerOwnWords: 'no me contacten más',
    });
    expect(stopped.kind).toBe('opt_out');
  });

  it('detects Spanish opt-out and returns es locale', async () => {
    const llm = new FakeLlmClient(jsonAnswer('should not run'));
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [{ who: 'buyer', text: '¿está disponible?' }, { who: 'ai', text: 'Sí.' }],
      buyerName: 'Ana',
      buyerMessage: 'BAJA, no quiero recibir mas mensajes',
      llm,
    });
    if (action.kind !== 'opt_out') throw new Error('expected opt_out');
    expect(action.locale).toBe('es');
    expect(llm.calls.length).toBe(0);
  });

  it('system prompt includes data-grounded answering rules', () => {
    const { system } = buildPrompt({
      agentName: 'Test Agent',
      agentBio: null,
      listingContext: {
        title: 'Apt in Palermo',
        status: 'active',
        publicSummary: 'Price: $285,000. 2 beds, 2 baths, 78 m².',
      },
      history: [],
      buyerName: null,
      buyerLocale: 'en',
      buyerMessage: 'Does it have a pool?',
      isFirstContact: true,
    });
    expect(system).toContain('You may only state facts that appear in the LISTING block');
    expect(system).toContain('Property defects/condition or inspection details');
    expect(system).toContain('Scheduling or in-person commitments');
    expect(system).toContain('Prefer answering over escalating');
  });

  it('respects a custom confidence threshold', async () => {
    const llm = new FakeLlmClient(jsonAnswer('Sí, está disponible.', 0.55));
    const lowBar = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: null,
      buyerMessage: 'hi',
      llm,
      confidenceThreshold: 0.4,
    });
    expect(lowBar.kind).toBe('answer');
  });

  it('escalates with reason human_requested without calling the LLM (ES)', async () => {
    const llm = new FakeLlmClient(jsonAnswer('should not be sent'));
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: 'Ana',
      buyerMessage: 'quiero hablar con una persona',
      llm,
    });
    expect(action.kind).toBe('escalate');
    if (action.kind !== 'escalate') throw new Error('expected escalate');
    expect(action.reason).toBe('human_requested');
    expect(llm.calls).toHaveLength(0);
  });

  it('escalates with reason human_requested for an EN phrase without the LLM', async () => {
    const llm = new FakeLlmClient(jsonAnswer('should not be sent'));
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: null,
      buyerMessage: 'can i talk to a real person please',
      llm,
    });
    if (action.kind !== 'escalate') throw new Error('expected escalate');
    expect(action.reason).toBe('human_requested');
    expect(llm.calls).toHaveLength(0);
  });

  it('uses agentMarketLocale as the tiebreaker for an ambiguous one-word message', async () => {
    const llm = new FakeLlmClient(jsonAnswer('Sim, disponível.'));
    const action = await handleInbound({
      agentName: 'João',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: null,
      buyerMessage: 'ok',
      llm,
      agentMarketLocale: 'pt',
    });
    if (action.kind !== 'answer') throw new Error('expected answer');
    expect(action.locale).toBe('pt');
    expect(llm.calls[0]?.system).toContain('Brazilian Portuguese');
  });

  it('passes a responseSchema to the LLM (regression against accidental removal)', async () => {
    const llm = new FakeLlmClient(jsonAnswer('Sí.'));
    await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: null,
      buyerMessage: '¿está disponible?',
      llm,
    });
    expect(llm.calls[0]?.responseSchema).toBeDefined();
    expect(llm.calls[0]?.maxTokens).toBe(1024);
  });

  // T16: channel threads through handleInbound → buildPrompt.
  it("threads channel:'web' through to the system prompt (web opener)", async () => {
    const llm = new FakeLlmClient(jsonAnswer('Sí, está disponible.'));
    await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: null,
      buyerMessage: '¿está disponible?',
      llm,
      channel: 'web',
    });
    expect(llm.calls[0]?.system).toContain("on the agent's public listing page");
    expect(llm.calls[0]?.system).not.toContain(
      'WhatsApp assistant for buyer enquiries',
    );
  });

  it("defaults channel to 'whatsapp' (system prompt keeps the WhatsApp opener)", async () => {
    const llm = new FakeLlmClient(jsonAnswer('Sí, está disponible.'));
    await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: null,
      buyerMessage: '¿está disponible?',
      llm,
    });
    expect(llm.calls[0]?.system).toContain(
      'WhatsApp assistant for buyer enquiries',
    );
  });

  // Web first-contact must get the SAME deterministic self-ID prepend the
  // WhatsApp path uses — compliance (AI audit P0) must not depend on the LLM
  // obeying a prompt line on the channel this program introduces.
  it("web channel: first-contact reply BEGINS WITH the deterministic self-ID line (ES)", async () => {
    const llm = new FakeLlmClient(jsonAnswer('Sí, todavía está disponible.'));
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: 'Ana',
      buyerMessage: '¿está disponible?',
      llm,
      channel: 'web',
    });
    if (action.kind !== 'answer') throw new Error('expected answer');
    expect(action.locale).toBe('es');
    // Identical to the WhatsApp first-contact prepend: same identify line + opt-out hint.
    expect(action.text.startsWith('Hola, soy el asistente de IA de Camila')).toBe(
      true,
    );
    expect(action.text).toMatch(/soy el asistente de IA de Camila/i);
    expect(action.text).toContain('Sí, todavía está disponible.');
    expect(action.text).toContain('BAJA');
  });

  it("web channel: first-contact reply uses the EN identification template", async () => {
    const llm = new FakeLlmClient(jsonAnswer('Yes — still available.'));
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: null,
      buyerMessage: 'is this still available?',
      llm,
      channel: 'web',
    });
    if (action.kind !== 'answer') throw new Error('expected answer');
    expect(action.locale).toBe('en');
    expect(action.text).toMatch(/I'm Camila's AI assistant/i);
    expect(action.text).toContain('STOP');
  });

  it("web channel: NON-first-contact reply does NOT get the prepend (parity with WhatsApp)", async () => {
    const llm = new FakeLlmClient(jsonAnswer('Sí, jueves a las 4.'));
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [
        { who: 'buyer', text: '¿está disponible?' },
        { who: 'ai', text: 'Sí.' },
      ],
      buyerName: 'Ana',
      buyerMessage: '¿jueves a las 4?',
      llm,
      channel: 'web',
    });
    if (action.kind !== 'answer') throw new Error('expected answer');
    // Thread already has a prior AI reply — no identification prepended.
    expect(action.text).toBe('Sí, jueves a las 4.');
    expect(action.text).not.toMatch(/asistente de IA|AI assistant/i);
  });
});

// Flash-default + Pro-escalation routing (PRICING.md §5). The default (Flash)
// model answers; the stronger (Pro) model is consulted ONLY when Flash is
// merely uncertain — never when Flash deliberately flags a human escalation.
// A non-first-contact history is used so action.text equals the raw answer
// (no identification prefix) for clean assertions.
describe('handleInbound — model escalation (Flash → Pro)', () => {
  const priorTurn: HistoryEntry[] = [
    { who: 'buyer', text: 'hola' },
    { who: 'ai', text: 'Hola, ¿en qué te ayudo?' },
  ];

  function base(llm: FakeLlmClient, escalationLlm?: FakeLlmClient) {
    return {
      agentName: 'Camila',
      agentBio: null,
      listing: { ...makeListing(), parkingSpots: 1 },
      history: priorTurn,
      buyerName: 'Ana',
      buyerMessage: '¿tiene cochera?',
      llm,
      escalationLlm,
    };
  }

  it('re-asks the escalation model when the default is low-confidence, and returns its answer', async () => {
    const flash = new FakeLlmClient(jsonAnswer('No estoy seguro.', 0.4)); // below 0.6
    const pro = new FakeLlmClient(jsonAnswer('Sí, tiene una cochera fija.', 0.95));
    const action = await handleInbound(base(flash, pro));
    if (action.kind !== 'answer') throw new Error('expected answer');
    expect(action.text).toBe('Sí, tiene una cochera fija.');
    expect(flash.calls.length).toBe(1);
    expect(pro.calls.length).toBe(1); // Pro consulted exactly once
    // Telemetry must account for BOTH billed legs, not just the escalation call.
    expect(action.aiMeta!.llmCalls).toBe(2);
    expect(action.aiMeta!.attempts).toBe(2); // 1 (flash) + 1 (pro), summed
  });

  it('does NOT consult the escalation model when the default is already confident', async () => {
    const flash = new FakeLlmClient(jsonAnswer('Sí, tiene cochera.', 0.9));
    const pro = new FakeLlmClient(jsonAnswer('unused', 0.95));
    const action = await handleInbound(base(flash, pro));
    if (action.kind !== 'answer') throw new Error('expected answer');
    expect(action.text).toBe('Sí, tiene cochera.');
    expect(pro.calls.length).toBe(0); // Pro never touched on a confident answer
    expect(action.aiMeta!.llmCalls).toBe(1); // single billed leg
  });

  it('does NOT consult the escalation model on a deliberate mustEscalate (not uncertainty)', async () => {
    const flash = new FakeLlmClient(jsonEscalate('price_negotiation'));
    const pro = new FakeLlmClient(jsonAnswer('unused', 0.95));
    const action = await handleInbound(base(flash, pro));
    expect(action.kind).toBe('escalate');
    expect(pro.calls.length).toBe(0);
  });

  it('escalates to a human when both the default and the escalation model are uncertain', async () => {
    const flash = new FakeLlmClient(jsonAnswer('Quizá.', 0.3));
    const pro = new FakeLlmClient(jsonAnswer('No tengo el dato.', 0.35));
    const action = await handleInbound(base(flash, pro));
    expect(action.kind).toBe('escalate');
    expect(pro.calls.length).toBe(1);
  });

  it('retries the escalation model when the default returns malformed JSON', async () => {
    const flash = new FakeLlmClient('not json at all');
    const pro = new FakeLlmClient(jsonAnswer('Sí, tiene cochera.', 0.9));
    const action = await handleInbound(base(flash, pro));
    if (action.kind !== 'answer') throw new Error('expected answer');
    expect(action.text).toBe('Sí, tiene cochera.');
    expect(pro.calls.length).toBe(1);
  });

  it('preserves prior behaviour (escalates) when no escalation model is configured', async () => {
    const flash = new FakeLlmClient(jsonAnswer('No sé.', 0.4));
    const action = await handleInbound(base(flash)); // escalationLlm undefined
    expect(action.kind).toBe('escalate');
  });
});

describe('handleInbound — send_photos (C2)', () => {
  it('returns send_photos action when sendPhotos:true and mustEscalate:false', async () => {
    const llm = new FakeLlmClient(
      JSON.stringify({
        answer: 'Te paso un par de fotos',
        confidence: 0.9,
        mustEscalate: false,
        escalationReason: null,
        sendPhotos: true,
      }),
    );
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [{ who: 'buyer', text: '¿tenés fotos?' }, { who: 'ai', text: 'Sí.' }],
      buyerName: 'Ana',
      buyerMessage: 'mandame algunas fotos',
      llm,
    });
    expect(action.kind).toBe('send_photos');
    if (action.kind !== 'send_photos') throw new Error('expected send_photos');
    expect(action.count).toBe(2);
    expect(action.caption).toBe('Te paso un par de fotos');
    expect(action.locale).toBe('es');
  });

  // Compliance (AI-audit P0): the FIRST AI outbound must self-identify even when
  // it's a photo send. The caption rides on the first image (engine.ts), so the
  // self-ID + opt-out hint must be prepended to it on first contact.
  it('first-contact send_photos prepends the AI self-ID + opt-out hint to the caption', async () => {
    const llm = new FakeLlmClient(
      JSON.stringify({
        answer: 'Te paso un par de fotos',
        confidence: 0.9,
        mustEscalate: false,
        escalationReason: null,
        sendPhotos: true,
      }),
    );
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [], // first contact
      buyerName: 'Ana',
      buyerMessage: 'mandame algunas fotos',
      agentMarketLocale: 'es',
      llm,
    });
    if (action.kind !== 'send_photos') throw new Error('expected send_photos');
    expect(action.caption).toMatch(/soy el asistente de IA de Camila/i);
    expect(action.caption).toContain('Te paso un par de fotos');
    expect(action.caption).toContain('BAJA');
  });

  it('first-contact send_photos with no caption still carries the self-ID disclosure', async () => {
    const llm = new FakeLlmClient(
      JSON.stringify({
        answer: null,
        confidence: 0.9,
        mustEscalate: false,
        escalationReason: null,
        sendPhotos: true,
      }),
    );
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [], // first contact
      buyerName: 'Ana',
      buyerMessage: 'fotos?',
      agentMarketLocale: 'es',
      llm,
    });
    if (action.kind !== 'send_photos') throw new Error('expected send_photos');
    expect(action.caption).toMatch(/soy el asistente de IA de Camila/i);
    expect(action.caption).toContain('BAJA');
    // An empty answer must not leave a triple-newline gap in the caption.
    expect(action.caption).not.toMatch(/\n\n\n/);
  });

  it('sendPhotos:true with null answer short-circuits soft-miss and does NOT call escalationLlm', async () => {
    // Primary (Flash) is "uncertain" by the old definition (answer:null, confidence<0.6),
    // but sendPhotos:true is a VALID decision — it must NOT be treated as a soft miss.
    const primary = new FakeLlmClient(
      JSON.stringify({
        answer: null,
        confidence: 0.5,
        mustEscalate: false,
        escalationReason: null,
        sendPhotos: true,
      }),
    );
    const escalationCalls: unknown[] = [];
    const escalationLlm: import('../src/llm-client').LlmClient = {
      complete(input) {
        escalationCalls.push(input);
        return Promise.resolve({
          text: JSON.stringify({
            answer: 'Una respuesta',
            confidence: 0.9,
            mustEscalate: false,
            escalationReason: null,
            sendPhotos: false,
          }),
          model: 'fake',
          costUsd: 0,
          promptTokens: 0,
          completionTokens: 0,
          reasoningTokens: 0,
          attempts: 1,
          fallbackUsed: false,
        });
      },
    };
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [{ who: 'buyer', text: '¿tenés fotos?' }, { who: 'ai', text: 'Sí.' }],
      buyerName: 'Ana',
      buyerMessage: 'mandame algunas fotos',
      llm: primary,
      escalationLlm,
    });
    // The photo decision is authoritative — must short-circuit the soft-miss re-ask.
    expect(action.kind).toBe('send_photos');
    if (action.kind !== 'send_photos') throw new Error('expected send_photos');
    expect(action.count).toBe(2);
    // escalationLlm must NOT have been consulted.
    expect(escalationCalls).toHaveLength(0);
  });

  it('escalates (not send_photos) when sendPhotos:true but mustEscalate:true', async () => {
    const llm = new FakeLlmClient(
      JSON.stringify({
        answer: null,
        confidence: 0.2,
        mustEscalate: true,
        escalationReason: 'price negotiation',
        sendPhotos: true,
      }),
    );
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: 'Ana',
      buyerMessage: '¿podés bajar el precio y mandame fotos?',
      llm,
    });
    expect(action.kind).toBe('escalate');
    if (action.kind !== 'escalate') throw new Error('expected escalate');
    expect(action.reason).toBe('price negotiation');
  });
});

describe('handleInbound — conversationLocale (A2)', () => {
  it('terse buyerMessage "ok" with conversationLocale es yields locale es', async () => {
    const llm = new FakeLlmClient(
      JSON.stringify({
        answer: 'Sí, sigue disponible.',
        confidence: 0.9,
        mustEscalate: false,
        escalationReason: null,
      }),
    );
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: null,
      buyerMessage: 'ok',
      llm,
      conversationLocale: 'es',
    });
    if (action.kind !== 'answer') throw new Error('expected answer');
    expect(action.locale).toBe('es');
  });
});

describe('aiMeta telemetry', () => {
  it('answer actions carry telemetry from the LlmResult', async () => {
    const llm = new FakeLlmClient(
      JSON.stringify({
        answer: 'Sí, tiene 3 dormitorios.',
        confidence: 0.95,
        mustEscalate: false,
        escalationReason: null,
        sendPhotos: false,
      }),
    );
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: 'Ana',
      buyerMessage: 'cuántos dormitorios tiene?',
      llm,
    });
    expect(action.kind).toBe('answer');
    if (action.kind !== 'answer') throw new Error('expected answer');
    expect(action.aiMeta).toMatchObject({
      promptVersion: PROMPT_VERSION,
      model: 'fake',
      confidence: 0.95,
      schemaViolation: false,
    });
    expect(typeof action.aiMeta!.latencyMs).toBe('number');
  });

  it('malformed output escalates with schemaViolation=true', async () => {
    const llm = new FakeLlmClient('not json at all');
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: null,
      buyerMessage: 'hola',
      llm,
    });
    expect(action.kind).toBe('escalate');
    if (action.kind !== 'escalate') throw new Error('expected escalate');
    expect(action.aiMeta).toMatchObject({ schemaViolation: true });
  });

  it('deterministic opt-out carries no aiMeta', async () => {
    const llm = new FakeLlmClient();
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: null,
      buyerMessage: 'STOP',
      llm,
    });
    expect(action.kind).toBe('opt_out');
    expect((action as { aiMeta?: unknown }).aiMeta).toBeUndefined();
  });
});

describe('handleInbound — redisclose (D4b)', () => {
  it('re-discloses on the answer when redisclose is set, even mid-thread', async () => {
    const llm = new FakeLlmClient(JSON.stringify({
      answer: 'Sí.',
      confidence: 0.9,
      mustEscalate: false,
      escalationReason: null,
      sendPhotos: false,
    }));
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [{ who: 'buyer', text: 'hola' }, { who: 'ai', text: 'respuesta vieja' }],
      buyerName: null,
      buyerMessage: 'otra consulta',
      llm,
      redisclose: true,
    });
    expect(action.kind).toBe('answer');
    if (action.kind !== 'answer') throw new Error('expected answer');
    expect(action.text).toMatch(/asistente.*IA|AI assistant/i);
  });
});

describe('handleInbound — output content guard', () => {
  const priorThread: HistoryEntry[] = [
    { who: 'buyer', text: 'hola' },
    { who: 'ai', text: 'Hola, ¿en qué te ayudo?' },
  ];

  function reply(extra: Record<string, unknown>) {
    return JSON.stringify({
      answer: null,
      confidence: 0.9,
      mustEscalate: false,
      escalationReason: null,
      ...extra,
    });
  }

  it('escalates instead of sending a whitespace-only answer', async () => {
    const llm = new FakeLlmClient(reply({ answer: '   ' }));
    const action = await handleInbound({
      agentName: 'Camila', agentBio: null, listing: makeListing(),
      history: priorThread, buyerName: 'Ana', buyerMessage: '¿y la cochera?', llm,
    });
    if (action.kind !== 'escalate') throw new Error(`expected escalate, got ${action.kind}`);
    expect(action.reason).toBe('no_answer');
  });

  it('escalates instead of sending a punctuation-only answer', async () => {
    const llm = new FakeLlmClient(reply({ answer: '.' }));
    const action = await handleInbound({
      agentName: 'Camila', agentBio: null, listing: makeListing(),
      history: priorThread, buyerName: 'Ana', buyerMessage: '¿y la cochera?', llm,
    });
    if (action.kind !== 'escalate') throw new Error(`expected escalate, got ${action.kind}`);
    expect(action.reason).toBe('no_answer');
  });

  it('escalates instead of leaking a bare acknowledgement ("ok")', async () => {
    const llm = new FakeLlmClient(reply({ answer: 'ok' }));
    const action = await handleInbound({
      agentName: 'Camila', agentBio: null, listing: makeListing(),
      history: priorThread, buyerName: 'Ana', buyerMessage: 'gracias', llm,
    });
    if (action.kind !== 'escalate') throw new Error(`expected escalate, got ${action.kind}`);
    expect(action.reason).toBe('no_answer');
  });

  // A bare yes/no IS a valid answer to a yes/no question — it must NOT be
  // swept up by the ack guard (that would re-introduce over-escalation).
  it('does NOT escalate a legitimate short yes/no answer', async () => {
    const llm = new FakeLlmClient(reply({ answer: 'Sí' }));
    const action = await handleInbound({
      agentName: 'Camila', agentBio: null, listing: makeListing(),
      history: priorThread, buyerName: 'Ana', buyerMessage: '¿está disponible?',
      agentMarketLocale: 'es', llm,
    });
    if (action.kind !== 'answer') throw new Error(`expected answer, got ${action.kind}`);
    expect(action.text).toContain('Sí');
  });

  it('escalates instead of sending an answer with an ungrounded property number', async () => {
    const llm = new FakeLlmClient(reply({ answer: 'La propiedad tiene 100 m².' }));
    const action = await handleInbound({
      agentName: 'Camila', agentBio: null, listing: makeListing(),
      history: priorThread, buyerName: 'Ana', buyerMessage: '¿cuántos metros tiene?',
      agentMarketLocale: 'es', llm,
    });
    if (action.kind !== 'escalate') throw new Error(`expected escalate, got ${action.kind}`);
    expect(action.reason).toBe('ungrounded_number');
  });

  it('escalates instead of sending an unsupported parking denial', async () => {
    const llm = new FakeLlmClient(reply({ answer: 'No, este departamento no tiene cochera.' }));
    const action = await handleInbound({
      agentName: 'Camila', agentBio: null, listing: { ...makeListing(), parkingSpots: null },
      history: priorThread, buyerName: 'Ana', buyerMessage: '¿tiene cochera?',
      agentMarketLocale: 'es', llm,
    });
    if (action.kind !== 'escalate') throw new Error(`expected escalate, got ${action.kind}`);
    expect(action.reason).toBe('unsupported_property_claim');
  });

  it('escalates instead of sending a missing expensas answer when fees are absent', async () => {
    const llm = new FakeLlmClient(
      reply({ answer: 'Las expensas no se mencionan en la publicación.' }),
    );
    const action = await handleInbound({
      agentName: 'Camila', agentBio: null, listing: makeListing(),
      history: priorThread, buyerName: 'Ana',
      buyerMessage: '¿De cuánto son las expensas exactamente?',
      agentMarketLocale: 'es', llm,
    });
    if (action.kind !== 'escalate') throw new Error(`expected escalate, got ${action.kind}`);
    expect(action.reason).toBe('missing_listing_fact');
  });

  it('keeps a factual answer when the model over-escalates a mixed visit + price turn', async () => {
    const llm = new FakeLlmClient(
      reply({
        answer: 'El precio de la propiedad es de USD 280.000.',
        mustEscalate: true,
        escalationReason: 'Scheduling or in-person commitments',
      }),
    );
    const action = await handleInbound({
      agentName: 'Camila', agentBio: null, listing: makeListing(),
      history: priorThread, buyerName: 'Ana',
      buyerMessage: 'quería saber el precio y si se puede visitar',
      agentMarketLocale: 'es', llm,
    });
    if (action.kind !== 'answer') throw new Error(`expected answer, got ${action.kind}`);
    expect(action.text).toContain('USD 280.000');
  });

  it('keeps a scheduling escalation when a terse time follows recent visit context', async () => {
    const llm = new FakeLlmClient(
      reply({
        answer: 'Déjame consultarlo con Caro y te confirmo la visita.',
        mustEscalate: true,
        escalationReason: 'La consulta es para coordinar una visita en un horario específico.',
      }),
    );
    const action = await handleInbound({
      agentName: 'Camila', agentBio: null, listing: makeListing(),
      history: [
        ...priorThread,
        {
          who: 'buyer',
          text: 'bien, me gustó mucho todo, podemos coordinar una visita el viernes?',
        },
      ],
      buyerName: 'Ana',
      buyerMessage: 'viernes 15hs, te sirve?',
      agentMarketLocale: 'es',
      llm,
    });
    if (action.kind !== 'escalate') throw new Error(`expected escalate, got ${action.kind}`);
    expect(action.reason).toContain('coordinar una visita');
  });

  it('does not let a photo send swallow a viewing request', async () => {
    const llm = new FakeLlmClient(
      reply({
        answer: 'Claro, te mando fotos.',
        sendPhotos: true,
      }),
    );
    const action = await handleInbound({
      agentName: 'Camila', agentBio: null, listing: makeListing(),
      history: priorThread, buyerName: 'Ana',
      buyerMessage: 'me mandás fotos del depto? también quiero coordinar una visita para el martes',
      agentMarketLocale: 'es', llm,
    });
    if (action.kind !== 'escalate') throw new Error(`expected escalate, got ${action.kind}`);
    expect(action.reason).toBe('viewing_requested');
  });

  it('drops a contentless caption on a photo send rather than forwarding it', async () => {
    const llm = new FakeLlmClient(reply({ answer: 'ok', sendPhotos: true }));
    const action = await handleInbound({
      agentName: 'Camila', agentBio: null, listing: makeListing(),
      history: priorThread, buyerName: 'Ana', buyerMessage: 'mandá fotos',
      agentMarketLocale: 'es', llm,
    });
    if (action.kind !== 'send_photos') throw new Error(`expected send_photos, got ${action.kind}`);
    expect(action.caption).toBe('');
  });
});

// ──────────────────────────────────────────────────────────────────────
// Rental requisitos plumbing
// ──────────────────────────────────────────────────────────────────────

describe('rental requisitos plumbing', () => {
  const baseRentListingInput = {
    agentName: 'Camila',
    agentBio: null,
    listing: makeListing(),
    history: [
      { who: 'buyer' as const, text: 'hola' },
      { who: 'ai' as const, text: 'Hola, ¿en qué te ayudo?' },
    ],
    buyerName: 'Ana',
    buyerMessage: 'qué garantías aceptan?',
  };

  it('passes agent requisitos into the prompt and snapshots them in aiMeta', async () => {
    const llm = new FakeLlmClient([
      JSON.stringify({ answer: 'Aceptamos garantía propietaria o caución.', confidence: 0.9, mustEscalate: false, escalationReason: null, sendPhotos: false }),
    ]);
    const action = await handleInbound({
      ...baseRentListingInput,
      llm,
      agentRentalRequirements: { incomeMultiple: 3, acceptedGuarantees: ['seguro_caucion'] },
      buyerMessage: 'qué garantías aceptan?',
      listing: { ...makeListing(), operationType: 'rent' },
    });
    expect(action.kind).toBe('answer');
    expect(llm.calls[0]?.user).toContain('REQUISITOS DE ALQUILER');
    expect((action as { aiMeta?: Record<string, unknown> }).aiMeta?.rentalRequirements).toEqual({
      incomeMultiple: 3,
      acceptedGuarantees: ['seguro_caucion'],
    });
  });

  it('cleans model-calculated rental income amounts instead of escalating the reply', async () => {
    const llm = new FakeLlmClient([
      JSON.stringify({
        answer: 'Se requiere un ingreso de el doble del alquiler mensual, es decir, ARS 1.000.000.',
        confidence: 0.9,
        mustEscalate: false,
        escalationReason: null,
        sendPhotos: false,
      }),
    ]);
    const action = await handleInbound({
      ...baseRentListingInput,
      llm,
      agentRentalRequirements: { incomeMultiple: 2 },
      buyerMessage: 'cuántos ingresos piden para alquilar?',
      listing: { ...makeListing(), operationType: 'rent', currency: 'ARS' },
    });
    if (action.kind !== 'answer') throw new Error(`expected answer, got ${action.kind}`);
    expect(action.text).toBe('Piden ingresos equivalentes al doble del alquiler mensual.');
  });

  it('omits the aiMeta snapshot when nothing is configured', async () => {
    const llm = new FakeLlmClient([
      JSON.stringify({ answer: 'Sí, está disponible.', confidence: 0.9, mustEscalate: false, escalationReason: null, sendPhotos: false }),
    ]);
    const action = await handleInbound({
      ...baseRentListingInput,
      llm,
      buyerMessage: 'está disponible?',
      listing: { ...makeListing(), operationType: 'rent' },
    });
    expect((action as { aiMeta?: Record<string, unknown> }).aiMeta?.rentalRequirements).toBeUndefined();
  });
});

// ──────────────────────────────────────────────────────────────────────
// A1: agent knowledge base threading
// ──────────────────────────────────────────────────────────────────────

describe('handleInbound — agent knowledge base (A1)', () => {
  it('renders agentKnowledge into the prompt and snapshots presence in aiMeta (A1)', async () => {
    const llm = new FakeLlmClient(
      JSON.stringify({ answer: 'Sí, hasta 2 mascotas.', confidence: 0.95, mustEscalate: false, escalationReason: null, sendPhotos: false }),
    );
    const action = await handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [{ who: 'buyer', text: 'hola' }, { who: 'ai', text: 'Hola' }], // not first-contact
      buyerName: 'Ana',
      buyerMessage: '¿aceptan mascotas?',
      llm,
      agentKnowledge: ['Aceptamos mascotas: hasta 2 gatos.'],
    });
    expect(llm.calls[0]?.system).toContain('AGENT KNOWLEDGE BASE');
    if (action.kind !== 'answer') throw new Error('expected answer');
    expect(action.aiMeta?.knowledgeBasePresent).toBe(true);
  });
});

// ──────────────────────────────────────────────────────────────────────
// Task 7: escalation deferrability + business-hours snapshot (A2)
// ──────────────────────────────────────────────────────────────────────

describe('handleInbound — escalation deferrability (A2)', () => {
  const baseInput = {
    agentName: 'Camila',
    agentBio: null as string | null,
    listing: makeListing(),
    history: [] as { who: 'buyer' | 'ai' | 'agent'; text: string }[],
    buyerName: null as string | null,
    buyerMessage: '¿algo raro?',
  };

  it('marks a low-confidence/no-answer escalation deferrable (A2)', async () => {
    const llm = new FakeLlmClient(JSON.stringify({ answer: null, confidence: 0.2, mustEscalate: false, escalationReason: null }));
    const a = await handleInbound({ ...baseInput, llm, buyerMessage: '¿algo raro?' });
    if (a.kind !== 'escalate') throw new Error('expected escalate');
    expect(a.deferrable).toBe(true);
  });
  it('never marks a deliberate mustEscalate deferrable (A2)', async () => {
    const llm = new FakeLlmClient(JSON.stringify({ answer: null, confidence: 0.1, mustEscalate: true, escalationReason: 'price negotiation' }));
    const a = await handleInbound({ ...baseInput, llm, buyerMessage: '¿bajás 10%?' });
    if (a.kind !== 'escalate') throw new Error('expected escalate');
    expect(a.deferrable).toBe(false);
  });
  it('never marks a human-requested escalation deferrable (A2)', async () => {
    const llm = new FakeLlmClient('{}');
    const a = await handleInbound({ ...baseInput, llm, buyerMessage: 'quiero hablar con una persona' });
    if (a.kind !== 'escalate') throw new Error('expected escalate');
    expect(a.deferrable).toBe(false);
    expect(llm.calls).toHaveLength(0);
  });
  it('snapshots businessHoursConfigured into aiMeta (A2)', async () => {
    const llm = new FakeLlmClient(JSON.stringify({ answer: 'Sí.', confidence: 0.9, mustEscalate: false, escalationReason: null, sendPhotos: false }));
    const a = await handleInbound({
      ...baseInput, llm,
      history: [{ who: 'buyer' as const, text: 'h' }, { who: 'ai' as const, text: 'h' }],
      agentBusinessHours: JSON.stringify({ mon: { start: '09:00', end: '18:00' } }),
      agentTimezone: 'America/Argentina/Buenos_Aires',
    });
    if (a.kind !== 'answer') throw new Error('expected answer');
    expect(a.aiMeta?.businessHoursConfigured).toBe(true);
  });
});


describe('named AI disclosure', () => {
  it('uses the named disclosure on first contact when aiName is set', async () => {
    const action = await handleInbound({
      agentName: 'Caro',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: null,
      buyerMessage: 'hola, cuanto sale?',
      aiName: 'Sofia',
      llm: new FakeLlmClient(
        '{"answer":"Sale USD 280.000.","confidence":0.95,"mustEscalate":false,"escalationReason":null,"sendPhotos":false}',
      ),
    });
    expect(action.kind).toBe('answer');
    const text = (action as { text: string }).text;
    expect(text).toContain('Sofia');
    expect(text).toContain('Caro');
    // Opt-out hint is mandatory and unchanged.
    expect(text).toContain('BAJA');
  });

  it('falls back to the unnamed disclosure when aiName is absent', async () => {
    const action = await handleInbound({
      agentName: 'Caro',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: null,
      buyerMessage: 'hola, cuanto sale?',
      llm: new FakeLlmClient(
        '{"answer":"Sale USD 280.000.","confidence":0.95,"mustEscalate":false,"escalationReason":null,"sendPhotos":false}',
      ),
    });
    const text = (action as { text: string }).text;
    expect(text).toContain('asistente de IA de Caro');
  });
});


describe('handleInbound — portfolio grounding (cw-v16)', () => {
  it('returns the picked listing ids and grounds prices against the portfolio block', async () => {
    const action = await handleInbound({
      agentName: 'Caro',
      agentBio: null,
      listing: makeListing(),
      history: [{ who: 'buyer', text: 'hola' }, { who: 'ai', text: 'hola!' }],
      buyerName: null,
      buyerMessage: 'tenés algo más barato?',
      portfolio: [
        {
          id: 'listing-palermo',
          label: 'Palermo',
          operation: 'sale',
          propertyType: 'apartment',
          priceText: 'USD 190.000',
          beds: 2,
          baths: 1,
          areaText: '48 m²',
          neighborhood: 'Palermo',
        },
      ],
      llm: new FakeLlmClient(
        '{"answer":"Tengo uno en Palermo a USD 190.000.","confidence":0.9,"mustEscalate":false,"escalationReason":null,"sendPhotos":false,"suggestedListings":[1]}',
      ),
    });
    expect(action.kind).toBe('answer');
    expect((action as { suggestedListingIds?: string[] }).suggestedListingIds).toEqual([
      'listing-palermo',
    ]);
  });

  it('drops an out-of-range index instead of guessing a listing', async () => {
    const action = await handleInbound({
      agentName: 'Caro',
      agentBio: null,
      listing: makeListing(),
      history: [{ who: 'buyer', text: 'hola' }, { who: 'ai', text: 'hola!' }],
      buyerName: null,
      buyerMessage: 'tenés algo más barato?',
      portfolio: [
        {
          id: 'a',
          label: 'A',
          operation: null,
          propertyType: null,
          priceText: null,
          beds: null,
          baths: null,
          areaText: null,
          neighborhood: null,
        },
      ],
      llm: new FakeLlmClient(
        '{"answer":"Tengo opciones.","confidence":0.9,"mustEscalate":false,"escalationReason":null,"sendPhotos":false,"suggestedListings":[1,7,0]}',
      ),
    });
    expect((action as { suggestedListingIds?: string[] }).suggestedListingIds).toEqual(['a']);
  });
});

describe('no-model fallback language', () => {
  const reply = (locale: 'es' | 'pt' | 'en') =>
    buildNoModelFallbackReply({
      agentName: 'Maya',
      listing: {
        ...makeListing(),
        operationType: 'sale',
        propertyType: 'apartment',
        amenities: ['pool', 'custom thing'],
      },
      locale,
    });

  it('renders the facts in the buyer language, not with English labels', () => {
    expect(reply('es')).toContain('- Operación: venta');
    expect(reply('es')).toContain('- Tipo de propiedad: Departamento');
    expect(reply('es')).toContain('- Comodidades: Pileta, custom thing');
    expect(reply('pt')).toContain('- Operação: venda');
    expect(reply('pt')).toContain('- Tipo de imóvel: Apartamento');
    for (const text of [reply('es'), reply('pt')]) {
      expect(text).not.toMatch(/^- (price|beds|baths|operation|property type|amenities|for|bedrooms):/im);
    }
    expect(reply('en')).toContain('- For: sale');
    for (const text of [reply('es'), reply('pt'), reply('en')]) {
      expect(text).not.toMatch(/model|modelo|instanc|instânc/i);
      expect(text).not.toMatch(/^- (m²|ft²)/m);
    }
  });
});

describe('buildNoModelFallbackReply', () => {
  it('speaks only the buyer language, also for text from a web form', () => {
    const reply = buildNoModelFallbackReply({
      agentName: 'Ana',
      locale: 'es',
      listing: {
        ...makeListing(),
        addressPublicPart: null,
        neighborhood: 'St. Augustine',
        propertyType: 'house',
        amenities: ['Pool', 'ac'],
        descriptionLong: 'House for sale\r\n3 beds',
      },
    });
    expect(reply).toContain('Estos son los datos de Casa en St. Augustine:');
    expect(reply).toContain('- Comodidades: Pileta, Aire acondicionado');
    expect(reply).toContain('- Descripción: House for sale\n3 beds');
  });
});

it.each([
  ['es', /visita/],
  ['pt', /visita/],
  ['en', /viewing/],
] as const)('offers a visit only where the agent takes visits (%s)', (locale, visit) => {
  const note = (over: object) =>
    buildNoModelFallbackReply({ agentName: 'Ana', locale, listing: { ...makeListing(), descriptionLong: null, ...over } });
  expect(note({ acceptsViewings: true, status: 'active' })).toMatch(visit);
  expect(note({ acceptsViewings: false, status: 'active' })).not.toMatch(visit);
  expect(note({ acceptsViewings: true, status: 'sold' })).not.toMatch(visit);
});

it.each([
  ['es', '¿El apartamento tiene ascensor?'],
  ['pt', 'É financiável?'],
] as const)('answers in the language the page settled: %s', async (buyerLocale, text) => {
  const action = await handleInbound({
    agentName: 'Ann',
    agentBio: null,
    listing: makeListing(),
    history: [{ who: 'buyer', text }],
    buyerName: 'Bo',
    buyerMessage: text,
    buyerLocale,
    llm: null,
  } as never);
  expect(action).toMatchObject({ kind: 'answer', locale: buyerLocale });
});

it('hears of a visit asked for in words we do not know', async () => {
  const action = await handleInbound({
    agentName: 'Ann',
    agentBio: null,
    listing: makeListing(),
    history: [],
    buyerName: 'Bo',
    buyerMessage: 'Would Saturday at noon suit you for us to be there?',
    llm: new FakeLlmClient([
      JSON.stringify({
        answer: 'Let me check with Ann and get back to you.',
        confidence: 0.95,
        mustEscalate: true,
        escalationReason: 'buyer wants to schedule a showing',
      }),
    ]),
  } as never);
  expect(action.kind).toBe('escalate');
});

describe('a buyer with a visit ahead', () => {
  const ask = (buyerMessage: string, extra: object = {}) =>
    handleInbound({
      agentName: 'Camila',
      agentBio: null,
      listing: makeListing(),
      history: [],
      buyerName: 'Ana',
      buyerMessage,
      hasVisitAhead: true,
      ...extra,
    });

  it.each(['Estoy afuera, ¿qué timbre toco?', '¿puede venir mi mamá?', "I'm at the door"])(
    'without a model goes to the agent: %s',
    async (text) => {
      expect(await ask(text)).toMatchObject({ kind: 'escalate', reason: 'visit_change' });
      expect((await ask(text, { hasVisitAhead: false })).kind).toBe('answer');
    },
  );

  it.each(['¿cuánto sale?', 'Hola', 'Ok, muchas gracias!', '👍'])(
    'without a model still gets the facts: %s',
    async (text) => {
      expect((await ask(text)).kind).toBe('answer');
    },
  );

  it.each(['Estoy afuera, nadie me abre', '¿Puede venir mi mamá también?', '¿cuánto sale? y puedo ir antes?'])(
    'reaches the agent when the model says so, whatever it answers: %s',
    async (text) => {
      const llm = new FakeLlmClient(
        JSON.stringify({
          answer: 'Lo consulto con Camila y te confirmo.',
          confidence: 0.9,
          mustEscalate: true,
          escalationReason: 'about their booked visit',
        }),
      );
      const history = [{ who: 'buyer' as const, text: 'Gracias' }];
      expect((await ask(text, { llm, history })).kind).toBe('escalate');
    },
  );

  it.each(['1, somos dos', 'ninguna me sirve', '¿y el sábado que viene?'])(
    'without a model passes on what is no pick of the times offered: %s',
    async (text) => {
      expect(await ask(text, { hasVisitAhead: false, timesOffered: true })).toMatchObject({
        kind: 'escalate',
        reason: 'viewing_requested',
      });
    },
  );

  it('tells the model about the visit, and only then', async () => {
    const llm = new FakeLlmClient(jsonAnswer('Sí, todavía está disponible.'));
    await ask('¿está disponible?', { llm });
    await ask('¿está disponible?', { llm, hasVisitAhead: false });
    expect(llm.calls[0]!.system).toContain('VISIT BOOKED');
    expect(llm.calls[1]!.system).not.toContain('VISIT BOOKED');
  });
});
