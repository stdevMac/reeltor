import { describe, expect, it } from 'vitest';
import { conciergeClickEvents } from './concierge-action-events';

describe('conciergeClickEvents', () => {
  it('classifies trial CTAs from locale-stable hrefs', () => {
    expect(
      conciergeClickEvents({
        label: 'Empezar',
        href: '/es-AR/sign-up?intent=golive',
        kind: 'navigate',
      }),
    ).toContain('concierge_trial_clicked');

    expect(
      conciergeClickEvents({
        label: 'Começar',
        href: '/pt-BR/pricing',
        kind: 'navigate',
      }),
    ).toContain('concierge_trial_clicked');
  });

  it('classifies Spanish/Portuguese trial labels when href is missing', () => {
    expect(
      conciergeClickEvents({ label: 'Probar gratis', href: null, kind: 'navigate' }),
    ).toContain('concierge_trial_clicked');
    expect(
      conciergeClickEvents({ label: 'Criar cadastro', href: null, kind: 'navigate' }),
    ).toContain('concierge_trial_clicked');
  });

  it('classifies demo from path and localized labels', () => {
    expect(
      conciergeClickEvents({
        label: 'Ver',
        href: '/es-AR/demo/palermo',
        kind: 'navigate',
      }),
    ).toContain('concierge_demo_clicked');
    expect(
      conciergeClickEvents({ label: 'Ver demostración', href: null, kind: 'navigate' }),
    ).toContain('concierge_demo_clicked');
  });

  it('classifies lead capture from kind and localized contact labels', () => {
    expect(
      conciergeClickEvents({ label: 'x', href: null, kind: 'contact' }),
    ).toContain('concierge_lead_captured');
    expect(
      conciergeClickEvents({ label: 'Hablar con ventas', href: null, kind: 'navigate' }),
    ).toContain('concierge_lead_captured');
    expect(
      conciergeClickEvents({ label: 'Falar com a equipe', href: null, kind: 'navigate' }),
    ).toContain('concierge_lead_captured');
  });

  it('does not fire trial on unrelated English-looking words in other locales', () => {
    expect(
      conciergeClickEvents({
        label: 'Ver listados',
        href: '/es-AR/app/listings',
        kind: 'navigate',
      }),
    ).toEqual([]);
  });
});
