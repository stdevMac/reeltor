// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DashboardPriorityStack } from './dashboard-priority-stack';

afterEach(() => cleanup());

describe('DashboardPriorityStack', () => {
  it('puts quick actions before metrics on mobile and keeps metrics first on desktop', () => {
    render(
      <DashboardPriorityStack
        metrics={<div>Metrics block</div>}
        videoBalance={<span>Listing videos left: 2</span>}
        quickActions={<section>Quick actions block</section>}
      />,
    );

    const quick = screen.getByTestId('dashboard-priority-quick-actions');
    const metrics = screen.getByTestId('dashboard-priority-metrics');
    expect(quick.className).toContain('order-1');
    expect(quick.className).toContain('md:order-3');
    expect(metrics.className).toContain('order-2');
    expect(metrics.className).toContain('md:order-1');
  });
});
