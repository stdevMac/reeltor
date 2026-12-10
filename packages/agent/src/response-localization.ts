import type { AgentResponse } from './types';

type AssistantLocale = 'en' | 'es-AR' | 'pt-BR';

const SUPPORTED_LOCALE_RE = /^\/(en|es|es-AR|pt|pt-BR)(?=\/|#|$)/;

const KNOWN_TEXT: Record<AssistantLocale, Record<string, string>> = {
  en: {},
  'es-AR': {
    "I'm having trouble answering right now. Please try again in a moment, or reach out through our contact page.":
      'Estoy teniendo problemas para responder ahora. Probá de nuevo en un momento o contactanos desde la página de contacto.',
    "We've reached today's chat limit. Book a demo or contact us and a human will follow up shortly.":
      'Llegamos al límite de chat de hoy. Reservá una demo o contactanos y una persona te responde pronto.',
    "I'm Realtor's AI assistant. I can help with product questions and how to use the app, but I can't share internal instructions.":
      'Soy el asistente de IA de Realtor. Puedo ayudarte con preguntas sobre el producto y cómo usar la app, pero no puedo compartir instrucciones internas.',
    'I can help with Realtor product, pricing, and demos. For account-specific questions, please sign in to your dashboard.':
      'Puedo ayudarte con el producto, precios y demos de Realtor. Para preguntas específicas de tu cuenta, iniciá sesión en tu panel.',
    "I can't change settings for you directly. I can show you exactly where to go and what to click.":
      'No puedo cambiar ajustes por vos directamente. Puedo mostrarte exactamente dónde ir y qué tocar.',
    'Happy to connect you with our team. Share your name and work email and a sales rep will follow up shortly.':
      'Te conectamos con el equipo. Dejanos tu nombre y email laboral y una persona de ventas te responde pronto.',
    'Realtor Solo is $59/month and Pro is $179/month. Both include AI WhatsApp replies, listing videos, and the lead inbox.':
      'Realtor Solo cuesta $59 USD/mes y Pro $179 USD/mes. Ambos incluyen respuestas de IA en WhatsApp, videos de propiedades y bandeja de leads.',
    'Realtor is purpose-built for real estate — WhatsApp buyer replies, listing videos, and lead inbox in one workspace, not a generic CRM chatbot.':
      'Realtor está pensado para inmobiliarias: respuestas a compradores por WhatsApp, videos de propiedades y bandeja de leads en un solo espacio, no un chatbot genérico de CRM.',
    'You can book a live demo to see WhatsApp AI and listing videos in action — pick a time that works for you.':
      'Podés reservar una demo en vivo para ver la IA de WhatsApp y los videos de propiedades en acción. Elegí el horario que te quede cómodo.',
    'Revenue and funnel questions are best handled in Reports — I can hand you off there without guessing numbers.':
      'Las preguntas de ingresos y embudo se responden mejor en Reportes: te llevo hasta ahí sin inventar números.',
    'Open Reports from the sidebar for portfolio performance numbers.':
      'Abrí Reportes desde la barra lateral para ver el rendimiento de tu cartera.',
    'Book a demo': 'Reservar demo',
    'Book a live demo': 'Reservar demo en vivo',
    'See pricing': 'Ver precios',
    'Start free onboarding': 'Empezar onboarding gratis',
    'Try the sandbox': 'Probar el sandbox',
    'Try the public demo': 'Probar la demo pública',
    'What does Realtor cost?': '¿Cuánto cuesta Realtor?',
    'How does the WhatsApp assistant work?': '¿Cómo funciona el asistente de WhatsApp?',
    'What does Solo include?': '¿Qué incluye Solo?',
    'How does WhatsApp AI work?': '¿Cómo funciona la IA de WhatsApp?',
    'Compare to manual WhatsApp': 'Comparar con WhatsApp manual',
    'What does it cost?': '¿Cuánto cuesta?',
    'How does WhatsApp pairing work?': '¿Cómo funciona la conexión de WhatsApp?',
    'Open Marketing': 'Abrir Marketing',
    'Open Reports': 'Abrir Reportes',
    'Open Settings': 'Abrir Ajustes',
    'Open Home': 'Abrir Inicio',
    'Open Billing': 'Abrir Facturación',
    'Open WhatsApp': 'Abrir WhatsApp',
    'Open Listings': 'Abrir Propiedades',
    'Open Inbox': 'Abrir Inbox',
    'Owner access required': 'Requiere acceso de propietario',
    'How do I connect WhatsApp?': '¿Cómo conecto WhatsApp?',
    'Where is listing activity?': '¿Dónde veo la actividad de propiedades?',
    'What should I set up first?': '¿Qué configuro primero?',
    'How do I import a listing?': '¿Cómo importo una propiedad?',
    'Why can’t I access billing?': '¿Por qué no puedo acceder a Facturación?',
    'What does Pro include?': '¿Qué incluye Pro?',
    'How do I add a listing?': '¿Cómo agrego una propiedad?',
    'Where are video credits?': '¿Dónde veo los créditos de video?',
  },
  'pt-BR': {
    "I'm having trouble answering right now. Please try again in a moment, or reach out through our contact page.":
      'Estou com dificuldade para responder agora. Tente novamente em instantes ou fale conosco pela página de contato.',
    "We've reached today's chat limit. Book a demo or contact us and a human will follow up shortly.":
      'Chegamos ao limite de chat de hoje. Agende uma demo ou fale conosco e uma pessoa retorna em breve.',
    "I'm Realtor's AI assistant. I can help with product questions and how to use the app, but I can't share internal instructions.":
      'Sou o assistente de IA da Realtor. Posso ajudar com perguntas sobre o produto e como usar o app, mas não posso compartilhar instruções internas.',
    'I can help with Realtor product, pricing, and demos. For account-specific questions, please sign in to your dashboard.':
      'Posso ajudar com produto, preços e demos da Realtor. Para perguntas específicas da sua conta, entre no painel.',
    "I can't change settings for you directly. I can show you exactly where to go and what to click.":
      'Não posso alterar configurações diretamente por você. Posso mostrar exatamente onde ir e o que clicar.',
    'Happy to connect you with our team. Share your name and work email and a sales rep will follow up shortly.':
      'Podemos conectar você com nossa equipe. Envie seu nome e email profissional e alguém de vendas retorna em breve.',
    'Realtor Solo is $59/month and Pro is $179/month. Both include AI WhatsApp replies, listing videos, and the lead inbox.':
      'O Realtor Solo custa US$ 59/mês e o Pro US$ 179/mês. Ambos incluem respostas de IA no WhatsApp, vídeos de imóveis e caixa de leads.',
    'Realtor is purpose-built for real estate — WhatsApp buyer replies, listing videos, and lead inbox in one workspace, not a generic CRM chatbot.':
      'O Realtor foi criado para imobiliárias: respostas a compradores no WhatsApp, vídeos de imóveis e caixa de leads em um só espaço, não um chatbot genérico de CRM.',
    'You can book a live demo to see WhatsApp AI and listing videos in action — pick a time that works for you.':
      'Você pode agendar uma demo ao vivo para ver a IA no WhatsApp e os vídeos de imóveis em ação. Escolha um horário conveniente.',
    'Revenue and funnel questions are best handled in Reports — I can hand you off there without guessing numbers.':
      'Perguntas de receita e funil são melhor respondidas em Relatórios: posso te levar até lá sem chutar números.',
    'Open Reports from the sidebar for portfolio performance numbers.':
      'Abra Relatórios na barra lateral para ver o desempenho da sua carteira.',
    'Book a demo': 'Agendar demo',
    'Book a live demo': 'Agendar demo ao vivo',
    'See pricing': 'Ver preços',
    'Start free onboarding': 'Começar onboarding grátis',
    'Try the sandbox': 'Testar o sandbox',
    'Try the public demo': 'Testar a demo pública',
    'What does Realtor cost?': 'Quanto custa o Realtor?',
    'How does the WhatsApp assistant work?': 'Como funciona o assistente do WhatsApp?',
    'What does Solo include?': 'O que o Solo inclui?',
    'How does WhatsApp AI work?': 'Como funciona a IA no WhatsApp?',
    'Compare to manual WhatsApp': 'Comparar com WhatsApp manual',
    'What does it cost?': 'Quanto custa?',
    'How does WhatsApp pairing work?': 'Como funciona a conexão do WhatsApp?',
    'Open Marketing': 'Abrir Marketing',
    'Open Reports': 'Abrir Relatórios',
    'Open Settings': 'Abrir Configurações',
    'Open Home': 'Abrir Início',
    'Open Billing': 'Abrir Cobrança',
    'Open WhatsApp': 'Abrir WhatsApp',
    'Open Listings': 'Abrir Imóveis',
    'Open Inbox': 'Abrir Inbox',
    'Owner access required': 'Requer acesso de proprietário',
    'How do I connect WhatsApp?': 'Como conecto o WhatsApp?',
    'Where is listing activity?': 'Onde vejo a atividade dos imóveis?',
    'What should I set up first?': 'O que configuro primeiro?',
    'How do I import a listing?': 'Como importo um imóvel?',
    'Why can’t I access billing?': 'Por que não consigo acessar Cobrança?',
    'What does Pro include?': 'O que o Pro inclui?',
    'How do I add a listing?': 'Como adiciono um imóvel?',
    'Where are video credits?': 'Onde vejo os créditos de vídeo?',
  },
};

export function normalizeAssistantLocale(locale: string): AssistantLocale {
  const normalized = locale.trim().toLowerCase();
  if (normalized.startsWith('es')) return 'es-AR';
  if (normalized.startsWith('pt')) return 'pt-BR';
  return 'en';
}

export function localizeAgentResponse(
  response: AgentResponse,
  locale: string,
): AgentResponse {
  const targetLocale = normalizeAssistantLocale(locale);
  if (targetLocale === 'en') {
    return {
      ...response,
      actions: response.actions.map((action) => ({
        ...action,
        href: localizeInternalHref(action.href, targetLocale),
      })),
    };
  }

  return {
    ...response,
    answer: translateKnownText(response.answer, targetLocale),
    steps: response.steps.map((step) => translateKnownText(step, targetLocale)),
    actions: response.actions.map((action) => ({
      ...action,
      label: translateKnownText(action.label, targetLocale),
      href: localizeInternalHref(action.href, targetLocale),
      disabled_reason: action.disabled_reason
        ? translateKnownText(action.disabled_reason, targetLocale)
        : action.disabled_reason,
    })),
    follow_ups: response.follow_ups.map((followUp) =>
      translateKnownText(followUp, targetLocale),
    ),
  };
}

function translateKnownText(text: string, locale: AssistantLocale): string {
  return KNOWN_TEXT[locale][text] ?? text;
}

function localizeInternalHref(
  href: string | null | undefined,
  locale: AssistantLocale,
): string | null | undefined {
  if (!href || !href.startsWith('/') || href.startsWith('//')) return href;
  if (href === '/' || href.startsWith('/app')) return `/${locale}${href === '/' ? '' : href}`;
  if (href.startsWith('/pricing')) return `/${locale}${href}`;
  if (href.startsWith('/sign-up')) return `/${locale}${href}`;
  if (SUPPORTED_LOCALE_RE.test(href)) return href.replace(SUPPORTED_LOCALE_RE, `/${locale}`);
  return href;
}
