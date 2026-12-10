const OPS_WHATSAPP_PATTERNS = [
  /\bwhatsapp\b/i,
  /\bkapso\b/i,
  /\bwpp\b/i,
  /(?:pair|pairing|connect|disconnect|reconnect).{0,40}\b(?:whatsapp|kapso)\b/i,
  /\b(?:whatsapp|kapso)\b.{0,40}(?:pair|pairing|connect|disconnect|reconnect)/i,
  // es-AR / pt-BR: same shape, local verbs (voseo "conectá"/"vinculá" included).
  /(?:conect|vincul|desconect|reconect|emparej|pare)\w*.{0,40}\b(?:whatsapp|kapso|wpp)\b/i,
  /\b(?:whatsapp|kapso|wpp)\b.{0,40}(?:conect|vincul|desconect|reconect|emparej|pare)\w*/i,
  /conexi[oó]n (de )?whatsapp/i,
  /conex[ãa]o (do )?whatsapp/i,
];

const OPS_BILLING_LOCK_PATTERNS = [
  /why can.?t i (access|open|see) billing/i,
  /billing (tab )?(locked|disabled|greyed)/i,
  /can.?t (access|open) (the )?billing/i,
  /no permission.*billing/i,
];

const OPS_PRODUCT_PRICING_PATTERNS = [
  /what does realtor cost/i,
  /how much does realtor cost/i,
  /realtor (cost|pricing|price)/i,
  /how much (for|is) (my )?(plan|subscription)/i,
];

const OPS_ANALYTICS_PATTERNS = [
  /\b(revenue|conversion|funnel|pipeline|roi)\b/i,
  /why did .* drop/i,
  /performance (drop|fell)/i,
  /analytics insight/i,
  // es-AR. "conversión/conversiones" needs the explicit plural: JS \b sits on
  // [A-Za-z0-9_], so a trailing \b after "conversión" fails on "conversiones".
  // Bare "rendimiento" stays out — "Where are my performance metrics?" routes to
  // reports in English, so the Spanish twin must not be hijacked here.
  /\bconversi[oó]n(?:es)?\b/i,
  /\b(ingresos|embudo)\b/i,
  /por qu[eé]\s+(?:baj|cay|se cay)\w*/i,
  /rendimiento\s+(?:baj|cay)\w*/i,
  // pt-BR.
  /\bconvers(?:[ãa]o|[õo]es)\b/i,
  /\b(receitas?|funil|funis)\b/i,
  /por qu[eê]\s+(?:caiu|ca[ií]ram|diminuiu|diminu[ií]ram)\b/i,
  /desempenho\s+(?:caiu|piorou)/i,
];

const OPS_SUPPORT_PATTERNS = [
  /\b(bug|broken|error|crash|not working)\b/i,
  /support ticket/i,
  /contact support/i,
  /something is wrong/i,
  // es-AR. Bare "ayuda" stays out — it over-matches every how-to question.
  // Word boundaries matter here: without them "bueno andamos" would read as
  // "no anda".
  /\bno\s+(?:me\s+)?(?:funciona|anda|carga|abre)\b/i,
  /\best[aá]\s+(?:rot[oa]|fallando|ca[ií]d[oa])\b/i,
  /\bnecesito ayuda\b/i,
  /\b(?:hablar|contactar|comunicarme)\s+con\s+(?:el\s+)?soporte\b/i,
  /\bsoporte t[eé]cnico\b/i,
  /\bme (?:da|tira) (?:un )?error\b/i,
  // pt-BR. Bare "ajuda" stays out for the same reason.
  /\bn[aã]o\s+(?:funciona|est[aá] funcionando|carrega|abre)\b/i,
  /\bdeu erro\b/i,
  /\bpreciso de ajuda\b/i,
  /\bfalar com o suporte\b/i,
  /\bsuporte t[eé]cnico\b/i,
  /\best[aá] com (?:problema|erro|falha)\b/i,
];

const OPS_SETUP_PATTERNS = [
  /what should i set up first/i,
  /onboarding checklist/i,
  /getting started/i,
  /activation checklist/i,
  /qu[eé] (tengo que|debo|deber[ií]a) (configurar|hacer) primero/i,
  /por d[oó]nde (empiezo|arranco|empez[aá])/i,
  /primeros pasos/i,
  /lista de activaci[oó]n/i,
  /configuraci[oó]n inicial/i,
  /o que (devo|preciso) (configurar|fazer) primeiro/i,
  /por onde (come[cç]o|come[cç]ar)/i,
  /primeiros passos/i,
  /lista de ativa[cç][ãa]o/i,
  /configura[cç][ãa]o inicial/i,
];

const OPS_LISTINGS_PATTERNS = [
  /add (a )?listing/i,
  /import (a )?listing/i,
  /listing import/i,
  /publish (a )?listing/i,
  /connect.{0,30}listing/i,
  /first listing/i,
  /generate (a )?video/i,
  /listing video/i,
  /fix.{0,40}listing/i,
  // es-AR — verb stems cover conjugations and voseo ("agregá", "cargá", "publicá").
  /\b(agreg|carg|cre|sub|public|import)\w*\s+(una |un |la |el )?(propiedad|aviso|inmueble)/i,
  /\bnueva propiedad\b/i,
  /\bprimera propiedad\b/i,
  /\bimportar\s+(una |un )?url\b/i,
  /\bgener\w*\s+(un )?video/i,
  // pt-BR — imóvel / anúncio.
  /\b(adicion|cadastr|cri|sub|public|import)\w*\s+(um |uma |o |a )?(im[oó]vel|an[uú]ncio)/i,
  /\bnovo im[oó]vel\b/i,
  /\bprimeiro im[oó]vel\b/i,
  /\bger\w*\s+(um )?v[ií]deo/i,
];

const OPS_PRO_LOCK_PATTERNS = [
  /lead matching/i,
  /matching tab/i,
  /why is matching locked/i,
  /pro (only|required|feature)/i,
];

const OPS_BILLING_NAV_PATTERNS = [
  /video credits/i,
  /invoices?/i,
  /top.?up/i,
  /see my (plan|subscription)/i,
  /credits and invoices/i,
  /\bcr[eé]ditos\b/i,
  /facturaci[oó]n/i,
  /\bfacturas?\b/i,
  /(recargar|comprar) cr[eé]ditos/i,
  /(ver )?mi (plan|suscripci[oó]n)/i,
  /faturamento/i,
  /\bfaturas?\b/i,
  /cobran[cç]a/i,
  /(ver )?meu (plano|assinatura)/i,
];

const OPS_INBOX_PATTERNS = [
  /pause (the )?ai/i,
  /\binbox\b/i,
  /buyer conversation/i,
  /viewing (hold|approve)/i,
  /reply to (a )?buyer/i,
  /\bpaus\w*\s+(la |el |a |o )?(ia|ai)\b/i,
  /\bpaus\w*\s+(el |la |o |a )?(asistente|assistente)/i,
  /bandeja de entrada/i,
  /caixa de entrada/i,
  /conversaci[oó]n(es)? con (el |un )?comprador/i,
  /conversa(s)? com (o |um )?comprador/i,
  /responder(le)? al comprador/i,
  /responder ao comprador/i,
  /(aprobar|rechazar) (una |la )?(visita|reserva)/i,
  /(aprovar|recusar) (uma |a )?(visita|reserva)/i,
];

const OPS_TEAM_PATTERNS = [
  /\bteams?\b/i,
  /\bteammates?\b/i,
  /\bbrokerage\b/i,
  /\bseats?\b/i,
  /invite (a |an |another )?(member|teammate|colleague|agent|broker|realtor|user)/i,
  /add (a |an |another )?(team ?member|teammate|colleague|broker)/i,
  /(manager|viewer|agent) role/i,
  /shared (credit )?pool/i,
  /\bequipos?\b/i,
  /\bequipes?\b/i,
  /\binvit(ar|o|e|[aá])\b/i,
  /\bconvid(ar|o|ei|e)\b/i,
  /(agregar|sumar) (a )?(un |una )?(miembro|integrante|agente|corredor)/i,
  /adicionar (um |uma )?(membro|corretor|agente)/i,
  /\bcorredor(es)?\b/i,
  /\bcorretor(es)?\b/i,
  /cr[eé]ditos (compartidos|compartilhados)/i,
  /rol(es)? del equipo/i,
  /(cupos|assentos|vagas) (del |da |do )?(equipo|equipe)/i,
];

const OPS_VIDEOS_PATTERNS = [
  /\bvideo (gallery|library|tab|status|queue)\b/i,
  /my videos/i,
  /videos? (failed|failing|stuck|queued|processing)/i,
  /(regenerate|re-?roll|re-?generate) (the |my |a )?video/i,
  /accept (the |my |a )?video/i,
  /\bwatermarked?\b/i,
  /mis videos/i,
  /galer[ií]a de videos/i,
  /video (fallido|fall[oó]|en cola|en proceso)/i,
  /(regenerar|aceptar|rechazar) (el |un )?video/i,
  /marca de agua/i,
  /meus v[ií]deos/i,
  /galeria de v[ií]deos/i,
  /v[ií]deo (falhou|com falha|na fila|em processamento)/i,
  /(regerar|aceitar|recusar) (o |um )?v[ií]deo/i,
  /marca d.?[aá]gua/i,
];

const OPS_REPORTS_PATTERNS = [
  /\breports?\b/i,
  /\bmetrics?\b/i,
  /response times?/i,
  /no.?show rate/i,
  /lead volume/i,
  /\breportes?\b/i,
  /\binformes?\b/i,
  /m[eé]tricas/i,
  /tiempo de respuesta/i,
  /tasa de (ausencias|no.?show)/i,
  /\brelat[oó]rios?\b/i,
  /tempo de resposta/i,
  /taxa de (faltas|no.?show)/i,
];

const OPS_AGENDA_PATTERNS = [
  /\bagenda\b/i,
  /\bcalendar\b/i,
  /(upcoming|today.?s|this week.?s) (viewings?|visits?|appointments?)/i,
  /viewing (calendar|schedule)/i,
  /my schedule/i,
  /pr[oó]ximas visitas/i,
  /visitas de (hoy|hoje|la semana|esta semana)/i,
  /\bcalendario\b/i,
  /\bcalend[aá]rio\b/i,
  /(mi|minha) agenda/i,
];

const OPS_REFERRALS_PATTERNS = [
  /\breferrals?\b/i,
  /referral (link|code|program|reward|credits?)/i,
  /refer a (friend|colleague|agent)/i,
  /\breferidos?\b/i,
  /(enlace|link|c[oó]digo) de referido/i,
  /recompensa por referido/i,
  /\bindica[cç][õo]es\b/i,
  /(link|c[oó]digo|programa) de indica[cç][ãa]o/i,
  /programa de indica[cç][õo]es/i,
];

export interface PreRouteCall {
  name: string;
  args: Record<string, unknown>;
}

export function wantsOpsWhatsApp(message: string): boolean {
  return OPS_WHATSAPP_PATTERNS.some((re) => re.test(message));
}

export function wantsOpsBillingLock(message: string): boolean {
  return OPS_BILLING_LOCK_PATTERNS.some((re) => re.test(message));
}

export function wantsOpsProductPricing(message: string): boolean {
  if (wantsOpsBillingLock(message)) return false;
  return OPS_PRODUCT_PRICING_PATTERNS.some((re) => re.test(message));
}

export function wantsOpsAnalytics(message: string): boolean {
  return OPS_ANALYTICS_PATTERNS.some((re) => re.test(message));
}

export function wantsOpsSupport(message: string): boolean {
  // Listing/setup troubleshooting should stay on workflow playbooks, not support escalation.
  if (wantsOpsListings(message) || wantsOpsSetup(message)) return false;
  return OPS_SUPPORT_PATTERNS.some((re) => re.test(message));
}

export function wantsOpsSetup(message: string): boolean {
  return OPS_SETUP_PATTERNS.some((re) => re.test(message));
}

export function wantsOpsListings(message: string): boolean {
  return OPS_LISTINGS_PATTERNS.some((re) => re.test(message));
}

export function wantsOpsProLock(message: string): boolean {
  return OPS_PRO_LOCK_PATTERNS.some((re) => re.test(message));
}

export function wantsOpsBillingNav(message: string): boolean {
  if (wantsOpsBillingLock(message)) return false;
  return OPS_BILLING_NAV_PATTERNS.some((re) => re.test(message));
}

export function wantsOpsInbox(message: string): boolean {
  return OPS_INBOX_PATTERNS.some((re) => re.test(message));
}

export function wantsOpsTeam(message: string): boolean {
  // "How much does Realtor cost for my brokerage?" is a pricing question that
  // happens to name a brokerage — it stays on the pricing route.
  if (wantsOpsProductPricing(message)) return false;
  return OPS_TEAM_PATTERNS.some((re) => re.test(message));
}

export function wantsOpsVideos(message: string): boolean {
  // "video credits" / "créditos de video" is a billing question, not a gallery one.
  if (wantsOpsBillingNav(message)) return false;
  return OPS_VIDEOS_PATTERNS.some((re) => re.test(message));
}

export function wantsOpsReports(message: string): boolean {
  // "report a bug" is an escalation, not a metrics question.
  if (wantsOpsSupport(message)) return false;
  return OPS_REPORTS_PATTERNS.some((re) => re.test(message));
}

export function wantsOpsAgenda(message: string): boolean {
  return OPS_AGENDA_PATTERNS.some((re) => re.test(message));
}

export function wantsOpsReferrals(message: string): boolean {
  return OPS_REFERRALS_PATTERNS.some((re) => re.test(message));
}

/** Deterministic tool calls before the LLM turn — highest-priority intent wins. */
export function resolvePreRouteCalls(_personaId: 'ops', message: string): PreRouteCall[] {
  const trimmed = message.trim();
  if (!trimmed) return [];

  if (wantsOpsBillingLock(trimmed)) {
    return [{ name: 'explain_locked_feature', args: { feature: 'billing' } }];
  }
  if (wantsOpsProductPricing(trimmed)) {
    return [{ name: 'search_operator_help', args: { query: 'pricing billing plan' } }];
  }
  if (wantsOpsAnalytics(trimmed)) {
    return [{ name: 'delegate_to_strategy_or_analytics', args: { prompt: trimmed.slice(0, 500) } }];
  }
  if (wantsOpsSetup(trimmed)) {
    return [{ name: 'get_setup_status', args: {} }];
  }
  if (wantsOpsListings(trimmed)) {
    return [{ name: 'get_workflow', args: { id: 'listings' } }];
  }
  if (wantsOpsInbox(trimmed)) {
    return [{ name: 'get_workflow', args: { id: 'inbox' } }];
  }
  if (wantsOpsWhatsApp(trimmed)) {
    return [{ name: 'get_workflow', args: { id: 'whatsapp' } }];
  }
  // The five newer surfaces resolve BEFORE the support catch-all so "my videos
  // failed" lands on the video playbook instead of opening a ticket.
  if (wantsOpsTeam(trimmed)) {
    return [{ name: 'get_workflow', args: { id: 'team' } }];
  }
  if (wantsOpsVideos(trimmed)) {
    return [{ name: 'get_workflow', args: { id: 'videos' } }];
  }
  if (wantsOpsReports(trimmed)) {
    return [{ name: 'get_workflow', args: { id: 'reports' } }];
  }
  if (wantsOpsAgenda(trimmed)) {
    return [{ name: 'get_workflow', args: { id: 'agenda' } }];
  }
  if (wantsOpsReferrals(trimmed)) {
    return [{ name: 'get_workflow', args: { id: 'referrals' } }];
  }
  if (wantsOpsSupport(trimmed)) {
    return [{ name: 'create_support_escalation', args: { issue: trimmed.slice(0, 500) } }];
  }
  if (wantsOpsBillingNav(trimmed)) {
    return [{ name: 'search_operator_help', args: { query: 'billing credits invoice' } }];
  }
  if (wantsOpsProLock(trimmed)) {
    return [{ name: 'explain_locked_feature', args: { feature: 'lead matching' } }];
  }
  return [];
}
