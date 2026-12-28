import { describe, expect, it } from 'vitest';
import { detectVisitChange, isBareCancel } from '../src/detect-visit-change';

describe('detectVisitChange', () => {
  it.each([
    'I need to cancel my viewing',
    "I can't make it to the viewing",
    'I won’t be able to come tomorrow',
    'Can we reschedule?',
    'Could we move the viewing to Friday?',
    'What time is the viewing?',
    'When was our visit?',
    "I'm running a bit late",
    'Quiero cancelar la visita',
    'No voy a poder ir',
    'No puedo ir a la visita de mañana, la cancelo',
    'no puedo mañana',
    '¿A qué hora era la visita?',
    'Podemos cambiar el horario?',
    'quiero reprogramar',
    'llego un poco tarde',
    'Preciso cancelar a visita',
    'Não vou poder ir na visita amanhã',
    'nao consigo ir',
    'Quero remarcar',
    'Que horas é a visita?',
    'Dá para mudar o horário?',
  ])('%s', (text) => expect(detectVisitChange(text)).toBe(true));

  it.each([
    'I want to visit the house',
    'Can I see it on Friday?',
    'Can I book another viewing?',
    'Quiero visitarla',
    '¿Puedo visitar también la de Belgrano?',
    'Quero agendar uma visita',
    'Is there a garage?',
    'When is it available?',
    '¿Cuándo es la entrega?',
    'Quando é a entrega das chaves?',
    'When can I move in, any day?',
    '¿Cuándo tengo que pagar la reserva?',
    'No quiero pagar expensas',
    '¿Cuándo puedo visitarla?',
    'Quando posso visitar?',
    'When can I visit?',
    'tiene cancha de tenis?',
    '1',
  ])('not: %s', (text) => expect(detectVisitChange(text)).toBe(false));
});

it('knows a message that says nothing but cancel', () => {
  for (const text of ['Cancelar', 'cancel please', 'Cancelar por favor', 'Por favor, cancelar', 'CANCEL!', 'Cancelo, gracias'])
    expect(isBareCancel(text), text).toBe(true);
  for (const text of ['stop', 'cancelar suscripción', 'cancel all', 'baja'])
    expect(isBareCancel(text), text).toBe(false);
});

it.each([
  'Confirmo la visita', 'Confirmo visita', 'Gracias! nos vemos mañana en la visita', 'See you at the viewing',
  'Ya no quiero la visita', 'Ya no me interesa la visita', 'I no longer want the viewing', 'qual o horário da visita?',
  'tenemos la visita mañana?', 'cuál es la dirección para la visita?', 'Confirmo a visita',
  'Tengo una pregunta sobre la visita',
])('is about the visit they have: %s', (text) => {
  expect(detectVisitChange(text)).toBe(true);
});

it.each([
  'Quiero agendar otra visita', 'Quiero coordinar una visita al depto de Belgrano', 'Can I schedule another viewing?',
  'quero marcar uma visita', '¿Puedo visitar la de Belgrano?', 'Quiero hacer una visita', 'Can we visit the one in Palermo?',
  'Can you send me the virtual tour?',
])('asks for a new one: %s', (text) => {
  expect(detectVisitChange(text)).toBe(false);
});

it.each([
  '¿Podemos verla el viernes en vez del jueves?', '¿tenés otro horario?', '¿Me podés dar otro horario para visitar?',
  'Can I visit on Friday instead?', 'is there another time?', 'Posso visitar na sexta em vez de quinta?', 'tem outro horário?',
])('wants another time: %s', (text) => {
  expect(detectVisitChange(text)).toBe(true);
});

it.each(['¿Tenés otra casa en vez de esta?', 'I would like a house instead', 'tem outra casa?'])('is about another home: %s', (text) => {
  expect(detectVisitChange(text)).toBe(false);
});

it.each(['Cancelar', 'Hola, cancelar', 'Hola\nCancelar', 'Cancelar\nGracias', 'Buenas tardes, cancelar por favor', 'Oi, cancelar', 'Sorry, cancel'])(
  'only calls something off: %s',
  (text) => expect(isBareCancel(text)).toBe(true),
);

it.each(['cancelar suscripción', 'Hola, no me escriban más', 'stop, cancelar todo'])('says more than that: %s', (text) => {
  expect(isBareCancel(text)).toBe(false);
});

it.each([
  'La visita agendada para mañana sigue en pie?', 'La visita que coordinamos sigue en pie?', 'Puedo ir con mi esposa a la visita programada?',
  'a visita agendada para amanhã está de pé?', 'is the viewing we scheduled still on?', 'the viewing we set up is still on?',
  'Voy a llegar tarde', 'Voy a llegar 10 minutos tarde', 'estoy demorado', 'Vou me atrasar', 'vou chegar 10 minutos atrasado',
  '¿Podemos pasarla al viernes?', '¿La podemos cambiar para el viernes?', '¿podemos moverla a las 5?', 'podemos mudar para sexta?',
  'Can we move it to Friday?', 'can we make it 5pm?', 'could we do it a bit later?', '¿puedo ir más temprano?',
])('is about the visit they have: %s', (text) => {
  expect(detectVisitChange(text)).toBe(true);
});

it.each([
  'quiero agendar la visita', 'me agendás una visita?', '¿coordinamos una visita?', 'can we set up a viewing?', 'Can I schedule the viewing?',
  '¿el precio puede cambiar?', '¿pasa el colectivo por ahí?', '¿se puede pagar a 30 días?', 'does it have a later move-in date?',
])('is not about a visit they have: %s', (text) => {
  expect(detectVisitChange(text)).toBe(false);
});
