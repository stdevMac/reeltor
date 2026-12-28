import { describe, expect, it } from 'vitest';
import { synthesizeFallback } from '../src/synthesize-fallback';

describe('synthesizeFallback', () => {
  it('answers billing questions without sending anyone to a missing billing page', () => {
    const out = synthesizeFallback(
      [{ name: 'explain_locked_feature', arguments: { feature: 'billing' }, summary: 'ok', status: 'ok' }],
      [{ name: 'explain_locked_feature', summary: 'Billing is owner-only.' }],
      'ops',
      'en',
      "Why can't I access billing?",
    );
    expect(out?.answer.toLowerCase()).toMatch(/billing/);
    expect(out?.actions[0]?.href).toBe('/en/app/settings');
  });

  it('returns whatsapp connect steps', () => {
    const out = synthesizeFallback(
      [{ name: 'get_workflow', arguments: { id: 'whatsapp' }, summary: 'ok', status: 'ok' }],
      [{ name: 'get_workflow', summary: 'WhatsApp workflow' }],
      'ops',
      'en',
      'Connect WhatsApp',
    );
    expect(out?.answer.toLowerCase()).toContain('whatsapp');
    expect(out?.actions[0]?.href).toContain('/app/whatsapp');
  });

  it('never links to a removed page or names a removed vendor, in any language', () => {
    for (const locale of ['en', 'es-AR', 'pt-BR']) {
      for (const [tool, message] of [
        ['explain_locked_feature', 'why is lead matching pro only?'],
        ['search_operator_help', 'pricing'],
        ['get_setup_status', 'setup'],
        ['get_workflow', 'connect whatsapp'],
      ] as const) {
        const out = synthesizeFallback(
          [{ name: tool, arguments: {}, summary: 'ok', status: 'ok' }],
          [{ name: tool, summary: 'ok' }],
          'ops',
          locale,
          message,
        );
        const text = JSON.stringify(out);
        expect(text).not.toMatch(/kapso|\/app\/billing|\bPro\b|subscription|credits/i);
        if (locale !== 'en') {
          expect(text).not.toMatch(/Check your|Connect your|There are no paid/);
        }
      }
    }
  });

  it('returns analytics handoff without inventing metrics', () => {
    const out = synthesizeFallback(
      [
        {
          name: 'delegate_to_strategy_or_analytics',
          arguments: { prompt: 'revenue' },
          summary: 'handoff',
          status: 'ok',
        },
      ],
      [{ name: 'delegate_to_strategy_or_analytics', summary: 'Prepared handoff' }],
      'ops',
      'en',
      'Why did revenue drop?',
    );
    // The strategy handoff now names, labels, and links the dedicated reports
    // page — copy and destination must not drift apart again.
    expect(out?.answer.toLowerCase()).toContain('reports');
    expect(out?.answer).not.toMatch(/\d+%/);
    expect(out?.actions[0]?.label).toBe('Open Reports');
    expect(out?.actions[0]?.href).toBe('/en/app/reports');
  });

  it('localizes the analytics handoff label, answer, and step', () => {
    for (const [locale, label, href, answer, step] of [
      [
        'es-AR',
        'Abrir Reportes',
        '/es-AR/app/reports',
        'Las preguntas de ingresos y embudo se responden mejor en Reportes: te llevo hasta ahí sin inventar números.',
        'Abrí Reportes desde la barra lateral para ver el rendimiento de tu cartera.',
      ],
      [
        'pt-BR',
        'Abrir Relatórios',
        '/pt-BR/app/reports',
        'Perguntas de receita e funil são melhor respondidas em Relatórios: posso te levar até lá sem chutar números.',
        'Abra Relatórios na barra lateral para ver o desempenho da sua carteira.',
      ],
    ] as const) {
      const out = synthesizeFallback(
        [
          {
            name: 'delegate_to_strategy_or_analytics',
            arguments: { prompt: 'revenue' },
            summary: 'handoff',
            status: 'ok',
          },
        ],
        [{ name: 'delegate_to_strategy_or_analytics', summary: 'Prepared handoff' }],
        'ops',
        locale,
        'Why did revenue drop?',
      );
      expect(out?.actions[0]?.label).toBe(label);
      expect(out?.actions[0]?.href).toBe(href);
      // The label used to be the only localized part: an ES/PT user got a
      // Spanish button under an English sentence.
      expect(out?.answer).toBe(answer);
      expect(out?.steps).toEqual([step]);
    }
  });

  it('answers about the workflow that was looked up, not always WhatsApp', () => {
    const forWorkflow = (id: string, locale = 'en') =>
      synthesizeFallback(
        [{ name: 'get_workflow', arguments: { id }, summary: 'ok', status: 'ok' }],
        [{ name: 'get_workflow', summary: 'ok' }],
        'ops',
        locale,
        'How do I do this?',
      );
    expect(forWorkflow('listings')?.actions[0]?.href).toBe('/en/app/listings');
    expect(forWorkflow('inbox')?.actions[0]?.href).toBe('/en/app/inbox');
    expect(forWorkflow('whatsapp')?.actions[0]?.href).toBe('/en/app/whatsapp');
    // No canned answer: saying nothing beats pointing at the wrong page.
    expect(forWorkflow('team')).toBeNull();
    for (const id of ['listings', 'inbox']) {
      const en = forWorkflow(id)!;
      for (const locale of ['es-AR', 'pt-BR']) {
        const out = forWorkflow(id, locale)!;
        expect(out.answer).not.toBe(en.answer);
        out.steps.forEach((step, i) => expect(step).not.toBe(en.steps[i]));
      }
    }
  });

  it('answers a pricing lookup with the no-plans notice', () => {
    const out = synthesizeFallback(
      [
        {
          name: 'search_operator_help',
          arguments: { query: 'billing credits invoice' },
          summary: 'ok',
          status: 'ok',
        },
      ],
      [{ name: 'search_operator_help', summary: 'ok' }],
      'ops',
      'en',
      '¿Dónde veo la facturación?',
    );
    expect(out?.answer).toMatch(/no paid plans/);
  });

  it('does not mistake a floor plan for a paid plan', () => {
    expect(synthesizeFallback([], [], 'ops', 'en', 'How do I add a floor plan?')).toBeNull();
    expect(synthesizeFallback([], [], 'ops', 'en', 'What does the paid plan cost?')?.answer).toMatch(
      /no paid plans/,
    );
  });
});
