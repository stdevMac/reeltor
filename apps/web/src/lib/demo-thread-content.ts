// Canned, zero-COGS demo conversation for the seeded inbox thread. Tone mirrors
// the demo:seed catalogue (es-AR voseo). Keyed by locale base; falls back to es.
export interface DemoMsg {
  direction: 'in' | 'out';
  bodyText: string;
  /** minutes before "now" this message was sent (older = larger). */
  agoMin: number;
}

export interface DemoThreadContent {
  buyerName: string;
  messages: DemoMsg[];
}

const ES: DemoThreadContent = {
  buyerName: 'Sofía (demo)',
  messages: [
    { direction: 'in', bodyText: '¡Hola! Vi el depto publicado, ¿sigue disponible?', agoMin: 32 },
    { direction: 'out', bodyText: '¡Hola Sofía! Sí, sigue disponible. ¿Querés que coordinemos una visita esta semana?', agoMin: 31 },
    { direction: 'in', bodyText: 'Dale. ¿Tenés algo mañana a la tarde?', agoMin: 12 },
    { direction: 'out', bodyText: '¡Genial! Te puedo reservar mañana 17:00. ¿Me pasás tu nombre completo para coordinar?', agoMin: 11 },
  ],
};

const EN: DemoThreadContent = {
  buyerName: 'Sofia (demo)',
  messages: [
    { direction: 'in', bodyText: 'Hi! I saw the apartment listing. Is it still available?', agoMin: 32 },
    { direction: 'out', bodyText: 'Hi Sofia! Yes, it is. Want to set up a viewing this week?', agoMin: 31 },
    { direction: 'in', bodyText: 'Sure. Anything tomorrow afternoon?', agoMin: 12 },
    { direction: 'out', bodyText: 'Great, I can hold tomorrow at 5:00 PM. What is your full name so I can confirm?', agoMin: 11 },
  ],
};

const PT: DemoThreadContent = {
  buyerName: 'Sofia (demo)',
  messages: [
    { direction: 'in', bodyText: 'Oi! Vi o anúncio do apartamento. Ainda está disponível?', agoMin: 32 },
    { direction: 'out', bodyText: 'Oi, Sofia! Sim, ainda está. Quer marcar uma visita esta semana?', agoMin: 31 },
    { direction: 'in', bodyText: 'Pode ser. Tem algo amanhã à tarde?', agoMin: 12 },
    { direction: 'out', bodyText: 'Ótimo, posso reservar amanhã às 17h. Qual seu nome completo para confirmar?', agoMin: 11 },
  ],
};

export function demoThreadContent(locale?: string | null): DemoThreadContent {
  const base = (locale ?? 'es-AR').slice(0, 2).toLowerCase();
  if (base === 'en') return EN;
  if (base === 'pt') return PT;
  return ES;
}
