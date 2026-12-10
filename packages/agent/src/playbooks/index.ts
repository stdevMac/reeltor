import { tokenize, tokenSet } from '../search-tokens';

export interface OpsPlaybook {
  id: string;
  title: string;
  commonIntents: string[];
  destination: string;
  steps: string[];
  requiredPlan?: 'pro';
  requiredPermission?: 'billing' | 'write' | 'escalate';
}

export const OPS_PLAYBOOKS: OpsPlaybook[] = [
  {
    id: 'overview',
    title: 'Dashboard overview',
    commonIntents: [
      'getting started',
      'what should I do first',
      'onboarding',
      'primeros pasos',
      'activación',
      'primeiros passos',
      'ativação',
    ],
    destination: '/app',
    steps: [
      'Open Home to see your activation checklist.',
      'Complete your profile, messaging connection, and first listing milestones.',
      'Use sidebar links for Listings, Inbox, and Leads.',
    ],
  },
  {
    id: 'settings',
    title: 'Profile & settings',
    commonIntents: [
      'change language',
      'voice clone',
      'profile',
      'slug',
      'cambiar idioma',
      'perfil',
      'muestra de voz',
      'nombre de la ia',
      'tono de la ia',
      'configuración',
      'mudar idioma',
      'amostra de voz',
      'nome da ia',
      'configurações',
    ],
    destination: '/app/settings',
    steps: [
      'Go to Settings from the sidebar.',
      'Update language, voice sample, or rerun onboarding.',
      'Save changes — settings apply to future AI replies.',
    ],
  },
  {
    id: 'whatsapp',
    title: 'WhatsApp connection',
    commonIntents: [
      'connect whatsapp',
      'pair phone',
      'disconnect',
      'conectar whatsapp',
      'conectá whatsapp',
      'vincular whatsapp',
      'desconectar whatsapp',
      'emparejar teléfono',
      'kapso',
      'parear telefone',
      'conexão whatsapp',
    ],
    destination: '/app/whatsapp',
    steps: [
      'Open WhatsApp in the sidebar or configure Meta Cloud API / Evolution API in Settings → Integrations.',
      'Click Connect and complete pairing or verify your webhook credentials.',
      'When connected, buyers messaging your work number reach the AI.',
    ],
  },
  {
    id: 'listings',
    title: 'Listings workflow',
    commonIntents: [
      'add listing',
      'import',
      'publish',
      'photos',
      'video',
      'agregar propiedad',
      'agregá propiedad',
      'cargar propiedad',
      'nueva propiedad',
      'publicar propiedad',
      'publicá aviso',
      'importar url',
      'subir fotos',
      'generar video',
      'adicionar imóvel',
      'cadastrar imóvel',
      'novo imóvel',
      'publicar anúncio',
      'importar anúncio',
      'gerar vídeo',
    ],
    destination: '/app/listings',
    steps: [
      'Go to Listings → New to import a URL or create manually.',
      'Upload photos, generate video from the Video tab.',
      'Publish from the Publishing tab when ready.',
    ],
  },
  {
    id: 'inbox',
    title: 'Inbox & conversations',
    commonIntents: [
      'reply',
      'pause ai',
      'viewing approve',
      'pausar la ia',
      'pausá la ia',
      'pausar a ia',
      'responder al comprador',
      'responder ao comprador',
      'aprobar visita',
      'aprovar visita',
      'bandeja de entrada',
      'caixa de entrada',
      'conversaciones',
      'conversas',
    ],
    destination: '/app/inbox',
    steps: [
      'Open Inbox to see WhatsApp and web chat threads.',
      'Approve or decline viewing holds from the thread.',
      'Pause AI per conversation or globally if needed.',
    ],
  },
  {
    id: 'leads',
    title: 'Lead bank',
    commonIntents: [
      'qualify lead',
      'match listing',
      'first touch',
      'calificar lead',
      'banco de leads',
      'primer contacto',
      'coincidencias',
      'qualificar lead',
      'primeiro contato',
      'correspondências',
    ],
    destination: '/app/leads',
    steps: [
      'Open Leads for captured buyer preferences.',
      'Review match scores and linked listings.',
      'Mark first-touch when you have contacted the buyer.',
    ],
  },
  {
    id: 'billing',
    title: 'Billing & credits',
    commonIntents: [
      'upgrade',
      'credits',
      'invoice',
      'plan',
      'pricing',
      'cost',
      'how much',
      'facturación',
      'créditos',
      'facturas',
      'mejorar plan',
      'precio',
      'suscripción',
      'recargar créditos',
      'faturamento',
      'faturas',
      'cobrança',
      'preço',
      'assinatura',
      'plano',
    ],
    destination: '/app/billing',
    requiredPermission: 'billing',
    steps: [
      'Open Settings to review workspace usage counters and soft limits.',
      'Adjust optional monthly brokerage limits in instance configuration.',
      'Export account data from Settings if needed.',
    ],
  },
  {
    id: 'availability',
    title: 'Viewing availability',
    commonIntents: [
      'booking slots',
      'calendar',
      'hold expiry',
      'viewing request',
      'disponibilidad',
      'agendar visita',
      'horarios',
      'turnos',
      'reservas',
      'disponibilidade',
      'horários',
      'agendamento',
    ],
    destination: '/app/availability',
    steps: [
      'Set weekly windows and slot length on Availability.',
      'Enable accepts viewings on each listing Publishing tab.',
      'Buyers book via WhatsApp AI or your public listing page.',
    ],
  },
  {
    id: 'marketing',
    title: 'Marketing studio',
    commonIntents: [
      'social post',
      'instagram',
      'caption',
      'publicación social',
      'redes sociales',
      'recordatorio de publicación',
      'post social',
      'redes sociais',
      'legenda',
      'lembrete de publicação',
    ],
    destination: '/app/marketing',
    steps: [
      'Open Marketing to pick a template and listing photo.',
      'Generate captions and download aspect variants.',
      'Schedule reminders — posts are assistive, not auto-published.',
    ],
  },
  {
    id: 'team',
    title: 'Team & seats',
    commonIntents: [
      'invite member',
      'team roles',
      'seats',
      'shared credit pool',
      'remove member',
      'invitar agente',
      'invitá agente',
      'equipo',
      'roles',
      'cupos',
      'créditos compartidos',
      'convidar corretor',
      'equipe',
      'assentos',
      'créditos compartilhados',
    ],
    destination: '/app/team',
    steps: [
      'Open Team to create the brokerage workspace or manage the roster.',
      'Invite members by email and give each one the manager, agent, or viewer role.',
      'Optional team size limits are controlled by the instance MAX_TEAM_MEMBERS setting.',
      'Use per-member monthly usage caps if you want to bound AI or media activity per agent.',
    ],
  },
  {
    id: 'videos',
    title: 'Video library',
    commonIntents: [
      'video status',
      'my videos',
      'video failed',
      'regenerate video',
      'accept video',
      'watermark',
      'mis videos',
      'video fallido',
      'regenerar video',
      'aceptar video',
      'marca de agua',
      'meus vídeos',
      'vídeo falhou',
      'regerar vídeo',
      'aceitar vídeo',
    ],
    destination: '/app/videos',
    steps: [
      'Open Videos to see every render filtered by status: queued and processing are still generating, ready is shareable, failed needs a retry.',
      'Open the failed filter first — those renders are the ones needing attention.',
      'Preview completed renders in 9:16, 1:1, or 16:9 and accept or regenerate when ready.',
      'Re-run a render any time from the listing Video tab.',
    ],
  },
  {
    id: 'reports',
    title: 'Performance reports',
    commonIntents: [
      'reports',
      'metrics',
      'response time',
      'no-show rate',
      'lead volume',
      'reportes',
      'informes',
      'métricas',
      'tiempo de respuesta',
      'tasa de ausencias',
      'relatórios',
      'tempo de resposta',
      'taxa de faltas',
    ],
    destination: '/app/reports',
    steps: [
      'Open Reports and pick the 14, 30, or 90-day window.',
      'Read lead volume by source, AI versus human response time, conversion, and no-show rate there.',
      'Toggle the owner report per listing from the same page to share activity with the seller.',
    ],
  },
  {
    id: 'agenda',
    title: 'Agenda',
    commonIntents: [
      'upcoming viewings',
      'viewing calendar',
      'my schedule',
      'week view',
      'próximas visitas',
      'calendario',
      'agenda semanal',
      'asistió',
      'visitas de hoje',
      'compareceu',
    ],
    destination: '/app/agenda',
    steps: [
      'Open Agenda for a week or day view of your upcoming viewings.',
      'Use previous, today, and next to move the window, and switch between week and day.',
      'Log attended or no-show on a past viewing so the no-show rate stays accurate.',
      'Open the buyer thread from a card to confirm details on WhatsApp.',
    ],
  },
  {
    id: 'referrals',
    title: 'Referrals',
    commonIntents: [
      'referral link',
      'referral code',
      'referral reward',
      'refer a friend',
      'referidos',
      'enlace de referido',
      'recompensa por referido',
      'indicações',
      'link de indicação',
      'programa de indicações',
    ],
    destination: '/app/referrals',
    steps: [
      'Open Referrals to copy your invite link or share it directly to WhatsApp.',
      'Track invited colleagues and workspace onboarding progress on the same page.',
    ],
  },
  {
    id: 'analytics',
    title: 'Performance questions',
    commonIntents: [
      'views',
      'performance',
      'sparkline',
      'rendimiento',
      'desempenho',
    ],
    destination: '/app/reports',
    steps: [
      'Open Reports for the trailing 14, 30, or 90-day numbers.',
      'Read the figures there — I do not have your metrics in this chat and will not estimate them.',
      'For revenue or portfolio strategy questions, ask for a strategy handoff or bring them to a demo.',
    ],
  },
  {
    id: 'support',
    title: 'Support escalation',
    commonIntents: [
      'bug',
      'help',
      'contact support',
      'error',
      'ayuda',
      'soporte',
      'no funciona',
      'erro',
      'ajuda',
      'suporte',
      'não funciona',
    ],
    destination: '/app/settings',
    requiredPermission: 'escalate',
    steps: [
      'Describe the issue here — I can create a support ticket.',
      'Include what you tried and any error messages.',
      'Our team follows up by email.',
    ],
  },
];

export function getWorkflow(id: string): OpsPlaybook | null {
  return OPS_PLAYBOOKS.find((p) => p.id === id) ?? null;
}

/** An intent phrase is a curated synonym, so it outranks an incidental title word. */
const INTENT_TOKEN_WEIGHT = 3;
const LABEL_TOKEN_WEIGHT = 1;

export function searchOperatorHelp(query: string, limit = 5): OpsPlaybook[] {
  const queryTokens = tokenize(query);
  // No usable query (empty, or only 1-character noise) keeps the legacy
  // behaviour: hand back the first N playbooks in catalog order.
  if (queryTokens.length === 0) return OPS_PLAYBOOKS.slice(0, limit);

  const scored = OPS_PLAYBOOKS.map((p, index) => {
    const intentTokens = tokenSet(p.commonIntents.join(' '));
    const labelTokens = tokenSet(`${p.title} ${p.id}`);
    let score = 0;
    for (const token of queryTokens) {
      if (intentTokens.has(token)) score += INTENT_TOKEN_WEIGHT;
      else if (labelTokens.has(token)) score += LABEL_TOKEN_WEIGHT;
    }
    return { p, score, index };
  })
    .filter((x) => x.score > 0)
    // Ties fall back to catalog order so the same query always ranks the same.
    .sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, limit).map((x) => x.p);
}

export function listAccessibleTabs(locale: string, _plan?: string | null) {
  return OPS_PLAYBOOKS.map((p) => ({
    id: p.id,
    title: p.title,
    href: `/${locale}${p.destination}`,
  }));
}

export function getActiveTabHelp(activeTab: string | null | undefined) {
  if (!activeTab) return OPS_PLAYBOOKS.find((p) => p.id === 'overview') ?? null;
  const normalized = activeTab.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  return (
    OPS_PLAYBOOKS.find(
      (p) => p.id === normalized || p.destination.includes(normalized),
    ) ?? searchOperatorHelp(activeTab, 1)[0] ?? null
  );
}
