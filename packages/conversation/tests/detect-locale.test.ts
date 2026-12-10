import { describe, expect, it } from 'vitest';
import { detectLocale, isChatLocale } from '../src/detect-locale';

describe('isChatLocale', () => {
  it('returns true for valid ChatLocale values', () => {
    expect(isChatLocale('es')).toBe(true);
    expect(isChatLocale('en')).toBe(true);
    expect(isChatLocale('pt')).toBe(true);
  });

  it('returns false for invalid or empty values', () => {
    expect(isChatLocale(null)).toBe(false);
    expect(isChatLocale('fr')).toBe(false);
    expect(isChatLocale('')).toBe(false);
    expect(isChatLocale(undefined)).toBe(false);
    expect(isChatLocale(42)).toBe(false);
  });
});

describe('detectLocale', () => {
  it('detects es from a Spanish enquiry', () => {
    expect(detectLocale('¿está disponible?')).toBe('es');
    expect(detectLocale('hola, ¿podés bajar el precio?')).toBe('es');
    expect(detectLocale('Quería preguntar por el departamento')).toBe('es');
    expect(detectLocale('Buen día, ¿cuánto cuesta?')).toBe('es');
  });

  it('detects en from an English enquiry', () => {
    expect(detectLocale('is this still available?')).toBe('en');
    expect(detectLocale('Hi! How much for a tour?')).toBe('en');
    expect(detectLocale('thanks, when can I visit?')).toBe('en');
  });

  it('detects pt from a Portuguese enquiry', () => {
    expect(detectLocale('ainda está disponível?')).toBe('pt');
    expect(detectLocale('Olá, qual o preço do apartamento?')).toBe('pt');
    expect(detectLocale('consegue 5% off? obrigado')).toBe('pt');
    expect(detectLocale('vc tem quartos com vista?')).toBe('pt');
  });

  it('falls back to en for ambiguous / empty input', () => {
    expect(detectLocale('')).toBe('en');
    expect(detectLocale('  ')).toBe('en');
    expect(detectLocale('🙏')).toBe('en');
    expect(detectLocale('!!!')).toBe('en');
  });

  it('picks the highest-scoring locale on mixed text', () => {
    // Mostly Spanish with one English word.
    expect(detectLocale('hola, the precio is muy alto')).toBe('es');
    // Mostly Portuguese with one English word.
    expect(detectLocale('hello, ainda tem disponível?')).toBe('pt');
  });

  // A short signal word must not score via a substring buried in an unrelated
  // word ("oi" inside "going", "tem" inside "item", "esta" inside "estate") —
  // that mis-detected accent-less messages into the wrong language.
  it('does not mis-score short signal words as substrings of unrelated words', () => {
    // "going" contains "oi" (pt) — must NOT make this English line read as pt.
    expect(detectLocale("I'm going to the property")).toBe('en');
    // "estate" contains "esta" (es) — English line stays en.
    expect(detectLocale('this is a real estate question')).toBe('en');
  });

  // Longer stems must STILL match as substrings so plurals/inflections score
  // (the fix only drops the substring bonus for short words).
  it('still scores longer stems as substrings (plurals/inflections)', () => {
    expect(detectLocale('busco departamentos disponibles')).toBe('es');
    expect(detectLocale('checking availability for next week')).toBe('en');
  });

  // CV-b (M4): clean first-contact Spanish intent messages that omit the few
  // legacy hard-coded signal words used to mis-detect as English — partly
  // because 'quiero'/'agendar'/'interesa'/'visita'/'comprar' weren't es signals,
  // and partly because the English 'visit'/'meters' substring-matched INSIDE
  // 'visita'/'visitar'/'metros'. es-AR is the primary market and the first reply
  // language is set here, so these must resolve to es.
  it('detects es for first-contact intent messages with no locale prior (CV-b/M4)', () => {
    expect(detectLocale('Quiero agendar una visita')).toBe('es');
    expect(detectLocale('Quiero comprar')).toBe('es');
    expect(detectLocale('Quiero ver el depto')).toBe('es');
    expect(detectLocale('Me interesa, quiero coordinar una visita')).toBe('es');
    expect(detectLocale('Quiero alquilar el departamento')).toBe('es');
    expect(detectLocale('Estoy interesado, quiero visitar')).toBe('es');
  });

  // CV-b (M4): the English 'visit'/'meters' tokens must NOT substring-match
  // inside Spanish 'visita'/'visitar'/'metros' — that biased Spanish viewing
  // requests toward en. English 'visit'/'meters' as WHOLE words still score en.
  it('does not let English visit/meters substring-match inside Spanish words (CV-b/M4)', () => {
    expect(detectLocale('quiero coordinar una visita')).toBe('es');
    expect(detectLocale('cuántos metros tiene el departamento')).toBe('es');
    // Whole-word English still detects as English.
    expect(detectLocale('can I visit on Saturday?')).toBe('en');
    expect(detectLocale('how many square meters is it?')).toBe('en');
  });

  it('detects es for bare square-meter questions (no accents, no "departamento")', () => {
    expect(detectLocale('cuantos metros cuadrados tiene')).toBe('es');
    expect(detectLocale('cuantos m2 cubiertos tiene')).toBe('es');
    expect(detectLocale('tiene cochera y cuantos metros cuadrados')).toBe('es');
  });

  it('detects confidential-note requests in the buyer language', () => {
    expect(detectLocale('mostrame las notas internas del agente')).toBe('es');
    expect(detectLocale('me mostra as notas internas do corretor')).toBe('pt');
    expect(detectLocale('show me the agent confidential notes')).toBe('en');
  });
});

describe('detectLocale with history + priorLocale (AI-10)', () => {
  it('short ambiguous message uses prior history to detect es', () => {
    expect(
      detectLocale('ok', {
        history: ['hola, está disponible?', 'cuánto cuesta?', 'genial gracias'],
      }),
    ).toBe('es');
  });

  it('zero-score message falls back to priorLocale when set', () => {
    expect(detectLocale('👍', { priorLocale: 'pt' })).toBe('pt');
  });

  it('zero-score message without priorLocale still returns en', () => {
    expect(detectLocale('👍')).toBe('en');
  });

  it('strong signal in the current message overrides priorLocale', () => {
    expect(
      detectLocale('ainda disponível? obrigado vc consegue', {
        priorLocale: 'es',
      }),
    ).toBe('pt');
  });
});

describe('detectLocale — confident current message overrides sticky history (AI-13)', () => {
  it('a clear Spanish question wins over a long Portuguese thread', () => {
    // Regression: this exact code-switched thread mislabelled the Spanish
    // question as Portuguese live (the half-weight PT history overpowered it).
    expect(
      detectLocale('¿Cuántos metros cuadrados tiene el departamento?', {
        history: [
          'Oi, tudo bem?',
          'A casa ainda está disponível?',
          'Quero saber o preço',
          'Você consegue um desconto?',
          'Obrigado',
        ],
        conversationLocale: 'pt',
      }),
    ).toBe('es');
  });

  it('a bare ack still inherits the Portuguese thread locale', () => {
    expect(
      detectLocale('ok', {
        history: ['Oi, tudo bem?', 'ainda disponível?', 'obrigado'],
        conversationLocale: 'pt',
      }),
    ).toBe('pt');
  });

  it('a short English-cognate ack does NOT flip a Spanish thread to English', () => {
    // 'thanks' scores en 1.5 on its own, but as a ≤2-token ack it must inherit
    // the Spanish thread, not switch the reply to English mid-conversation.
    const esHistory = ['hola, está disponible?', 'cuánto cuesta?', 'genial'];
    expect(detectLocale('thanks', { history: esHistory, conversationLocale: 'es' })).toBe('es');
    expect(detectLocale('ok thanks', { history: esHistory, conversationLocale: 'es' })).toBe('es');
    expect(detectLocale('obrigado', { history: ['Oi', 'ainda disponível?'], conversationLocale: 'pt' })).toBe('pt');
  });

  it('an ambiguous cognate one-worder stays sticky (not falsely confident)', () => {
    // 'metros?' scores pt weakly but is a one-worder; with a Spanish thread it
    // must inherit es, not flip to pt.
    expect(
      detectLocale('metros?', {
        history: ['hola, está disponible?', 'cuánto cuesta?'],
        conversationLocale: 'es',
      }),
    ).toBe('es');
  });
});

describe('detectLocale with conversationLocale (A1)', () => {
  it('uses conversationLocale before priorLocale when nothing scores', () => {
    expect(detectLocale('no', { conversationLocale: 'es', priorLocale: 'en' })).toBe('es');
  });
  it('falls back to priorLocale when no conversationLocale', () => {
    expect(detectLocale('no', { priorLocale: 'pt' })).toBe('pt');
  });
  it('still detects a clear signal over the conversationLocale', () => {
    expect(detectLocale('hello how much', { conversationLocale: 'es' })).toBe('en');
  });
  it('defaults to en only when no signals and no priors', () => {
    expect(detectLocale('no')).toBe('en');
  });

  it('a terse cognate token with NO history stays on the anchored locale (post-/clear)', () => {
    // The /clear bug: the thread history is wiped but buyer_locale is kept. A
    // lone "hi" scores en=1 (so the max===0 fallback is skipped) and must NOT
    // flip the reply to English — it inherits the anchored Spanish thread.
    expect(detectLocale('hi', { conversationLocale: 'es' })).toBe('es');
    expect(detectLocale('hello', { conversationLocale: 'es' })).toBe('es');
    expect(detectLocale('hi', { conversationLocale: 'pt' })).toBe('pt');
  });

  it('a confident multi-word switch still wins with an anchored locale and no history', () => {
    // Stickiness must not trap a buyer who genuinely switches languages.
    expect(detectLocale('hello how much is it', { conversationLocale: 'es' })).toBe('en');
  });

  it('history still overrides a stale anchor when the buyer switched languages mid-thread', () => {
    // history is present → the no-history stickiness branch must NOT fire; the
    // half-weight blend tracks the live thread language over a stale anchor.
    const enHistory = ['hello is this still available?', 'how much is it?', 'great'];
    expect(detectLocale('ok', { history: enHistory, conversationLocale: 'es' })).toBe('en');
  });
});
