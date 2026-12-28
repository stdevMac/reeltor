import type { HelpCatalog } from './types';

export const ES_AR_HELP: HelpCatalog = {
  'connect-whatsapp': {
    slug: 'connect-whatsapp',
    surface: 'app.whatsapp',
    title: 'Conectá WhatsApp y canales de mensajería',
    summary: 'Configurá Meta WhatsApp Cloud API, el sidecar opcional de Evolution QR o un Bot de Telegram para atender compradores desde tu bandeja.',
    sections: [
      {
        heading: 'Chat Web integrado y Bot de Telegram',
        body: 'El Chat Web bidireccional funciona en todas tus propiedades publicadas sin cuentas externas. Para sumar Telegram, creá un bot con BotFather y guardá el token en Configuración -> Integraciones -> Mensajería. Los mensajes llegan a la misma bandeja.',
      },
      {
        heading: 'Meta WhatsApp Cloud API y Evolution QR',
        body: 'Para usar WhatsApp Business oficial, cargá el Phone Number ID, el token de acceso y el token de verificación del webhook de Meta Cloud API en Configuración -> Integraciones -> Mensajería. Para vincular por QR en tu servidor, podés configurar el sidecar de Evolution API en la misma pestaña (puente no oficial de WhatsApp Web; revisá los términos de Meta antes de usarlo en tu número principal).',
      },
      {
        heading: 'Qué hace y qué no hace la IA',
        body: 'Cuando configurás un proveedor de LLM, la IA responde solo en conversaciones entrantes de tus canales conectados. Nunca escribe desde tu número personal ni contacta en frío a desconocidos. Sin LLM configurado, los mensajes igual llegan a la bandeja para responderlos a mano, y podés tomar cualquier charla en cualquier momento.',
      },
    ],
    related: ['pause-ai-in-one-conversation', 'how-the-ai-escalates'],
  },
  'import-a-listing': {
    slug: 'import-a-listing',
    surface: 'app.listings.import',
    title: 'Importá una propiedad desde un portal',
    summary: 'Pegá el link de la publicación o el texto del aviso y traemos título, dirección, precio, fotos y descripción.',
    sections: [
      {
        heading: 'Portales soportados y texto pegado',
        body: 'Pegá la URL pública de una publicación de un portal soportado, o pegá el texto del aviso en la pestaña Pegar texto de publicación. Si un portal no está soportado o bloquea la lectura automática, la importación se detiene con un mensaje claro y siempre podés pegar el texto o cargarla a mano.',
      },
      {
        heading: 'Qué se importa',
        body: 'Título, dirección, tipo de operación y de propiedad, precio y moneda, superficie, ambientes, la descripción y las fotos. No se publica nada solo. La propiedad queda en borrador para que corrijas lo que el portal tenía mal antes de que la vean los compradores o la IA.',
      },
      {
        heading: 'Si faltan las fotos',
        body: 'Algunos portales sirven las fotos detrás de una verificación anti bots. Cuando pasa eso la propiedad igual se importa con todo su texto y vos subís las fotos. Una importación sin fotos no es una importación fallida.',
      },
    ],
    related: ['how-the-ai-escalates'],
  },
  'how-the-ai-escalates': {
    slug: 'how-the-ai-escalates',
    surface: 'app.settings.escalation',
    title: 'Cómo decide la IA derivarte una conversación',
    summary: 'Te pasa la conversación cada vez que responder implicaría adivinar.',
    sections: [
      {
        heading: 'Los disparadores',
        body: 'La IA deriva cuando el comprador pregunta algo que tus propiedades no responden, cuando no tiene confianza suficiente en la respuesta que daría, cuando el comprador pide hablar con una persona, y cuando la charla se vuelve negociación o consulta legal o de pago. Fuera de tu horario, las derivaciones que no son urgentes esperan hasta que vuelvas a estar disponible.',
      },
      {
        heading: 'Por dónde te llega',
        body: 'Las derivaciones van a tu WhatsApp personal cuando ese número es distinto del comercial. Si son el mismo, o se cerró la ventana de 24 horas de WhatsApp, te escribimos por email. El comprador igual recibe una respuesta de espera.',
      },
      {
        heading: 'Cómo ajustarla',
        body: 'Sumá a tus entradas de conocimiento en Configuración las respuestas por las que te derivan seguido, y mantené completos los datos de cada propiedad. La mayoría de las derivaciones repetidas son un dato que falta, no un problema de criterio.',
      },
    ],
    related: ['pause-ai-in-one-conversation', 'connect-whatsapp'],
  },
  'pause-ai-in-one-conversation': {
    slug: 'pause-ai-in-one-conversation',
    surface: 'app.inbox.conversation',
    title: 'Apagá la IA en una sola conversación',
    summary: 'Pausá o tomá una conversación puntual sin cambiar nada en el resto.',
    sections: [
      {
        heading: 'Pausar y tomar',
        body: 'Abrí la conversación en la bandeja. Pausar detiene las respuestas de la IA y deja todo lo demás como estaba. Tomar hace lo mismo y además marca la conversación como tuya, que es lo que querés cuando estás escribiendo vos. Las dos se revierten: Reanudar o Devolver vuelve a poner a la IA.',
      },
      {
        heading: 'Qué no toca',
        body: 'Pausar una conversación no cambia nada para los demás compradores. Si querés la IA apagada en todas a la vez, usá el botón de pausa en el encabezado de la bandeja.',
      },
      {
        heading: 'Las bajas son otra cosa',
        body: 'Si un comprador pide que no lo contacten, la conversación pasa a dado de baja y la IA no vuelve a responder ahí diga lo que diga el modo. Ese estado es deliberado y no se deshace desde la app.',
      },
    ],
    related: ['how-the-ai-escalates'],
  },
};
