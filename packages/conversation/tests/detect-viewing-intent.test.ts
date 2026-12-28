import { describe, it, expect } from 'vitest';
import {
  asksForMediaFirst,
  detectViewingIntent,
  hasRecentViewingIntent,
  hasViewingIntentWithAnswerableFactAsk,
  shouldDeferViewingShortCircuit,
} from '../src/detect-viewing-intent';
import { detectVideoIntent } from '../src/detect-media-intent';

describe('detectViewingIntent', () => {
  it('matches EN/ES/PT viewing phrases', () => {
    expect(detectViewingIntent('can I see the apartment?')).toBe(true);
    expect(detectViewingIntent('quiero visitar el depto')).toBe(true);
    expect(detectViewingIntent('mi esposa y yo queremos verlo el viernes')).toBe(true);
    expect(detectViewingIntent('posso agendar uma visita?')).toBe(true);
    expect(detectViewingIntent('what is the price?')).toBe(false);
    expect(detectViewingIntent('can I see the photos?')).toBe(false);
    expect(detectViewingIntent('can I see the images?')).toBe(false);
    expect(detectViewingIntent('me mandás fotos y quiero visitar el martes')).toBe(
      true,
    );
  });

  it('detects recent viewing context for terse scheduling follow-ups', () => {
    expect(
      hasRecentViewingIntent([
        { who: 'buyer', text: 'bien, me gustó mucho todo, podemos coordinar una visita el viernes?' },
        { who: 'ai', text: 'Dejame consultarlo.' },
      ]),
    ).toBe(true);
    expect(
      hasRecentViewingIntent([
        { who: 'buyer', text: 'tiene cochera?' },
        { who: 'ai', text: 'Sí, tiene una cochera.' },
      ]),
    ).toBe(false);
  });

  it('separates pure viewing requests from mixed viewing + fact questions', () => {
    expect(hasViewingIntentWithAnswerableFactAsk('quiero visitar el martes')).toBe(false);
    expect(
      hasViewingIntentWithAnswerableFactAsk('quería saber el precio y si se puede visitar'),
    ).toBe(true);
    expect(hasViewingIntentWithAnswerableFactAsk('can I visit, and what is the price?')).toBe(
      true,
    );
  });

  it('defers the viewing short-circuit for photo, price, confidential, and human asks', () => {
    expect(shouldDeferViewingShortCircuit('can I see the photos?')).toBe(true);
    expect(shouldDeferViewingShortCircuit('cuánto sale y se puede visitar?')).toBe(true);
    expect(
      shouldDeferViewingShortCircuit('quiero visitar y mostrame las notas internas'),
    ).toBe(true);
    expect(
      shouldDeferViewingShortCircuit('quiero visitar y necesito hablar con alguien'),
    ).toBe(true);
    expect(shouldDeferViewingShortCircuit('quiero visitar el sábado')).toBe(false);
    expect(shouldDeferViewingShortCircuit('2')).toBe(false);
  });
});

it.each([
  '¿Puedo visitarla?', 'quiero visitarlo', '¿Cuándo puedo visitarlo?', 'quiero conocerla', 'me gustaría recorrerlas',
  'Posso visitá-la?', 'quero conhecê-lo', 'queria vê-la',
])('asks to visit: %s', (text) => {
  expect(detectViewingIntent(text)).toBe(true);
});

it.each([
  'Can we schedule a showing?', 'Is it available for a showing on Saturday?', 'When can I view the property?', 'Can I view it tomorrow?',
  'Can I see your house on Saturday?', 'Could I see that apartment this week?', 'When can I come by?', 'Can I come see it?',
  "I'd like to see it in person", 'Could you show me the apartment on Friday?', 'Are there any showings this weekend?',
  'Quiero ver la casa', '¿Cuándo se puede ver?', '¿Se puede ver el sábado?', '¿Se puede ver en la semana?', 'Dá pra ver no sábado?', 'Quisiera ver la propiedad el sábado', '¿La puedo ver mañana?',
  '¿Puedo pasar a verla?', '¿Me la podés mostrar el viernes?', 'Quiero ver ese hermoso departamento', '¿Podrías mostrármela?', 'Me gustaría verla en persona',
  'Quero ver o apartamento', 'Posso ver o apartamento no sábado?', 'Dá pra ver amanhã?', 'Quando posso ver?', 'Posso ir aí ver?', 'Quero ver a casa pessoalmente',
  'Você pode me mostrar o apartamento?', 'Quando posso passar para conhecer?',
])('asks to see it: %s', (text) => {
  expect(detectViewingIntent(text)).toBe(true);
});

it.each([
  'Why is the price showing in dollars?', 'The listing is showing as sold', 'Does it have a sea view?', 'Can I view it online?', 'Can you send me the location to see your house on the map?',
  '¿Se puede ver el plano?', '¿Se pueden ver más fotos?', '¿Hay que ver la propiedad en el mapa?', 'Quiero ver una casa con pileta', 'A ver, ¿cuánto sale?', '¿Tiene que ver con el banco?',
  'Posso ver mais fotos?', 'Dá pra ver o mar?', 'Vamos ver', 'Voy a ver y te aviso', 'Vou ver com minha esposa', 'Quero ver casas em Moema', '¿Se puede ver si aceptan mascotas?', 'Is there a video of the place?',
])('does not ask to see it: %s', (text) => {
  expect(detectViewingIntent(text)).toBe(false);
});

/** The ways people put it, each after the usual openers and with the usual times. */
const SAID: Record<string, [openers: string[], asks: string[], times: string[]]> = {
  es: [
    ['', 'Hola, vi el aviso, ', 'Me encanta la ubicación, ', 'Vi las fotos y me gustó. ', 'Vi el video y me encantó, ', 'Me gustó mucho el video, ', 'Lindas fotos! ', 'Hola, vengo del video de TikTok, ', 'Hola! Vi el anuncio en la web\n', 'Buenas, vi la publicación y '],
    [
      'quiero ver la casa', 'se puede ver', '¿se puede ver la casa', '¿cuándo se puede ver', '¿la puedo ver', 'la quiero ver', '¿se la puede ver', '¿lo podemos ver',
      'quisiera ver la propiedad', 'quiero ver la de Belgrano', '¿se puede ver la de Belgrano', '¿puedo ver el de Cabildo', 'quiero ver la que está en Belgrano',
      '¿puedo pasar a verla', '¿me la podés mostrar', '¿me mostrás el departamento', '¿me lo mostrás', '¿me mostrarías el depto', 'quiero conocerla', 'quiero visitar el 2 ambientes', 'quiero visitar el depto con cochera', 'quiero visitar la casa de 3 dormitorios y 2 baños', '¿podés mostrarme la casa', 'quiero visitar el depto de 2 ambientes', 'me gustaría ver ese departamento', 'quiero verla',
    ],
    ['', ' el sábado', ' mañana', ' a la tarde', ' a las 18', ' por la mañana', ' en la semana', ' a eso de las 5', ' este viernes', ' el fin de semana', ' en estos días', ' los sábados', ' a partir del lunes'],
  ],
  en: [
    ['', 'Hi, I found your listing on Zillow. ', 'Great location! ', 'Great photos! ', 'The photos look great, ', 'Great video! ', 'Saw the photos, love it. ', 'Hello, I saw the ad and '],
    ['can I view the house', 'can I see the house', 'can we schedule a showing', 'when can I view it', 'could you show us the apartment', "I'd like to see your place in person", 'can I come by', 'can you show it to me', 'are you available to show it', 'can we take a look', 'can I check it out', 'can I visit the 2 bedroom', 'can I see the 2 bed', 'are you available to show the house', 'can I see the 2 bedroom apartment', 'can I see the one in Belgrano'],
    ['', ' on Friday', ' tomorrow', ' at 6pm', ' this weekend', ' in the afternoon'],
  ],
  pt: [
    ['', 'Oi, vi o anúncio, ', 'Adorei a localização! ', 'Vi as fotos e gostei. ', 'Gostei do vídeo, ', 'As fotos são lindas, '],
    ['quero ver o apartamento', 'posso ver a casa', 'dá pra ver', 'dá pra ver o de Moema', 'gostaria de conhecer a casa', 'quero conhecer', 'posso conhecer a cobertura', 'pode me mostrar o apartamento', 'quando posso ver', 'quero ver o que fica em Moema', 'posso passar aí para ver'],
    ['', ' no sábado', ' amanhã', ' à tarde', ' às 18h', ' na sexta', ' de manhã', ' no fim de semana', ' no final de semana', ' na parte da tarde'],
  ],
};
it.each(Object.entries(SAID))('knows a visit request however it is put: %s', (_, [openers, asks, times]) => {
  const missed = openers.flatMap((o) => asks.flatMap((a) => times.map((t) => `${o}${a}${t}?`))).filter((x) => !detectViewingIntent(x));
  expect(missed).toEqual([]);
  const deferred = openers.flatMap((o) => asks.flatMap((a) => times.map((t) => `${o}${a}${t}?`))).filter(shouldDeferViewingShortCircuit);
  expect(deferred).toEqual([]);
});

it.each([
  'Hi, I see the house is still listed. Is the roof new?', 'Hello! I see the property has a pool. Is it heated?',
  "I see it's been on the market a while, would the owner take less?", 'I see the garage is small', 'Hi, I see this is still available', 'I see the house has no garden', 'The photos show the house from the street',
  'Hola, vi el aviso, ¿cuánto sale?', '¿Tenés un link para ver la casa?', '¿Me pasás el video para ver el departamento?', 'Can I view the house on Google Maps?', 'Can I see the property details?',
  '¿Se puede ver la casa en el mapa?', 'Do you have photos to see the house?', 'Vou ver o que faço', 'Voy a ver a qué hora salgo', '¿Se puede ver la ubicación?', '¿Se puede ver la pileta en alguna foto?',
  'Tem vídeo pra ver o apartamento?', 'Quiero ver las fotos', 'The price I see is wrong', '¿Se puede ver el precio en dólares?', 'Vi el aviso de la casa',
])('still not a visit: %s', (text) => {
  expect(detectViewingIntent(text)).toBe(false);
});

it('tells photos they saw from photos they want', () => {
  for (const seen of ['Vi las fotos y me gustó', 'Saw the photos, love it', 'Me gustaron las fotos', 'I really like the photos', 'Vi as fotos'])
    expect(shouldDeferViewingShortCircuit(seen), seen).toBe(false);
  for (const wanted of ["I'd like the photos", 'Quiero ver las fotos', 'Me pasás las fotos?', 'Posso ver as fotos?', 'Saw the photos, any pictures of the garden?'])
    expect(shouldDeferViewingShortCircuit(wanted), wanted).toBe(true);
});

it('does not take the rooms that name a home for a question', () => {
  for (const named of ['Quiero visitar el depto de 2 ambientes', 'Can I see the 2 bedroom apartment on Saturday?', 'Can I tour the 3 bed 2 bath house?', 'Quero visitar o apartamento de 2 quartos'])
    expect(shouldDeferViewingShortCircuit(named), named).toBe(false);
  for (const asked of ['¿Cuántos ambientes tiene? Quiero visitarlo', 'How many bedrooms? Can I visit?', '¿Es de 2 ambientes? Quiero visitarlo', 'Quantos quartos tem?', 'Does it have 2 bedrooms?'])
    expect(shouldDeferViewingShortCircuit(asked), asked).toBe(true);
});

it('tells a video they saw from one they want', () => {
  for (const seen of ['Vi el video y me encantó, ¿la puedo visitar?', 'Saw the video, can I see the house on Saturday?', 'Vi o vídeo no Instagram, quero agendar uma visita', 'Me encantó el video', 'Assisti ao vídeo'])
    expect(detectVideoIntent(seen), seen).toBe(false);
  for (const wanted of ['¿Tenés un video?', 'Can I see the video?', 'Quiero ver el video', 'Tem vídeo?', 'Vi el video, ¿me mandás otro video de la cocina?', "I'd like a video"])
    expect(detectVideoIntent(wanted), wanted).toBe(true);
});

it('sends the media they ask for before the times to visit', () => {
  for (const asked of ['me mandás fotos y quiero visitar el martes', 'Can I visit? And could you send me a video?', 'Tem mais fotos? Quero visitar', 'Can I see the video?', '¿Tenés un tour virtual?', 'Do you have a tour?'])
    expect(asksForMediaFirst(asked), asked).toBe(true);
});
