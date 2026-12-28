/**
 * Buyer messages judged by hand, not by the detector. An opt-out ends the
 * thread for good, so both lists matter: a miss annoys someone who said stop,
 * a false alarm loses a client. When judgement is hard, the message belongs in
 * KEEPS and the model answers it.
 */
const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

export const OPTS_OUT = lines(`
  STOP
  Stop.
  Stop!!!
  stop 🛑
  please stop
  just stop
  stop it
  stop all
  STOP NOW
  stop, thanks
  Stop. Not interested
  not interested, stop
  hi, please stop
  unsubscribe
  Unsubscribe please
  please unsubscribe me from these texts
  I want to unsubscribe
  how do I unsubscribe?
  opt out
  opt-out
  I'd like to opt out
  I want to opt out of these messages
  cancel
  cancel please
  quit
  stop messaging me
  stop texting
  stop texting me at this number
  stop calling
  stop calling me this late
  stop calling my wife
  stop contacting me
  stop contacting us please
  stop writing to me
  stop emailing me
  stop spamming me
  stop harassing me
  can you stop texting me?
  could you please stop messaging me
  I want you to stop contacting me
  I asked you to stop texting me
  stop sending me messages
  stop sending me listings
  stop sending me all these listings
  stop sending messages
  stop sending these
  stop sending me stuff
  stop sending me listings I didn't ask for
  stop the messages
  stop all messages
  stop these texts please
  enough with the texts
  enough messages
  no more messages
  no more texts please
  I don't want any more messages
  I don't want more texts from you
  I don't want to receive any more messages
  I don't want to receive listings
  I do not want to be contacted
  I don't want you to contact me again
  I don't want to hear from you again
  don't contact me
  Do not contact me again.
  please don't contact me anymore
  don't message me
  don't text me
  don't text or call me
  don't ever text me again
  never contact me again
  never text me again
  don't write to me
  don't call me again
  don't call me anymore
  please do not call me ever again
  don't bother me
  don't bother me again
  don't send me anything else
  don't send me anything
  don't send me any more messages
  do not send me any more listings
  don't send me more texts, I already bought
  leave me alone
  please leave me alone
  just leave me alone
  remove me
  remove me from your list
  please remove me from this list
  take me off your list
  take me off the list please
  take my number off your list
  delete my number
  please delete my number
  lose my number
  I bought already, please stop messaging me
  I found a place, stop texting me thanks
  Wrong number, stop texting me
  don't contact me for now
  don't contact me, I'm going with another agent
  do not disturb

  BAJA
  baja
  Baja.
  baja por favor
  baja, gracias
  de baja
  la baja por favor
  dar de baja
  darme de baja
  quiero darme de baja
  Hola, quiero darme de baja
  me quiero dar de baja
  me doy de baja
  dame de baja
  denme de baja
  denme de baja por favor
  quiero que me den de baja
  me podés dar de baja?
  me pueden dar de baja por favor
  podrían darme de baja de la lista
  quiero darme de baja de estos mensajes
  dar de baja mi número
  den de baja mi número
  solicito la baja
  quiero la baja
  parar
  pare
  paren
  paren por favor
  basta
  basta ya
  Basta, no me interesa
  cancelar
  cancelar por favor
  cancelar suscripción
  quiero cancelar la suscripción
  desuscribirme
  quiero desuscribirme
  desuscribir
  no molestar
  no molesten
  no molesten más
  no me molestes
  no me molesten más
  no me molesten con mensajes
  no nos molesten
  no me contactes
  no me contactes más
  no me contacten
  no me contacten más, gracias
  no me contacten nunca más
  no me escribas
  no me escribas más
  no me escribás más
  No me escriba más
  no me escriban
  no me escriban más por favor
  no me escriban más, ya compré
  no me escriban, ya alquilé
  no me escriban más a este número
  no me escriban por WhatsApp
  no me vuelvan a escribir
  no me vuelvas a contactar
  no vuelvan a escribirme
  no me sigan escribiendo
  no sigan escribiéndome
  nunca más me escriban
  nunca más me contacten
  no escriban más
  no llamen más
  no me llamen
  no me llamen más
  no me hablen más
  no quiero que me escriban
  no quiero que me escriban más
  no quiero que me contacten
  no quiero que me vuelvan a llamar
  no quiero que me manden nada
  no quiero que me manden más mensajes
  no quiero que me molesten
  no quiero que me molesten más
  no me manden nada
  no me manden nada más
  no me manden más
  no me mandes más
  no me manden más mensajes
  no manden más mensajes
  no me mandes información
  no me manden más info
  no me manden más propiedades
  no me manden más opciones, ya compré
  no me envíes nada
  no me envíen más publicidad
  no me envíen más notificaciones
  no me envíen más ofertas
  no quiero recibir más mensajes
  no quiero recibir mensajes
  no quiero recibir nada
  no quiero recibir publicidad
  no quiero recibir más propiedades, gracias
  ya no quiero recibir mensajes
  no deseo recibir más información
  no quiero seguir recibiendo mensajes
  no quiero más mensajes
  no quiero mensajes
  no quiero más notificaciones
  no quiero más publicidad
  no quiero nada más
  no quiero nada más, gracias
  no quiero saber nada más
  no más mensajes
  no más mensajes por favor
  no más whatsapps
  dejá de escribirme
  deja de mandarme mensajes
  dejá de mandarme cosas
  dejá de molestar
  dejen de escribir
  dejen de escribirme
  dejen de contactarme
  dejen de molestarme
  dejen de molestar
  dejen de joder
  dejen de mandarme propiedades
  dejen de mandar mensajes a las 3 de la mañana
  dejen de spamear
  pueden dejar de escribirme
  quiero que dejen de escribirme
  no me interesa, dejen de escribirme
  no gracias dejen de escribirme
  quiero dejar de recibir mensajes
  paren de escribirme
  paren de mandarme mensajes
  pará de escribirme
  basta de mensajes
  basta de spam
  basta de llamarme
  cortenla con los mensajes
  déjenme en paz
  dejame en paz
  dejame tranquilo por favor
  sacame de la lista
  sáquenme de la lista
  sáquenme de su base de datos
  quiero que me saquen de la lista
  bórrenme de la lista
  borrame de tu lista
  eliminame de la lista por favor
  borrá mi número
  borren mi número
  eliminen mi contacto
  número equivocado, no me escriban más
  soy menor, no me escriban

  SAIR
  sair
  quero sair
  sair da lista
  sair dessa lista
  parem
  pare, por favor
  chega
  cancelar inscrição
  descadastrar
  quero me descadastrar
  me descadastre
  me descadastrem por favor
  não me contate
  não me contate mais
  não me contatem mais, obrigado
  não me escreva
  não me escreva mais
  Não me escreva mais
  não me escrevam mais
  não escrevam mais
  Não me chame mais
  não me chamem mais
  não me chame mais, já comprei
  não me liguem mais
  não me ligue nunca mais
  não me ligue mais por favor
  nunca mais me escreva
  nunca mais me mande mensagem
  não me perturbe
  não me perturbe mais
  não me incomode mais
  não me incomodem
  não me mande mensagem
  não me mande mais mensagem
  não me mandem mais mensagens
  não mande mais mensagens
  não mandem mais nada
  não me mande nada
  não me mande mais nada
  não me manda mais mensagem
  não me envie mais nada
  não me enviem mais propaganda
  não envie mais mensagens
  não me mande mais imóveis
  não quero mais
  não quero mais, obrigada
  Não quero mais receber mensagens
  não quero mais receber nada
  não quero mais mensagens
  não quero mais contato
  não quero receber mensagens
  não quero receber mais nada
  não quero receber propaganda
  não quero que me mandem mensagem
  não quero que me liguem mais
  não quero ser contatado
  Parem de me mandar mensagem
  Pare de mandar mensagens
  parem de enviar mensagens
  pare de me escrever
  parem de me ligar
  parem de me encher
  para de me mandar mensagem
  para de me ligar
  pode parar de me mandar mensagem
  parem de mandar mensagem de madrugada
  quero parar de receber mensagens
  parar de receber
  parar de receber mensagens
  chega de mensagem
  chega de mensagens, por favor
  basta de mensagens
  me deixa em paz
  me deixem em paz
  me remova
  me remova da lista
  me tira da lista
  me tirem dessa lista por favor
  me exclua da lista
  apague meu número
  apaga o meu número
  exclua meu contato
  já comprei, não me mande mais mensagens
  número errado, não me chame mais

  Hola, no me escriban más por favor
  Buenas, ¿me pueden dar de baja? Gracias
  Ya compré, gracias. No me manden más nada
  chicos no me escriban más
  les pido que no me escriban más
  por favor dejen de mandarme cosas
  Les pido por favor que dejen de contactarme
  no quiero que me manden más whatsapp
  no quiero recibir más whatsapps de ustedes
  no me envien mas mensajes de este tipo
  no me interesa más, no me escriban
  STOP!!! no me escriban mas
  quiero que me borren de la lista
  me sacan de la lista por favor?
  me podrían sacar de la lista?
  pueden borrar mi número?
  pueden eliminar mis datos?
  no quiero más spam
  cortala
  déjame de joder
  no me rompan más con mensajes
  deja de insistir
  me tienen cansado con los mensajes, basta
  Please remove my number from your list
  Please remove me from your contacts
  stop texting my phone
  Take me off this list!
  Do not text this number again
  do not text this number
  please stop contacting me, I have an agent
  Please don't text me anymore. Thanks
  don't send me messages
  Stop sending me messages please and thank you
  No more texts
  stop. I already bought
  I no longer want to receive messages
  I no longer want these messages
  please stop sending me messages at night
  STOP SENDING ME THIS
  quit sending me messages
  enough!
  não quero mais receber essas mensagens
  por favor não me mande mais mensagens
  gostaria de sair da lista
  quero cancelar o recebimento de mensagens
  pode me tirar da lista?
  podem me remover da lista por favor
  não quero que me chamem mais
  parem com as mensagens
  pare com isso
  me tira dessa lista
  não me envie mais mensagens, por favor
  favor não me ligar mais
  favor não enviar mais mensagens
  por favor pare de mandar mensagem
  não quero mais receber ofertas
  não entre mais em contato
  não entrem em contato comigo
  no se comuniquen más conmigo
  no quiero más contacto
  no vuelvan a contactarme

  Hola buenas, ya no me escriban más gracias
  Ya no me escriban
  ya no quiero que me escriban
  ya no me manden mensajes
  Perdón pero no quiero más mensajes
  no me mandes más nada por favor
  por favor no me envíen más información de propiedades
  no me interesa recibir más mensajes
  no quiero recibir más avisos
  no quiero recibir más mensajes de esta inmobiliaria
  No quiero que me sigan mandando mensajes
  no me contacten nunca
  no me vuelvan a mandar mensajes
  no molestes más
  no me molestes más por favor
  no molesten más por favor
  dejen de mandarme mensajes por favor!!!
  podrían dejar de mandarme mensajes?
  pueden dejar de llamarme por favor
  dejá de llamarme a las 7 de la mañana
  no quiero estar en esta lista
  me quiero desuscribir
  cómo me doy de baja?
  cómo me desuscribo?
  dame de baja de la lista por favor
  Baja por favor gracias
  BAJA!!!
  Stop please, thanks
  STOP texting me!!!!
  Please, no more messages.
  please take me off your mailing list
  can you take me off your list?
  could you remove me from your list
  I don't want to get any more messages
  I don't want to receive any texts
  do not send me messages again
  don't send me messages ever again
  never message me again
  please never text this number again
  I'm not interested, please don't contact me again
  stop bothering me with listings
  You keep texting me. Stop.
  unsubscribe me
  how can I opt out?
  Olá, não quero mais receber mensagens de vocês
  não me mandem mais mensagens por favor
  não quero mais receber imóveis
  não me envie mais imóveis, já aluguei
  por favor parem de me mandar mensagens
  para de mandar mensagem
  parem de me perturbar
  pode parar de me ligar?
  não quero mais ser contatado
  quero me descadastrar da lista
  me tira da sua lista
  como faço para sair da lista?
  não me procurem mais
  sair por favor

  no me escriban más chicos
  no me escriban mas, estoy podrido de sus mensajes
  No me escriban mas o los denuncio
  no me contacten más o los bloqueo
  ya les dije que no me escriban más
  les dije mil veces que no me escriban
  no me escriban nunca más en la vida
  no me manden más nada chicos
  no me manden más cosas
  no quiero que me manden más propiedades
  no me mandes más mensajes, por favor
  no me mandes mas mensajes xfa
  dejen de mandarme mensajes ya encontré
  paren de mandar cosas
  basta de mensajes ya
  baja ya
  quiero darme de baja ya mismo
  quisiera darme de baja del servicio de mensajes
  stop messaging me or I'll report you
  stop texting me I already found a place
  stop texting me about listings
  don't text me I'm not interested
  don't contact me again or I'll block you
  do not contact me further
  please stop all communication
  please stop
  don't message me again about anything
  I said stop
  I told you to stop texting me
  unsubscribe from all
  remove me from all lists
  não me mande mais mensagens senão vou bloquear
  não me mandem mais mensagens, já falei
  já pedi para não me mandarem mais mensagens
  não me escreva mais por favor já comprei
  parem de mandar essas mensagens
  pare de me mandar imóveis
  não quero mais receber mensagens da imobiliária

  no me escriban mas porfa ya compre
  no me escriban mas porfa, ya conseguí
  ya conseguí depto, no me manden más opciones
  gracias pero ya no me manden más nada
  no necesito más info, no me escriban
  no me interesa, borrame
  no me interesa nada, no me contacten más
  quiero que no me escriban más
  quiero que no me manden más mensajes
  les pido que me borren de su lista
  me dan de baja por favor?
  me das de baja?
  no me hinchen más
  no me jodan más
  dejame de escribir
  ya basta de escribirme
  no me envies mas nada gracias
  stop messaging us
  stop with the messages
  please stop with the texts
  don't text me ever
  do not ever contact me again
  I don't want your messages
  I don't want any messages
  I don't want you to text me
  please take me off this list, thank you
  kindly remove me from your contact list
  wrong person, please stop texting
  you have the wrong number, don't text me
  não quero mais, obrigado, já comprei
  não me mande mais nada por favor
  não me envie mensagens
  não me envie mais msg
  não quero mais msg
  nao me mande msg
  parem de mandar msg
  não me chame mais aqui
  não me chamem mais no whatsapp
  me tira desse grupo
  me remove da lista
  não me mande mais oferta
  não quero que me mande mais nada
  STOP STOP
  stop stop stop!!
  BAJA BAJA
  baja, baja
  BAJA BAJA!!
  Stop! Stop!
  sair sair
  Basta basta
  dar de baja dar de baja
  no me manden más propiedades
  no me mandes más opciones
  no quiero recibir más opciones, gracias
  no me mandes más info
  no me mandes más info, no me interesa esta propiedad
  no me manden más propiedades, ya no quiero visitar nada
  não me mande mais imóveis
  não me mande mais opções, não quero visitar nada
  don't send me more listings
  don't send me any more properties
  don't send me more options please
  stop sending me listings
  stop sending me listings, I don't want to buy anything
  don't send me more listings, I already bought
  no me manden más opciones, ya compré
  no me manden más mensajes, ya elegí esta
  don't send me more messages, I want this to end
  no quiero más opciones ni mensajes, déjenme en paz
  no me manden más propiedades por favor, ya encontré otra
  não me mandem mais imóveis, já fechei com outra imobiliária
  don't send me any more listings, we found a place
  stop sending me properties, I'm not interested
  ya no quiero recibir más propiedades
  no me mandes más opciones, no me gustó ninguna
  não quero mais receber imóveis, não gostei de nenhum
  don't send me more info, I don't like this one
  no me manden más info, no me interesa esta casa
  no quiero recibir más ofertas, quiero que me borren
  stop stop, no more
  basta basta basta
  no me envíen más avisos, ya alquilé
  I don't want to get more listings, I want this to stop
  no me manden más info, quiero esto terminado
  no me mandes más opciones, compré esta semana
  no me manden más propiedades, alquilé este mes
  don't send me more listings, I found one of my own
  no me manden más info, esta es la última vez que lo pido
  don't send me more listings, that is final
  não me mande mais opções, comprei essa semana
  stop sending me listings, that one is great but I already bought
  no me manden más propiedades, reservé otra
`);

export const KEEPS = lines(`
  can you stop by tomorrow?
  could we stop by on Saturday
  is there a bus stop nearby?
  the bus stops at the corner
  does the train stop near the building?
  I had to stop looking for a month
  I stopped texting the owner
  if I stop texting it's because I'm driving
  don't stop sending me listings
  please don't stop texting me
  I can't stop looking at the photos
  we can stop calling it a studio
  stop calling me, text me instead
  stop calling me, WhatsApp is better
  stop calling, just text me
  stop sending me houses without parking
  stop sending me listings in Brooklyn
  stop sending me listings over 500k
  stop sending me one-bedroom apartments
  stop sending me blurry photos
  stop contacting the owner directly, I'll do it
  don't call me, text me
  please don't call me
  don't call me at work
  don't text me tonight
  don't text me before 9
  don't message me on Sundays
  don't contact me until Monday
  don't contact me by phone
  don't contact me by email, text me here
  don't contact me unless the price drops
  don't contact me until you have something with a garden
  don't contact me if it has no parking
  don't text me in Spanish please
  don't contact me, I'll contact you
  don't message me, I'll let you know
  don't send me anything over 300k
  don't send me anything without a balcony
  don't send me more photos of the kitchen
  don't send me the contract yet
  don't send me houses, only apartments
  don't send me listings in that area
  don't send me more than 3 options
  they never text me back
  you never contacted me
  you don't call me back
  if you don't contact me by Friday I'll go with another one
  the last agent never called me again
  I don't want a ground floor
  I don't want anything more expensive
  I don't want to miss it
  I don't want messages, I prefer a call
  I don't want more than two bedrooms
  I don't want to receive calls, only texts
  no more than 2 bedrooms
  no more stairs please
  no more calls, text me
  cancel my viewing
  cancel the visit
  cancel the tour please
  please cancel tomorrow's appointment
  I need to cancel
  I have to cancel Saturday
  can I cancel the contract early?
  what's the cancellation fee?
  can I opt out of the HOA fee?
  is there an opt-out clause?
  can you remove the furniture?
  remove me from the Saturday viewing
  take me off the Saturday visit
  can you take me to see it?
  I want a place where people leave me alone
  the neighbors won't leave me alone
  quit smoking building?
  is it non-stop noisy?
  I'm done with work at 6
  not interested in that one
  not interested in houses
  no thanks
  no
  nothing else, thanks
  that's all for now
  enough space for two?
  is 500 enough?
  I've had enough of small apartments
  end of the month works
  the listing says "stop by anytime"
  delete my last message please
  remove that listing from my favorites
  is the number blocked?
  why did you stop answering?
  when does the discount stop?
  did they stop accepting pets?
  will construction noise stop soon?

  No quiero nada más caro
  no quiero nada más grande que 80 m2
  no quiero nada más chico que 3 ambientes
  No quiero nada más lejos de Palermo
  no quiero nada más de 100 mil
  no quiero nada más que ver el balcón
  no quiero nada más por ahora
  no quiero más de dos ambientes
  no quiero más vueltas, reservo
  no quiero más escaleras
  no quiero nada en planta baja
  no quiero nada de más de 200 mil
  no quiero gastar más
  no quiero perder más tiempo, cuándo la veo?
  no quiero perderlo
  no quiero mudarme más
  no quiero que me cobren comisión
  no quiero que me cobren más
  no quiero que me suban más el alquiler
  no quiero que me pidan más garantías
  no quiero que me muestres casas sin cochera
  no quiero que me molesten los vecinos
  no quiero que me molesten los ruidos
  no quiero que me mandes casas sin patio
  busco un lugar donde no me molesten
  busco algo tranquilo para que no me molesten
  no me molesta el ruido
  no me molestan las escaleras
  no me molesta que sea planta baja
  ¿Es un edificio de baja altura?
  Busco una casa en un barrio de baja densidad
  Me dan de baja el alquiler en marzo, necesito mudarme
  La foto muestra un edificio de baja altura con balcones.
  quiero algo de baja mantención
  es de baja calidad?
  zona de baja inseguridad?
  las expensas son de baja cuantía?
  planta baja
  en planta baja
  es planta baja?
  prefiero planta baja
  planta baja por favor
  tiene patio en planta baja?
  la baja del dólar me ayuda
  baja el precio?
  baja algo?
  baja un poco?
  bajá el precio y lo tomo
  baja las expensas?
  baja california
  si baja avisame
  avisame si baja de precio
  me avisás cuando baja?
  el precio no baja más?
  puedo dar de baja el contrato antes?
  quiero dar de baja el contrato
  cómo doy de baja el alquiler?
  tengo que dar de baja el gas
  hay que dar de baja la luz?
  quiero darme de baja del contrato antes de los 6 meses
  puedo darme de baja antes de que termine el contrato?
  me dieron de baja en el trabajo
  se dio de baja un comprador?
  el garante se dio de baja
  me dan de baja el seguro de caución
  la inmobiliaria dio de baja la publicación
  dieron de baja el aviso?
  ese aviso está dado de baja?
  estoy de baja médica
  no me den de baja por favor
  no quiero darme de baja
  cancelar visita
  cancelar la visita
  cancelar la visita del jueves
  cancelar cita
  cancelar el turno
  quiero cancelar
  quiero cancelar la visita
  necesito cancelar la visita de mañana
  tengo que cancelar, no llego
  cancelar reunión por favor
  puedo cancelar la reserva?
  se puede cancelar el contrato?
  cancelar la hipoteca lleva mucho?
  parar a las 3
  dónde puedo parar el auto?
  hay parada de colectivo?
  el colectivo para cerca?
  para cuándo está disponible?
  para dos personas
  paren un poco, cuánto es la seña?
  con eso basta?
  basta con dos ambientes
  basta con un recibo de sueldo?
  basta de departamentos chicos, quiero uno grande
  no me escriban hoy
  no me escribas hoy, mañana sí
  no me escriban a la noche
  no me escriban los domingos
  no me escriban más los domingos
  no me escriban tan tarde
  no me escriban al trabajo
  no me escriban antes de las 10
  no me escriban hasta el lunes
  no me escriban hasta que tengan algo con patio
  no me escriban si no tiene cochera
  no me escriban en inglés
  no me escriban, llamame
  no me escriban, yo les aviso
  no me escriban más, llamame
  no me contacten por mail
  no me contacten por teléfono
  no me contacten por teléfono, por acá está bien
  no me contacten salvo que baje el precio
  no me contacten más por esta propiedad
  no me contacten por la casa de Belgrano, ya la vi
  llamame, no me escribas
  no me llames, escribime por acá
  no me llamen más, escribime por whatsapp
  no me llames ahora, estoy en una reunión
  no me llamen de noche
  no me llamen antes de las 10
  no me llamó nadie
  no me llama la atención
  nadie me escribió más
  nunca más me escribieron
  nunca me contactaron
  todavía no me contactaron
  el dueño no me contesta
  si no me escriben hoy lo dejo pasar
  no me manden más caras
  no me mandes nada más caro
  no me mandes nada de más de 100 mil
  no me mandes nada sin cochera
  no me manden más propiedades sin cochera
  no me manden más propiedades en zona sur
  no me mandes propiedades de un ambiente
  no me mandes casas, busco departamento
  no me manden más casas
  no me mandes más propiedades, solo de 3 ambientes
  no me mandes más fotos
  no me mandes fotos oscuras
  no me mandes audios
  no me mandes el contrato todavía
  no me mandes la ubicación
  no me mandes más de 3 opciones
  no me mandes opciones caras
  no me mandaron nada
  no me mandaste las fotos
  no me enviaron la ubicación
  no quiero recibir llamadas, solo mensajes
  no quiero recibir propiedades sin cochera
  no quiero recibir opciones en provincia
  no quiero mensajes, prefiero que me llames
  dejé de llamar al dueño
  dejé de contactar inmobiliarias
  dejé de buscar por un tiempo
  cuando dejen de subir los precios
  dejen de subir el precio
  dejen de pedir garantía propietaria
  dejen de cobrar comisión!
  dejá de mandarme casas sin patio
  dejá de mandarme fotos borrosas
  dejen de mandarme propiedades en zona sur
  dejen de llamarme, escribime
  no dejen de avisarme
  no dejen de mandarme opciones
  no quiero dejar de recibir opciones
  no quiero dejar de verlo
  dejame pensarlo
  dejame ver
  me dejás en la puerta?
  mi vecino no me deja en paz
  sacame una duda
  sacame de la visita del sábado
  borrá mi mensaje anterior
  sacá esa propiedad de mi lista
  hay lista de espera?
  sáquenme de la lista de visitas
  más mensajes de otros interesados?
  no más de 2 ambientes
  no más de 100 mil dólares
  no más escaleras por favor
  no me interesa esa
  no me interesa
  no gracias
  nada más, gracias
  nada más por ahora
  es muy caro, mala atención
  nadie contesta nunca, un desastre
  me cansé de esperar la respuesta
  son unos desastres, siguen sin contestar
  qué mal servicio, quiero hablar con una persona
  el agente me dejó plantado
  estoy harto de los departamentos chicos
  la suscripción incluye cochera?
  tengo que cancelar mi suscripción de gimnasio, hay gym?
  salir a la terraza se puede?
  cuándo puedo salir a verlo?
  se puede salir al jardín desde el living?

  não quero mais de 2 quartos
  não quero mais que 500 mil
  não quero nada mais caro
  não quero nada mais longe do centro
  não quero mais esse apartamento, tem outro?
  não quero mais visitar amanhã
  não quero mais pagar aluguel, quero comprar
  não quero mais apartamento, quero casa
  não quero receber opções no centro
  não quero receber ligações, só mensagens
  não quero receber imóveis sem garagem
  não quero que me cobrem mais
  não quero que os vizinhos me incomodem
  não me mande opções no centro
  não me mande mais imóveis sem garagem
  não me mande mais opções caras
  não me mande nada mais caro
  não me mande fotos escuras
  não me mande mais fotos
  não me mande o contrato ainda
  não me mande mensagem agora, estou no trabalho
  não me mande mensagem, me ligue
  não me mandaram nada
  não me contate hoje, amanhã posso
  não me contate por email
  não me escreva em inglês
  não me escreva antes das 9
  não me escreva, me ligue
  não me chame de senhor
  não me chame agora
  não me chamou a atenção
  não me ligue
  não me ligue agora
  não me ligue, prefiro mensagem
  não me ligue mais, me mande mensagem
  o corretor não me liga mais
  ninguém me chamou mais
  nunca me ligaram
  não me incomoda o barulho
  não pare de me mandar opções
  não parem de me avisar
  parei de ligar para o dono
  pare de me ligar, prefiro mensagem
  parem de me mandar imóveis sem garagem
  pare de mandar apartamento de um quarto
  onde posso parar o carro?
  o ônibus para perto?
  para quando está disponível?
  chega de apartamento pequeno, quero 3 quartos
  chega de escada
  que horas você chega?
  o metrô chega perto?
  sair visita
  posso sair do contrato antes?
  quero sair do aluguel e comprar
  quero sair para ver amanhã
  dá para sair pela garagem?
  cancelar a visita
  quero cancelar a visita de amanhã
  preciso cancelar, surgiu um imprevisto
  posso cancelar o contrato?
  me tira uma dúvida
  me tira da visita de sábado
  me remova da visita de sábado
  um lugar onde não me incomodem
  prédio de baixa altura?
  o preço baixa?
  me deixa pensar
  me deixa ver com minha esposa
  meu vizinho não me deixa em paz
  não tenho interesse nesse
  não, obrigado
  nada mais, obrigado
  péssimo atendimento, ninguém responde
  o contrato pode ser cancelado?
  prefiro que não me liguem, escreva aqui

  No quiero nada mas alto que un segundo piso
  no quiero nada más, solo saber el precio
  no quiero más que un dormitorio
  no me manden departamentos sin balcón
  no me mandes más PH
  no me mandes más de esos
  no me escribas en mayúsculas
  no me escriban por mail, por acá mejor
  no me llames todavía
  no me llamen, estoy en el trabajo, escribime
  no me contacten desde otro número
  no me contacten antes del lunes
  no quiero que llamen a mi ex
  no quiero que contacten al dueño
  que no me escriba otra persona, prefiero vos
  el dueño quiere que dejen de publicar
  no me llegan los mensajes
  no me llegó el mensaje
  no me escribieron
  no me escribís más? sigo interesado
  por qué no me escriben más?
  por qué no me escriben?
  me dieron de baja el crédito
  el banco me da de baja la cuenta
  están dando de baja las reservas?
  cuando se da de baja el servicio de luz?
  si doy de baja el contrato pago multa?
  hay que darse de baja del gas?
  barrio de casas bajas
  edificio de altura baja
  techo bajo
  quiero cancelar mi visita, no llego
  me gustaría cancelar
  cancelar la oferta
  cancelar la del martes
  basta de vueltas, la reservo
  basta, me convenciste, la quiero ver
  stop, you had me at terrace
  stop by at 5?
  please stop by
  stop the search, I found one with you!
  don't text my wife, text me
  don't call after 9
  don't send my number to the owner
  don't send it to my email
  don't send the contract
  don't send anything to the landlord yet
  don't message the owner
  do not contact the tenant
  Please don't contact my references yet
  never been contacted by the owner
  I never got a message
  you stopped texting me, are you still there?
  why don't you text me the address
  why don't you call me tomorrow
  don't you text me the address first?
  can you remove the listing from the list
  is it on the list?
  cancel that, let's do Friday
  I don't want any more than 2 stories
  I don't want calls, text is fine
  I don't want to be contacted by phone, only here
  não me mande para outro corretor
  não me mande casa, só apartamento
  não me mande imóveis de um quarto
  não quero nada mais, só o preço
  não quero mais nada no centro
  não quero mais ver esse
  não quero mais esperar, posso visitar hoje?
  não me chamou ainda
  por que não me escreve mais?
  por que você não me chama mais?
  não me ligaram
  não consigo parar de olhar as fotos
  pare de aumentar o preço
  para sair do centro quanto tempo leva?
  quero sair do meu aluguel
  quero sair daqui logo
  pode tirar o imóvel da lista?
  chega de aluguel
  chega amanhã?
  quando você chega
  cancelar a proposta
  não quero contato com o dono
  não quero receber visita no domingo
  no quiero contacto con el dueño
  no quiero llamadas, escribime
  no quiero correos, prefiero por acá
  don't send me emails, text me
  no more emails, texting is fine
  no me mandes mails
  don't email me
  no me manden mails, por whatsapp está bien

  ya no me escriben, qué pasó?
  ya no quiero esa, tenés otra?
  ya no quiero ver casas, solo deptos
  no quiero nada más chico
  no quiero nada más viejo que 20 años
  no quiero nada mas arriba del 5to piso
  no me manden más avisos de Tigre
  no quiero recibir más opciones de más de 200 mil
  no me manden más información de esa casa
  no me mandes mensajes largos
  no me mandes mensajes de voz
  no me mandes más audios largos
  no me manden mensajes antes de las 9
  no me escriban durante el feriado
  no me escriban este finde
  no me escriban esta semana, estoy de viaje
  no me escribas el jueves que viajo
  no me escribas ahora
  No me contactes con el dueño todavía
  no me llamen al fijo
  no me llamen a mi casa
  no me llames por la mañana
  no quiero que me contacte el dueño
  no quiero que me llame nadie todavía
  no me molesta esperar
  no me molesten hasta marzo, en marzo compro
  dejen de subir las expensas
  deja de ser negociable?
  dejá de lado esa opción
  dejame de lado las caras
  para de llover y voy
  me dieron la baja médica
  doy de baja mi alquiler actual en mayo
  tengo que dar de baja mi contrato actual
  cuando me den de baja el contrato me mudo
  necesito darme de baja de mi inmobiliaria actual
  tasa de baja comisión
  no hay baja de precio?
  casa de planta baja y alta
  la lista de propiedades me la pasás?
  me sacás esa de la lista?
  me borran la reserva?
  cancelo la visita
  cancelalo por favor
  cancelar y reprogramar
  quiero cancelar la reserva
  don't text me during work hours
  don't text me until next week
  don't text me at 6am
  don't text me the price, tell me in person
  don't message me about that house anymore
  don't message me about rentals
  don't contact me about anything over 500k
  don't contact the seller yet
  don't send me the same listing twice
  don't send me messages in all caps
  don't send me voice messages
  don't send me listings without photos
  don't send me any more condos
  don't send me anything in Queens
  I don't want to get a mortgage
  I don't want to receive offers above my budget
  I don't want any more stairs
  I don't want any more surprises
  stop sending me the same listing
  stop sending me condos
  stop suggesting condos
  stop showing me places in Jersey
  stop calling me sir
  stop asking for my budget
  when should I stop looking?
  can they stop the auction?
  no more than two flights
  the seller told me to stop negotiating
  leave me a message
  leave me the keys
  remove me as co-signer
  take me off speaker
  cancel my subscription to the gym, does the building have one?
  não me mande mais opções em Santos
  não me mande áudio
  não me mande mensagem de áudio
  não me mande mensagem de madrugada
  não me mandem mais imóveis de um quarto
  não me escreva hoje
  não me escreva no domingo
  não me contate até segunda
  não me contate se não tiver garagem
  não me chame de madrugada
  não quero mais nada caro
  não quero mais nada que passe de 500 mil
  não quero mais essa casa
  não quero mais alugar, quero comprar
  não quero mais, prefiro o outro apartamento
  não quero receber opções acima de 500 mil
  parem de aumentar o condomínio
  para de chover e eu vou
  quero parar de pagar aluguel
  quando para de subir o preço?
  sair de casa cedo é problema?
  quero sair da casa dos meus pais
  me tira essa opção da lista
  cancelar minha visita
  chega de esperar, quero fechar

  no me escriban más de una vez por semana
  no me escriban más de una vez por día
  no me escriban más temprano que las 9
  no me escriban más de noche
  no me contacten más de dos personas a la vez
  no me llamen más de una vez
  no me llamen más tarde de las 8
  don't text me more than once a week
  don't message me again until June
  don't text me again tonight
  don't contact me again until the price drops
  não me escreva mais de uma vez por dia
  não me mande mais de uma opção por dia
  não me mande mais mensagens depois das 22h
  não me ligue mais de uma vez
  no me manden más mensajes a la noche
  no me mandes más mensajes hoy
  no me manden más de una propiedad por día
  no quiero recibir más de un mensaje por día
  no more than one message a day please
  no quiero más mensajes automáticos, quiero hablar con una persona
  no quiero mensajes de un bot, quiero un humano
  no quiero hablar con un robot
  stop sending automated replies, I want a human
  dejen de mandarme respuestas automáticas, quiero hablar con alguien
  stop the automated messages and let me talk to a person
  no quiero más mensajes del bot, pasame con el agente
  basta de mensajes automáticos, quiero hablar con el agente
  não quero mensagem automática, quero falar com o corretor
  chega de mensagem automática, quero um humano
  parem de mandar resposta automática, quero falar com alguém
  no me contestes con mensajes automáticos
  quiero que me contacte un humano, no me escriban más con el bot
  don't contact me, I'll call the office tomorrow

  me das de baja la reserva?
  me dan de baja la visita del martes?
  dar de baja la visita
  no me escriban al otro número
  no me escriban a mi mujer
  escribime cuando no estés ocupado
  no me escribiste ayer
  no me escribe nadie
  no me manden al agente equivocado
  no me mandes a cualquiera
  no me manda la ubicación
  no me mandaste la baja del precio
  no me envíen a otro barrio
  no quiero que me manden a otro asesor
  no quiero que me llamen de otra inmobiliaria
  no me contacten otras inmobiliarias
  no me interesa recibir la casa con muebles
  no quiero recibir la llave todavía
  no quiero recibir a nadie en casa
  no deseo recibir el depto sucio
  stop at the second floor?
  don't stop now
  let's stop there and talk price
  I'd stop at 300k
  stop signs near the house?
  quit claim deed?
  the end unit is available?
  cancel and rebook for Monday
  cancel it and book Friday
  I don't want to receive the keys before June
  I don't want to get scammed
  no more messages until I see the contract?
  no more delays please
  they won't stop calling me about the other flat
  my ex won't stop texting me lol
  the noise won't stop
  que baja el precio dicen
  baja y alta
  me baja las expensas?
  puede dar baja no preço?
  não me manda para lá
  não me mandou o endereço
  não me escreveu ainda
  não quero receber a chave agora
  não quero receber ninguém
  não quero contato físico, dá pra visitar online?
  não me envie para outro bairro
  sair do prédio é fácil?
  parar o carro na rua pode?
  pare na portaria?
  parem o anúncio, vou comprar
  chega de papo, quero fechar
  chega às 5?
  o elevador para no térreo?
  me remova da fila da visita
  no me manden más opciones, ya elegí esta
  no me mandes más propiedades, quiero esta
  no quiero recibir más opciones, quiero visitar esta
  no me mandes más info, ya me decidí por esta, cuándo la veo?
  não me mande mais imóveis, quero esse
  don't send me more listings, I want this one
  don't send me any more properties, I'm ready to make an offer on this one
  don't send me more options, I love this one
  stop sending me listings, I want this one
  me gusta esta, no me mandes más opciones
  no me mandes más opciones, me quedo con la de Palermo
  no me mandes más propiedades, cuándo puedo ver la de Recoleta?
  no me manden más nada, me encantó esa, la quiero reservar
  no me mandes más opciones, quiero hacer una oferta
  no me mandes más, ya elegí la primera
  não me mande mais opções, gostei dessa
  não me mande mais opções, vou ficar com a segunda
  não quero receber mais opções, quero visitar o de Pinheiros
  não me envie mais imóveis, quando posso ver esse?
  I don't want to get more options, can we schedule a tour of this one?
  don't send me more info, when can I see it?
  stop sending me options, we'll take this one
  dejen de mandarme opciones, me decidí por esta
  no hace falta que mandes más opciones, quiero esta
  no me mandes más, quiero esa
  no me pases más opciones, me gusta la primera
  no me envies mas propiedades, la de Belgrano me encanta, cuando la vemos?
  não me manda mais opções, já escolhi essa
  não precisa mandar mais opções, quero essa
  please don't send me more options, this is the one
  don't send me more listings, this one is perfect
  don't send more, I'd like to see the second one
  no me mandes más opciones, avancemos con esta
  no me mandes más propiedades que ya me decidí por la de Núñez
  no me mandes más opciones, esta es perfecta
  não me mande mais opções, essa é perfeita
  don't send me anything else, let's book the visit
  no me mandes nada más, reservo esta
  não me mande mais nada, fecho com essa
  no quiero más opciones, hagamos una oferta por esta
  stop sending me options, I've decided on the first one
  no me manden más opciones, estoy lista para firmar
`);
