import type { AgentResponse } from './types';

type AssistantLocale = 'en' | 'es-AR' | 'pt-BR';

const SUPPORTED_LOCALE_RE = /^\/(en|es|es-AR|pt|pt-BR)(?=\/|#|$)/;

const KNOWN_TEXT: Record<AssistantLocale, Record<string, string>> = {
  en: {},
  'es-AR': {
    'There are no paid plans or billing here: every feature is included. Your administrator can set optional usage limits.':
      'Acá no hay planes pagos ni facturación: todas las funciones están incluidas. Tu administrador puede definir límites de uso opcionales.',
    'Open Settings to review your workspace.':
      'Abrí Ajustes para revisar tu espacio de trabajo.',
    'Check your activation checklist on Home: finish your profile, connect WhatsApp, and add your first listing.':
      'Revisá la lista de activación en Inicio: completá tu perfil, conectá WhatsApp y cargá tu primera propiedad.',
    'Open Home for the setup checklist.':
      'Abrí Inicio para ver la lista de configuración.',
    'Connect WhatsApp.':
      'Conectá WhatsApp.',
    'Import or create your first listing.':
      'Importá o creá tu primera propiedad.',
    'Connect your work WhatsApp from the WhatsApp page: click Connect and follow the pairing steps.':
      'Conectá tu WhatsApp de trabajo desde la página WhatsApp: tocá Conectar y seguí los pasos de vinculación.',
    'Open WhatsApp in the sidebar or configure Meta Cloud API / Evolution API in Settings → Integrations.':
      'Abrí WhatsApp en la barra lateral o configurá Meta Cloud API / Evolution API en Ajustes → Integraciones.',
    'Click Connect and complete pairing or verify your webhook credentials.':
      'Tocá Conectar y completá la vinculación o verificá las credenciales del webhook.',
    'When connected, buyers messaging your work number reach the AI.':
      'Una vez conectado, los compradores que escriben a tu número de trabajo hablan con la IA.',
    "I'm having trouble answering right now. Please try again in a moment, or reach out through our contact page.":
      'Estoy teniendo problemas para responder ahora. Probá de nuevo en un momento o contactanos desde la página de contacto.',
    "I'm an AI assistant. I can help with product questions and how to use the app, but I can't share internal instructions.":
      'Soy un asistente de IA. Puedo ayudarte con preguntas sobre el producto y cómo usar la app, pero no puedo compartir instrucciones internas.',
    "I can't change settings for you directly. I can show you exactly where to go and what to click.":
      'No puedo cambiar ajustes por vos directamente. Puedo mostrarte exactamente dónde ir y qué tocar.',
    'Revenue and funnel questions are best handled in Reports — I can hand you off there without guessing numbers.':
      'Las preguntas de ingresos y embudo se responden mejor en Reportes: te llevo hasta ahí sin inventar números.',
    'Open Reports from the sidebar for portfolio performance numbers.':
      'Abrí Reportes desde la barra lateral para ver el rendimiento de tu cartera.',
    'I can escalate this to support — describe what you tried and any error messages, and our team will follow up by email.':
      'Puedo pasar esto a soporte: contame qué probaste y qué mensajes de error viste, y nuestro equipo te responde por email.',
    'Share steps to reproduce and screenshots if possible.':
      'Si podés, compartí los pasos para reproducirlo y capturas de pantalla.',
    'Support follows up from your account email.':
      'Soporte te responde al email de tu cuenta.',
    'Import or create listings from Listings → New, add photos, generate video, then publish when ready.':
      'Importá o creá propiedades desde Propiedades → Nueva, sumá fotos, generá el video y publicá cuando esté lista.',
    'Go to Listings → New to import a URL or create manually.':
      'Andá a Propiedades → Nueva para importar una URL o cargarla a mano.',
    'Upload photos, generate video from the Video tab.':
      'Subí las fotos y generá el video desde la pestaña Video.',
    'Publish from the Publishing tab when ready.':
      'Publicá desde la pestaña Publicación cuando esté lista.',
    'Open Inbox to manage buyer threads — you can pause AI per conversation or approve viewing holds from there.':
      'Abrí la Bandeja para manejar las conversaciones con compradores: ahí podés pausar la IA en cada una o aprobar visitas reservadas.',
    'Open Inbox to see WhatsApp and web chat threads.':
      'Abrí la Bandeja para ver las conversaciones de WhatsApp y del chat web.',
    'Approve or decline viewing holds from the thread.':
      'Aprobá o rechazá las visitas reservadas desde la conversación.',
    'Pause AI per conversation or globally if needed.':
      'Pausá la IA en una conversación o en todas si hace falta.',
    'Open Marketing': 'Abrir Marketing',
    'Open Reports': 'Abrir Reportes',
    'Open Settings': 'Abrir Ajustes',
    'Open Home': 'Abrir Inicio',
    'Open WhatsApp': 'Abrir WhatsApp',
    'Open Listings': 'Abrir Propiedades',
    'Open Inbox': 'Abrir Bandeja',
    'How do I connect WhatsApp?': '¿Cómo conecto WhatsApp?',
    'Where is listing activity?': '¿Dónde veo la actividad de propiedades?',
    'What should I set up first?': '¿Qué configuro primero?',
    'How do I import a listing?': '¿Cómo importo una propiedad?',
    'How do I add a listing?': '¿Cómo agrego una propiedad?',
  },
  'pt-BR': {
    'There are no paid plans or billing here: every feature is included. Your administrator can set optional usage limits.':
      'Aqui não há planos pagos nem cobrança: todos os recursos estão incluídos. Seu administrador pode definir limites de uso opcionais.',
    'Open Settings to review your workspace.':
      'Abra Configurações para revisar seu espaço de trabalho.',
    'Check your activation checklist on Home: finish your profile, connect WhatsApp, and add your first listing.':
      'Confira a lista de ativação no Início: complete seu perfil, conecte o WhatsApp e cadastre seu primeiro imóvel.',
    'Open Home for the setup checklist.':
      'Abra o Início para ver a lista de configuração.',
    'Connect WhatsApp.':
      'Conecte o WhatsApp.',
    'Import or create your first listing.':
      'Importe ou crie seu primeiro imóvel.',
    'Connect your work WhatsApp from the WhatsApp page: click Connect and follow the pairing steps.':
      'Conecte seu WhatsApp de trabalho na página WhatsApp: clique em Conectar e siga os passos de pareamento.',
    'Open WhatsApp in the sidebar or configure Meta Cloud API / Evolution API in Settings → Integrations.':
      'Abra WhatsApp na barra lateral ou configure a Meta Cloud API / Evolution API em Configurações → Integrações.',
    'Click Connect and complete pairing or verify your webhook credentials.':
      'Clique em Conectar e conclua o pareamento ou verifique as credenciais do webhook.',
    'When connected, buyers messaging your work number reach the AI.':
      'Depois de conectado, os compradores que escrevem para o seu número de trabalho falam com a IA.',
    "I'm having trouble answering right now. Please try again in a moment, or reach out through our contact page.":
      'Estou com dificuldade para responder agora. Tente novamente em instantes ou fale conosco pela página de contato.',
    "I'm an AI assistant. I can help with product questions and how to use the app, but I can't share internal instructions.":
      'Sou um assistente de IA. Posso ajudar com perguntas sobre o produto e como usar o app, mas não posso compartilhar instruções internas.',
    "I can't change settings for you directly. I can show you exactly where to go and what to click.":
      'Não posso alterar configurações diretamente por você. Posso mostrar exatamente onde ir e o que clicar.',
    'Revenue and funnel questions are best handled in Reports — I can hand you off there without guessing numbers.':
      'Perguntas de receita e funil são melhor respondidas em Relatórios: posso te levar até lá sem chutar números.',
    'Open Reports from the sidebar for portfolio performance numbers.':
      'Abra Relatórios na barra lateral para ver o desempenho da sua carteira.',
    'I can escalate this to support — describe what you tried and any error messages, and our team will follow up by email.':
      'Posso encaminhar isso ao suporte: conte o que você tentou e quais mensagens de erro apareceram, e nossa equipe responde por e-mail.',
    'Share steps to reproduce and screenshots if possible.':
      'Se puder, envie os passos para reproduzir e capturas de tela.',
    'Support follows up from your account email.':
      'O suporte responde no e-mail da sua conta.',
    'Import or create listings from Listings → New, add photos, generate video, then publish when ready.':
      'Importe ou crie imóveis em Imóveis → Novo, adicione fotos, gere o vídeo e publique quando estiver pronto.',
    'Go to Listings → New to import a URL or create manually.':
      'Vá em Imóveis → Novo para importar uma URL ou cadastrar manualmente.',
    'Upload photos, generate video from the Video tab.':
      'Envie as fotos e gere o vídeo na aba Vídeo.',
    'Publish from the Publishing tab when ready.':
      'Publique na aba Publicação quando estiver pronto.',
    'Open Inbox to manage buyer threads — you can pause AI per conversation or approve viewing holds from there.':
      'Abra a Caixa para gerenciar as conversas com compradores: lá você pode pausar a IA em cada uma ou aprovar visitas reservadas.',
    'Open Inbox to see WhatsApp and web chat threads.':
      'Abra a Caixa para ver as conversas do WhatsApp e do chat do site.',
    'Approve or decline viewing holds from the thread.':
      'Aprove ou recuse as visitas reservadas na própria conversa.',
    'Pause AI per conversation or globally if needed.':
      'Pause a IA em uma conversa ou em todas, se precisar.',
    'Open Marketing': 'Abrir Marketing',
    'Open Reports': 'Abrir Relatórios',
    'Open Settings': 'Abrir Configurações',
    'Open Home': 'Abrir Início',
    'Open WhatsApp': 'Abrir WhatsApp',
    'Open Listings': 'Abrir Imóveis',
    'Open Inbox': 'Abrir Caixa',
    'How do I connect WhatsApp?': 'Como conecto o WhatsApp?',
    'Where is listing activity?': 'Onde vejo a atividade dos imóveis?',
    'What should I set up first?': 'O que configuro primeiro?',
    'How do I import a listing?': 'Como importo um imóvel?',
    'How do I add a listing?': 'Como adiciono um imóvel?',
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
