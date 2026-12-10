import { describe, expect, it } from 'vitest';
import { synthesizeFallback } from '../src/synthesize-fallback';

describe('synthesizeFallback', () => {
  it('returns billing owner guidance for explain_locked_feature', () => {
    const out = synthesizeFallback(
      [{ name: 'explain_locked_feature', arguments: { feature: 'billing' }, summary: 'ok', status: 'ok' }],
      [{ name: 'explain_locked_feature', summary: 'Billing is owner-only.' }],
      'ops',
      'en',
      "Why can't I access billing?",
    );
    expect(out?.answer.toLowerCase()).toMatch(/owner|billing/);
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
});
