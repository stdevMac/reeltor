import type React from 'react';

export function DashboardPriorityStack({
  metrics,
  videoBalance,
  quickActions,
}: {
  metrics: React.ReactNode;
  videoBalance: React.ReactNode;
  quickActions: React.ReactNode;
}) {
  return (
    <div className="mt-8 flex flex-col gap-8 md:mt-10 md:gap-10">
      <div
        data-testid="dashboard-priority-metrics"
        className="order-2 md:order-1"
      >
        {metrics}
        {videoBalance}
      </div>
      <div
        data-testid="dashboard-priority-quick-actions"
        className="order-1 md:order-3"
      >
        {quickActions}
      </div>
    </div>
  );
}
