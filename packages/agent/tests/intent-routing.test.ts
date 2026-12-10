import { describe, expect, it } from 'vitest';
import {
  resolvePreRouteCalls,
  wantsOpsAgenda,
  wantsOpsAnalytics,
  wantsOpsBillingLock,
  wantsOpsProductPricing,
  wantsOpsReferrals,
  wantsOpsReports,
  wantsOpsSupport,
  wantsOpsTeam,
  wantsOpsVideos,
  wantsOpsWhatsApp,
} from '../src/intent-routing';

/** Workflow id a message pre-routes to, or null when it routes elsewhere. */
const workflowId = (message: string): string | null => {
  const call = resolvePreRouteCalls('ops', message)[0];
  if (!call || call.name !== 'get_workflow') return null;
  return String((call.args as { id?: string }).id ?? '');
};

describe('intent-routing', () => {
  it('pre-routes ops whatsapp workflow', () => {
    expect(wantsOpsWhatsApp('How do I connect WhatsApp?')).toBe(true);
    const calls = resolvePreRouteCalls('ops', 'How do I connect WhatsApp?');
    expect(calls[0]?.name).toBe('get_workflow');
    expect(calls[0]?.args).toEqual({ id: 'whatsapp' });
  });

  it('pre-routes ops billing lock separately from product pricing', () => {
    expect(wantsOpsBillingLock("Why can't I access billing?")).toBe(true);
    expect(wantsOpsProductPricing('How much does Realtor cost for my brokerage?')).toBe(true);
    expect(resolvePreRouteCalls('ops', "Why can't I access billing?")[0]?.name).toBe(
      'explain_locked_feature',
    );
    expect(resolvePreRouteCalls('ops', 'How much does Realtor cost?')[0]?.name).toBe(
      'search_operator_help',
    );
  });

  it('pre-routes ops analytics handoff', () => {
    expect(wantsOpsAnalytics('Why did revenue drop last week?')).toBe(true);
    expect(resolvePreRouteCalls('ops', 'Why did revenue drop last week?')[0]?.name).toBe(
      'delegate_to_strategy_or_analytics',
    );
  });

  it('pre-routes listings and inbox workflows', () => {
    expect(resolvePreRouteCalls('ops', 'How do I import a listing URL?')[0]?.args).toEqual({
      id: 'listings',
    });
    expect(resolvePreRouteCalls('ops', 'How do I connect my first listing?')[0]?.args).toEqual({
      id: 'listings',
    });
    expect(resolvePreRouteCalls('ops', 'Pause the AI on one buyer conversation')[0]?.args).toEqual({
      id: 'inbox',
    });
  });

  it('routes listing troubleshooting before support escalation', () => {
    const calls = resolvePreRouteCalls('ops', 'How do I fix a listing import error?');
    expect(calls[0]?.name).toBe('get_workflow');
    expect(calls[0]?.args).toEqual({ id: 'listings' });
  });

  it('does not treat bare connect as WhatsApp without channel context', () => {
    expect(wantsOpsWhatsApp('How do I connect my first listing?')).toBe(false);
    expect(resolvePreRouteCalls('ops', 'How do I connect WhatsApp?')[0]?.args).toEqual({
      id: 'whatsapp',
    });
  });

  it('routes the existing ops groups in es-AR and pt-BR', () => {
    expect(wantsOpsWhatsApp('¿Cómo conecto WhatsApp?')).toBe(true);
    expect(workflowId('¿Cómo vinculo mi WhatsApp?')).toBe('whatsapp');
    expect(workflowId('Como faço a conexão do WhatsApp?')).toBe('whatsapp');
    expect(workflowId('¿Cómo agrego una propiedad?')).toBe('listings');
    expect(workflowId('Como cadastrar um imóvel?')).toBe('listings');
    expect(workflowId('¿Cómo pauso la IA en una conversación?')).toBe('inbox');
    expect(workflowId('Como pausar a IA nessa conversa?')).toBe('inbox');
    expect(resolvePreRouteCalls('ops', '¿Dónde veo mis facturas?')[0]?.name).toBe(
      'search_operator_help',
    );
    expect(resolvePreRouteCalls('ops', 'Onde vejo minhas faturas?')[0]?.name).toBe(
      'search_operator_help',
    );
    expect(resolvePreRouteCalls('ops', '¿Por dónde empiezo?')[0]?.name).toBe('get_setup_status');
    expect(resolvePreRouteCalls('ops', 'Por onde começo?')[0]?.name).toBe('get_setup_status');
  });

  it('pre-routes the team workflow', () => {
    expect(wantsOpsTeam('How do I invite an agent to my team?')).toBe(true);
    expect(workflowId('How do I invite an agent to my team?')).toBe('team');
    expect(workflowId('¿Cómo invito a un agente al equipo?')).toBe('team');
    expect(workflowId('Como convido um corretor para a equipe?')).toBe('team');
  });

  it('pre-routes the videos workflow without stealing video credits', () => {
    expect(wantsOpsVideos('Why is my video stuck processing?')).toBe(true);
    expect(workflowId('Why is my video stuck processing?')).toBe('videos');
    expect(workflowId('¿Dónde veo mis videos?')).toBe('videos');
    expect(workflowId('Onde vejo meus vídeos?')).toBe('videos');
    // "video credits" is a billing question and keeps its existing route.
    expect(wantsOpsVideos('How many video credits do I have left?')).toBe(false);
    expect(resolvePreRouteCalls('ops', 'How many video credits do I have left?')[0]?.name).toBe(
      'search_operator_help',
    );
  });

  it('pre-routes the reports workflow but leaves revenue to the analytics handoff', () => {
    expect(wantsOpsReports('Where are my performance metrics?')).toBe(true);
    expect(workflowId('Where are my performance metrics?')).toBe('reports');
    expect(workflowId('¿Dónde veo los reportes?')).toBe('reports');
    expect(workflowId('Onde estão os relatórios?')).toBe('reports');
    // Analytics/revenue keeps the strategy handoff — reports must not hijack it.
    expect(resolvePreRouteCalls('ops', 'Why did revenue drop last week?')[0]?.name).toBe(
      'delegate_to_strategy_or_analytics',
    );
    // "report a bug" is still an escalation.
    expect(wantsOpsReports('Can you report a bug for me?')).toBe(false);
    expect(resolvePreRouteCalls('ops', 'Can you report a bug for me?')[0]?.name).toBe(
      'create_support_escalation',
    );
  });

  it('pre-routes support escalation in es-AR and pt-BR', () => {
    // Every other ops group got local-language variants in this remediation;
    // a Spanish "no funciona" used to fall through to no route at all.
    expect(wantsOpsSupport('esto no funciona')).toBe(true);
    expect(resolvePreRouteCalls('ops', 'esto no funciona')[0]?.name).toBe(
      'create_support_escalation',
    );
    expect(resolvePreRouteCalls('ops', 'La app no anda desde ayer')[0]?.name).toBe(
      'create_support_escalation',
    );
    expect(resolvePreRouteCalls('ops', 'El botón está roto')[0]?.name).toBe(
      'create_support_escalation',
    );
    expect(resolvePreRouteCalls('ops', 'necesito ayuda con la app')[0]?.name).toBe(
      'create_support_escalation',
    );
    expect(resolvePreRouteCalls('ops', 'Quiero hablar con soporte')[0]?.name).toBe(
      'create_support_escalation',
    );
    expect(wantsOpsSupport('preciso de ajuda')).toBe(true);
    expect(resolvePreRouteCalls('ops', 'preciso de ajuda')[0]?.name).toBe(
      'create_support_escalation',
    );
    expect(resolvePreRouteCalls('ops', 'O app não funciona')[0]?.name).toBe(
      'create_support_escalation',
    );
    expect(resolvePreRouteCalls('ops', 'deu erro ao salvar')[0]?.name).toBe(
      'create_support_escalation',
    );
    expect(resolvePreRouteCalls('ops', 'quero falar com o suporte')[0]?.name).toBe(
      'create_support_escalation',
    );
  });

  it('keeps bare help words and near-miss words out of the support route', () => {
    // "ayuda"/"ajuda" alone is every how-to question; "bueno andamos" is not
    // "no anda".
    expect(wantsOpsSupport('ayuda')).toBe(false);
    expect(wantsOpsSupport('ajuda')).toBe(false);
    expect(wantsOpsSupport('bueno andamos bien')).toBe(false);
    // A reports query in Spanish still routes to reports, not support.
    expect(wantsOpsSupport('¿Dónde veo los reportes de tiempo de respuesta?')).toBe(false);
    expect(workflowId('¿Dónde veo los reportes de tiempo de respuesta?')).toBe('reports');
    expect(workflowId('Onde estão os relatórios?')).toBe('reports');
  });

  it('pre-routes the analytics handoff in es-AR and pt-BR', () => {
    expect(wantsOpsAnalytics('por qué bajaron mis conversiones')).toBe(true);
    expect(resolvePreRouteCalls('ops', 'por qué bajaron mis conversiones')[0]?.name).toBe(
      'delegate_to_strategy_or_analytics',
    );
    expect(resolvePreRouteCalls('ops', '¿Por qué cayeron los ingresos?')[0]?.name).toBe(
      'delegate_to_strategy_or_analytics',
    );
    expect(resolvePreRouteCalls('ops', '¿Dónde veo el embudo de ventas?')[0]?.name).toBe(
      'delegate_to_strategy_or_analytics',
    );
    expect(wantsOpsAnalytics('por que caiu o desempenho')).toBe(true);
    expect(resolvePreRouteCalls('ops', 'por que caiu o desempenho')[0]?.name).toBe(
      'delegate_to_strategy_or_analytics',
    );
    expect(resolvePreRouteCalls('ops', 'Por que caíram as conversões?')[0]?.name).toBe(
      'delegate_to_strategy_or_analytics',
    );
    expect(resolvePreRouteCalls('ops', 'A receita caiu este mês')[0]?.name).toBe(
      'delegate_to_strategy_or_analytics',
    );
    // Bare "rendimiento"/"desempenho" stays with reports, matching English
    // ("Where are my performance metrics?" → reports).
    expect(wantsOpsAnalytics('¿Dónde veo el rendimiento de mis avisos?')).toBe(false);
  });

  it('pre-routes the agenda workflow', () => {
    expect(wantsOpsAgenda('Show me this week’s viewings')).toBe(true);
    expect(workflowId('Where is my viewing calendar?')).toBe('agenda');
    expect(workflowId('¿Cuáles son mis próximas visitas?')).toBe('agenda');
    expect(workflowId('Quais são as visitas de hoje na minha agenda?')).toBe('agenda');
  });

  it('pre-routes the referrals workflow', () => {
    expect(wantsOpsReferrals('Where is my referral link?')).toBe(true);
    expect(workflowId('Where is my referral link?')).toBe('referrals');
    expect(workflowId('¿Dónde está mi enlace de referido?')).toBe('referrals');
    expect(workflowId('Onde fica meu link de indicação?')).toBe('referrals');
  });
});
