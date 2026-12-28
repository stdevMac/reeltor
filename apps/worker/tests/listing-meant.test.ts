/**
 * Whatever a buyer says of the listings, a visit is never offered for one they
 * did not mean: it is the right one, or we ask.
 */
import { describe, expect, it } from 'vitest';
import { detectViewingIntent } from '@reeltor/conversation';
import { otherListingsMeant, type ActiveListingSummary } from '../src/messaging/listing-anchor';

const listing = (id: string, neighborhood: string, addressPublicPart: string): ActiveListingSummary => ({
  id,
  neighborhood,
  addressPublicPart,
  propertyType: 'apartment',
  priceCents: null,
  currency: null,
});
const roster = [
  listing('A', 'Palermo', 'Thames 1500'),
  listing('B', 'Belgrano', 'Av. Cabildo 2000'),
  listing('C', 'Villa Crespo', 'Corrientes 5400, 3 B'),
];
const CURRENT = 'A';
/** Suggested before: nothing, one, both, or one some replies ago. */
const STATES: [string, string[], boolean][] = [
  ['nothing suggested', [], true],
  ['B suggested', ['B'], true],
  ['C suggested', ['C'], true],
  ['both suggested', ['B', 'C'], true],
  ['B suggested earlier', ['B'], false],
];
/** Where the visit may go. */
const reach = (text: string, suggested: string[], justNow: boolean) => {
  expect(detectViewingIntent(text), `asks for a visit: ${text}`).toBe(true);
  const meant = otherListingsMeant(text, roster, CURRENT, suggested, justNow);
  return meant.length === 0 ? [CURRENT] : meant;
};

/** {t}: the one to visit. */
const TO_VISIT = [
  'Quiero visitar la de {t}',
  'Quiero visitar el depto de {t}',
  'Quiero visitar la casa de {t} el sábado',
  'Quiero visitar el departamento que está en {t}',
  'Quiero coordinar una visita al departamento de {t}',
  '¿Puedo hacer una visita a la de {t}?',
  '¿Se puede visitar el de {t} mañana?',
  'Quero visitar o apartamento de {t}',
  'Quero visitar a casa em {t}',
  'Queria agendar uma visita ao apartamento de {t}',
  'Can I visit the one in {t}?',
  'Can we schedule a showing of the house in {t}?',
  'When can I view the apartment in {t}?',
  'Quiero ver la casa de {t}',
  'Quiero ver la de {t}',
  '¿Se puede ver la de {t} el sábado?',
  '¿La de {t} la puedo ver a la tarde?',
  'Dá pra ver o de {t} amanhã?',
  '¿Cuándo puedo ver el depto de {t}?',
  'Quero ver o apartamento em {t}',
  'Can I visit the {t} apartment?',
  "I'd like to schedule a visit for the house in {t}",
  'I want to schedule a viewing of the flat in {t} on Saturday',
  'Me interesa la casa de {t}, ¿se puede visitar?',
  '¿El depto de {t} se puede visitar?',
  'Vi la de {t}. ¿Cuándo puedo visitarla?',
  "I'm interested in the house in {t}. Can I schedule a visit?",
  'Gostei da casa de {t}, posso visitar?',
  'Quero visitar a cobertura em {t}',
  'Can I visit the studio in {t}?',
  'Quiero agendar una visita en {t}',
  'Quiero visitar {t}',
  'Quero visitar o apê em {t}',
  'Can I visit the villa in {t}?',
];
/** {o}: another they only speak of. */
const BESIDES = [
  'La de {o} es muy cara. ',
  'La de {o} es linda, pero ',
  'Me gusta la de {o} pero ',
  'En lugar de la de {o}, ',
  'No me gusta la de {o}. ',
  'Ya vi la de {o}. ',
  'Vivo en {o}. ',
  '¿Queda cerca de {o}? ',
  'Me gusta más que la de {o}. ',
  'Gostei da de {o}, mas ',
  'The house in {o} is nice. ',
  'I prefer it to the one in {o}. ',
  'Instead of the {o} one, ',
];
const PLACES: [string, string | null][] = [
  ['Palermo', 'A'],
  ['Belgrano', 'B'],
  ['Cabildo', 'B'],
  ['Villa Crespo', 'C'],
  ['Corrientes 5400', 'C'],
  ['Recoleta', null],
];

describe.each(STATES)('%s', (_, suggested, justNow) => {
  const cases = TO_VISIT.flatMap((ask) =>
    ['', ...BESIDES].flatMap((besides) =>
      PLACES.flatMap(([place, id]) =>
        (besides ? PLACES.filter(([, other]) => other !== id) : [['', null] as const]).map(
          ([other]) => ({
            text: besides.replace('{o}', other) + ask.replace('{t}', place),
            id,
          }),
        ),
      ),
    ),
  );

  it(`never takes the wrong one (${cases.length} ways to ask)`, () => {
    const wrong = cases.flatMap(({ text, id }) => {
      const to = reach(text, suggested, justNow);
      const right = id === null ? to.length > 1 : to.includes(id);
      return right ? [] : [`${text} -> ${to.join()}`];
    });
    expect(wrong).toEqual([]);
  });

  it('asks nothing when the place says it all', () => {
    const asked = TO_VISIT.flatMap((ask) =>
      PLACES.filter(([, id]) => id).flatMap(([place, id]) => {
        const text = ask.replace('{t}', place);
        const to = reach(text, suggested, justNow);
        return to.length === 1 && to[0] === id ? [] : [`${text} -> ${to.join()}`];
      }),
    );
    expect(asked).toEqual([]);
  });
});

/** Days, dates and manners, the way each language adds them to a plain request. */
const PLAIN: [string[], string[]][] = [
  [
    ['Quiero visitar la casa', 'Quiero visitar el depto', '¿Puedo visitar la propiedad', 'Quisiera coordinar una visita a la casa'],
    [
      '', 'el sábado', 'mañana', 'en la semana', 'en la mañana', 'en horas de la tarde', 'en persona', 'en familia',
      'en venta', 'del anuncio', 'de la foto', 'de la publicación', 'en el transcurso del día', 'en estos días',
      'en cuanto pueda', 'en otro momento', 'en feriado', 'en vacaciones', 'en algún horario', 'de una vez',
      ...'enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre'.split(' ').map((m) => `en ${m}`),
    ],
  ],
  [
    ['Quero visitar a casa', 'Quero visitar o apartamento', 'Queria agendar uma visita ao imóvel'],
    [
      '', 'no sábado', 'no dia 10', 'no horário da manhã', 'no feriado', 'na próxima semana', 'na parte da tarde',
      'no início do mês', 'no fim de semana', 'em breve', 'na segunda-feira', 'do anúncio', 'em família',
      ...'janeiro fevereiro março abril maio junho julho agosto setembro outubro novembro dezembro'.split(' ').map((m) => `em ${m}`),
    ],
  ],
  [
    ['Can I visit the house', 'I want to visit the apartment', 'Could I schedule a visit to the property', 'Can I visit the studio apartment', 'Can I visit the two bedroom apartment', 'Can I visit the whole house'],
    [
      '', 'on Saturday', 'at noon', 'in the morning', 'in person', 'at night', 'on the weekend', 'at the end of the month',
      'on New Year', 'in two weeks', 'at some point', 'in private', 'on the listing', 'at any time',
      ...'January February March April May June July August September October November December'.split(' ').flatMap((m) => [`in ${m}`, `on ${m} 30`]),
    ],
  ],
];

it('a plain request is for the one of the chat, or the one just suggested', () => {
  const texts = PLAIN.flatMap(([asks, whens]) => asks.flatMap((ask) => whens.map((when) => `${ask} ${when}?`)));
  texts.push(
    '¿Necesitás algo más para agendar la visita?', 'Perfecto, agendemos la visita. ¿Algo más?',
    '¿Hay algo más que deba saber antes de visitarla?', 'Is there anything else I need to bring for the viewing?',
    'No me sirven esos horarios, ¿tenés algo más temprano para visitar?', 'Quero visitar, tem algo mais cedo?',
    '¿Puedo visitarla algún otro día?', 'Do you have other times to visit?',
    'Hi, I saw your listing on Craigslist. Can I schedule a visit?',
    'Can I visit on Labor Day weekend?', 'Can I tour it on FaceTime?',
    'Lo vi en Remax y quiero visitarla', 'Oi, vi o apartamento no QuintoAndar. Posso visitar?', 'Quiero visitar la casa en Semana Santa',
    "I'll be in Miami next week. Can I visit the apartment?", 'We will be in Miami next week, can we tour the apartment?',
    'Voy a estar en Buenos Aires la semana que viene, ¿puedo visitarlo?', 'Estaré en Buenos Aires el lunes, ¿puedo visitar?',
    'Vou estar em Florianópolis semana que vem, posso visitar o apartamento?', "I'm visiting Miami next week. Can I see the apartment?",
    'Estoy viviendo en Rosario, ¿puedo visitarlo?', 'Estoy de viaje en Madrid, ¿puedo visitarlo la semana que viene?',
    'Can I visit on the 5th?', 'Can I visit the house on the 30th?', 'Can I visit on January 5th?', 'Can I visit the 3rd floor apartment?',
    "I'm in Boston until Friday. Can I visit?", 'Estoy en Rosario, ¿puedo visitarla el sábado?', 'Soy Ana, de Rosario. Quiero visitarla',
    'Me mudo en Marzo, ¿la puedo visitar?', 'Can we do the visit in Spanish?', 'I found it on Facebook Marketplace. Can I visit?',
    'Can I visit the open house on Sunday?', 'Can I see the place on Sat?', 'Can I visit the apartment on short notice?',
    'Is it possible to visit the apartment in the coming days?', 'Can I visit the pet friendly apartment?',
    'Quiero visitar la casa en compañía de mi esposa', 'Quiero visitar el depto de la inmobiliaria',
    'Quiero visitar la casa de Zonaprop', 'Quero visitar o apartamento no bairro', 'I saw the house on Zillow. Can I visit?',
    'QUIERO VISITAR LA CASA CON MI ESPOSA', 'Can I visit the house at 10 AM?', 'Can I visit the house on 30 May?',
    'Quiero visitar la casa el 30 de Enero', 'Can I schedule a visit at 3 pm?', 'Quiero agendar una visita en Enero',
    'Quero agendar uma visita na Quinta', 'I would like a visit Please', 'Quiero hacer una visita Gracias',
    'Quiero agendar una visita el 5 de Marzo a las 10', 'Can I schedule a visit on Saturday at 10?', 'Can I visit the ocean view apartment?', 'Quiero visitar la casa con Marta',
  );
  texts.push('Quiero visitarla', '¿Puedo visitarla otra vez el sábado?', 'Me gustaría hacer una visita', 'Can we do the visit another day?', '¿Podemos hacer la visita otro día?');
  const wrong = texts.flatMap((text) => {
    const to = [reach(text, [], true).join(), reach(text, ['B'], true).join()];
    return to.join('|') === 'A|B' ? [] : [`${text} -> ${to.join('|')}`];
  });
  expect(wrong).toEqual([]);
});

it.each([
  "I'm looking for a home in Miami. Can I tour this one?",
  "I'm interested in this apartment. Can I visit on Memorial Day?",
])('"this one" is the one of the chat: %s', (text) => {
  for (const [, suggested, justNow] of STATES) expect(reach(text, suggested, justNow)).toEqual(['A']);
});

it.each([
  '¿Tenés otros departamentos para visitar?', '¿Puedo visitar otro departamento?', 'Quiero visitar otras propiedades',
  'Can I visit another apartment?', 'Do you have other apartments I can visit?', 'Quero visitar outro apartamento',
  'Me gusta la de Palermo, ¿puedo visitar otro depto?', 'Can I visit a different house?', '¿Puedo visitar algún otro?',
  'I saw your apartment in Recoleta, can I visit it?', 'I saw your listing in Recoleta on Zillow. Can I schedule a visit?',
  'Quiero visitar el depto que tenés en Recoleta', 'Quiero visitar la casa que publicaste en Recoleta',
  'Can I visit the apartment you have in Recoleta?', 'Quero visitar o apartamento que vocês têm em Moema',
  'Hi! The place you are renting out in Wynwood looks great, can I visit?', 'Can I visit 120 W 45th Street on Saturday?',
  'Can I visit the apartment on 63rd Street?', 'Can I visit 245 E Main St?', 'Can I visit the one on W 45th?',
  'Quiero visitar el depto en Las Cañitas', 'Quiero visitar la casa en Los Olivos', 'Quiero visitar el depto del Centro',
  'Quero visitar o apartamento em Boa Viagem', 'Quero visitar o apartamento no Bom Retiro', 'Can I visit the house in Las Olas?',
  'Can I visit the house in Winter Park?', 'Can I visit the house on Spring Street?', 'Can I visit the condo on Ocean Drive?',
  'Quiero visitar Villa Urquiza', 'Quiero agendar una visita en Villa Urquiza', 'Quiero visitar el depto que tenés en Villa Urquiza',
  'Hola, vi el aviso en Villa Urquiza, ¿puedo visitarlo?', 'Quero visitar Campo Belo',
  'Hola, estoy interesada en el depto de Recoleta. ¿Puedo visitarlo?', 'Estoy interesado en visitar la casa de Recoleta',
  'Olá, estou interessado no apartamento em Moema, posso visitar?', 'Estoy muy interesada en la casa de Recoleta, quiero visitarla',
  'Estoy interesado en el PH de Villa Urquiza, ¿cuándo lo puedo visitar?', "I'm in love with the house in Wynwood. Can I visit it?",
  'Viajo el viernes para visitar la casa de Recoleta', 'Estoy buscando en Recoleta, ¿puedo visitar?',
  'Can I visit the 2 bedroom apartment in Recoleta?', 'Quiero visitar el departamento de 2 ambientes en Recoleta',
  'Can I visit your property in Recoleta?', 'Quiero visitar esa casa de Recoleta', 'quiero visitar la casa de recoleta',
  'Can I visit the house at 45 Main Street?', 'Can I visit 45 Main Street?', 'Quiero visitar Libertador 4500',
  "I'd like to schedule a viewing at 45 Main Street on Saturday", "I'm interested in the house at 45 Ocean Drive. Can I visit?",
  'Can I visit 45 Thames?', 'Quiero visitar el lote en Pilar', 'Quiero visitar el inmueble de Recoleta',
  '¿Tenés algo más para visitar?', '¿Puedo visitar algo más?', 'Do you have anything else I could visit?', '¿Se pueden visitar otros?',
  'Quiero visitar un departamento en Recoleta', '¿Tenés algo en Recoleta para visitar?', 'Quero visitar um apartamento em Moema',
  'Can I visit an apartment in Recoleta?', 'Do you have anything in Recoleta I can visit?', '¿Hay casas en Recoleta para visitar?',
  'Quiero visitar una casa en Belgrano',
])('does not take the one of the chat for another: %s', (text) => {
  for (const [, suggested, justNow] of STATES) {
    const to = reach(text, suggested, justNow);
    expect(to.length > 1 || (text.includes('Belgrano') && to[0] === 'B'), to.join()).toBe(true);
  }
});

describe('homes on numbered streets', () => {
  const homes = [
    listing('A', 'Chelsea', '88 Lenox Ave'),
    listing('B', '', '245 E 63rd St'),
    listing('C', '', '350 5th Ave'),
    listing('D', '', '120 SW 8th St'),
    listing('E', '', '450 Alhambra Cir'),
    listing('F', '', '10 Lakeview Ter'),
  ];
  it.each([
    ['Can I visit 245 E 63rd St?', 'B'],
    ['Can I visit 245 E 63rd Street?', 'B'],
    ['Can I visit 245 East 63rd Street on Saturday?', 'B'],
    ['Can I schedule a tour of 245 E 63rd?', 'B'],
    ['Can I visit 245 63rd street?', 'B'],
    ['Can I visit the apartment on 63rd Street?', 'B'],
    ['Can I visit the one on E 63rd?', 'B'],
    ['Can I visit 350 5th Avenue?', 'C'],
    ['Can I visit the apartment on 5th Ave?', 'C'],
    ['Can I visit 120 SW 8th Street?', 'D'],
    ['Can I visit 88 Lenox Avenue?', 'A'],
    ['Can I visit on the 5th?', 'A'],
    ['Can I visit on the 8th at 3?', 'A'],
    ['Can I tour 450 Alhambra Circle?', 'E'],
    ['Can I tour 450 Alhambra on Friday?', 'E'],
    ['Can I visit 10 Lakeview Terrace?', 'F'],
    ['Can I tour the apartment on 63rd?', 'B'],
    ["Is the apartment on 63rd still available? I'd love to schedule a tour", 'B'],
    ['Can I tour the one on 8th?', 'D'],
    ['Can I tour the apartment on 5th at 3pm?', 'A'],
    ['Can I tour the apartment on the 8th?', 'A'],
    ['Can I tour the apartment on 8th of May?', 'A'],
    // Another number, or another street: ask.
    ['Can I tour the apartment on 45th?', '*'],
    ['Can I tour the one on 7th?', '*'],
    ['Can I visit 120 W 45th St?', '*'],
    ['Can I visit 900 5th Ave?', '*'],
    ['Can I visit the apartment on 5th Street?', '*'],
  ])('%s -> %s', (text, id) => {
    expect(detectViewingIntent(text)).toBe(true);
    const to = otherListingsMeant(text, homes, 'A', [], true);
    if (id === '*') expect(to.length).toBeGreaterThan(1);
    else expect(to.length === 0 ? ['A'] : to).toEqual([id]);
  });
});

describe('they turn down the one we suggested', () => {
  const NO = [
    'Belgrano me queda lejos, ', 'No gracias, ', 'No, ', 'Belgrano no. ', 'Ese no. ', 'No me convence. ', 'Es muy caro. ',
    'No thanks. ', 'Not the Belgrano one. ', 'Belgrano is too far for me. ', 'Too expensive. ', "I don't like that one. ",
    'Belgrano não. ', 'Não, obrigado. ', 'Muito caro. ', 'Não gostei. ',
  ];
  const ASK = [
    'quiero visitar el depto', 'solo quiero visitar el depto', '¿puedo visitar la casa el sábado?',
    'can I visit the apartment on Saturday?', 'I want to visit the house', 'quero visitar o apartamento',
  ];
  it('never books that one without asking', () => {
    const texts = [
      ...NO.flatMap((no) => ASK.map((ask) => no + ask)),
      'Quiero visitar el depto, no el de Belgrano', 'Can I visit the apartment, not the Belgrano one?',
    ];
    const wrong = texts.flatMap((text) =>
      [true, false].flatMap((justNow) => {
        const to = reach(text, ['B'], justNow);
        return to.includes('A') ? [] : [`${text} -> ${to.join()}`];
      }),
    );
    expect(wrong).toEqual([]);
  });
  it.each(['Sí, quiero visitar el depto', 'Dale, ¿puedo visitarlo el sábado?', 'Great, can I visit it?',
    'Esta es muy cara, ¿puedo hacer una visita?', '¿Queda lejos de la de Palermo? Quiero visitarla', 'This is too expensive. Can I visit?', 'Ótimo, quero visitar o apartamento'])(
    'books it when they like it: %s',
    (text) => expect(reach(text, ['B'], true)).toEqual(['B']),
  );
});

describe('a street named after its city', () => {
  const homes = [
    listing('brickell', 'Brickell', '1200 Brickell Bay Dr'),
    listing('gables', 'Coral Gables', ''),
    listing('wynwood', 'Wynwood', '2700 N Miami Ave'),
  ];
  const meant = (text: string, suggested: string[] = []) =>
    otherListingsMeant(text, homes, 'brickell', suggested, suggested.length > 0);
  it.each([
    'Can I tour the apartment in Miami?',
    "I'm interested in the apartment in Miami. Can I schedule a tour?",
    'Can I schedule a visit in Miami on Saturday?',
  ])('asks which one: %s', (text) => {
    expect(meant(text)).toContain('brickell');
    expect(meant(text, ['gables'])).toContain('brickell');
  });
  it.each(["I'm moving to Miami in March. Can I tour the apartment?", "I'll be in Miami next week, can I tour the apartment?"])(
    'is not named by where they go: %s',
    (text) => expect(meant(text, ['gables', 'wynwood'])).not.toEqual(['wynwood']),
  );
  it.each(['Can I tour the one on Miami Ave?', 'Can I tour the one on Miami?', 'Can I tour 2700 N Miami?'])(
    'is still named as a street: %s',
    (text) => expect(meant(text)).toEqual(['wynwood']),
  );
});

it.each(['Vivo en Palermo, ¿puedo visitar el depto?', 'Trabajo en Palermo, ¿puedo visitarlo a la tarde?', 'I live in Palermo. Can I tour the apartment?'])(
  'living there does not ask for the one there: %s',
  (text) => {
    expect(reach(text, ['B'], true).sort()).toEqual(['A', 'B']);
    expect(reach(text, [], true)).toEqual(['A']);
  },
);
