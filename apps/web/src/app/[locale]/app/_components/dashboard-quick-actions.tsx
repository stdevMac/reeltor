import { APP_EYEBROW } from '@/components/app-chrome';
import {
  buildQuickActions,
  type BuildQuickActionsInput,
} from './dashboard-quick-actions.model';
import { QuickActionCard, type CopyCardLabels } from './quick-action-card';
import { DashboardQuickCreate, type QuickCreateLabels } from './dashboard-quick-create';

export interface DashboardQuickActionsLabels {
  eyebrow: string;
  quickCreate: QuickCreateLabels;
  actions: BuildQuickActionsInput['labels'];
  copy: CopyCardLabels;
}

/**
 * Dashboard "Quick actions" strip: an inline paste-to-import bar plus a tight,
 * context-aware row of verb cards (generate a video, connect WhatsApp / open
 * inbox, share the public page). All state is computed by `buildQuickActions`;
 * this component is pure composition.
 */
export function DashboardQuickActions({
  locale,
  whatsappPaired,
  whatsappEnabled = true,
  recentListingId,
  publicProfileUrl,
  recentListingHasPhotos,
  labels,
}: {
  locale: string;
  whatsappPaired: boolean;
  whatsappEnabled?: boolean;
  recentListingId: string | null;
  publicProfileUrl: string | null;
  recentListingHasPhotos: boolean;
  labels: DashboardQuickActionsLabels;
}) {
  const actions = buildQuickActions({
    locale,
    whatsappPaired,
    whatsappEnabled,
    recentListingId,
    publicProfileUrl,
    recentListingHasPhotos,
    labels: labels.actions,
  });

  const lgCols = actions.length >= 3 ? 'lg:grid-cols-3' : 'lg:grid-cols-2';

  return (
    <section aria-label={labels.eyebrow}>
      <h2 className={`${APP_EYEBROW} text-neutral-400`}>
        {labels.eyebrow}
      </h2>

      <div className="mt-4">
        <DashboardQuickCreate locale={locale} labels={labels.quickCreate} />
      </div>

      <div className={`mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 ${lgCols}`}>
        {actions.map((action) => (
          <QuickActionCard
            key={action.key}
            action={action}
            copyLabels={action.kind === 'copy' ? labels.copy : undefined}
          />
        ))}
      </div>
    </section>
  );
}
