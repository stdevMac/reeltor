import { describe, expect, it } from 'vitest';
import {
  createOpsReadHandlers,
  createProductKnowledgeHandlers,
  OPS_PLAYBOOKS,
  OPS_TAB_IDS,
  resolveOpsPermissions,
  ToolRegistry,
  TOOL_DEFINITIONS,
} from '../src/index';
import { OPS_PERSONA } from '../src/personas';

const OPS_ENV = { locale: 'en', userId: 'user-1' };

function opsRegistry(deps: Parameters<typeof createOpsReadHandlers>[0] = {}) {
  return new ToolRegistry(undefined, createOpsReadHandlers(deps));
}

describe('OSS no-paywall access', () => {
  it('explain_locked_feature never reports a Pro paywall lock', async () => {
    const registry = opsRegistry();
    const res = await registry.execute(
      'explain_locked_feature',
      { feature: 'lead matching' },
      { locale: 'en', permissions: resolveOpsPermissions(true) },
      ['explain_locked_feature'],
    );
    expect(res.summary).toBe('No lock detected for that feature.');
  });

  it('navigate_to_tab allows leads and all OSS tabs without a subscription tier', async () => {
    const registry = opsRegistry();
    const open = await registry.execute(
      'navigate_to_tab',
      { tab_id: 'leads' },
      { locale: 'en', permissions: resolveOpsPermissions(true) },
      ['navigate_to_tab'],
    );
    expect(open.status).toBe('ok');
  });
});

describe('resolveOpsPermissions role matrix', () => {
  it('grants billing to the personal workspace (null role) and the org owner', () => {
    expect(resolveOpsPermissions(true, null).canAccessBilling).toBe(true);
    expect(resolveOpsPermissions(true, 'owner').canAccessBilling).toBe(true);
    expect(resolveOpsPermissions(true).canAccessBilling).toBe(true);
  });

  it('denies billing to every non-owner org role', () => {
    for (const role of ['manager', 'agent', 'viewer']) {
      expect(resolveOpsPermissions(true, role).canAccessBilling).toBe(false);
    }
  });

  it('keeps read open and write/escalate on hasAccess for every role', () => {
    for (const role of [null, 'owner', 'manager', 'agent', 'viewer']) {
      const withAccess = resolveOpsPermissions(true, role);
      expect(withAccess.canRead).toBe(true);
      expect(withAccess.canWrite).toBe(true);
      expect(withAccess.canEscalate).toBe(true);

      const withoutAccess = resolveOpsPermissions(false, role);
      expect(withoutAccess.canRead).toBe(true);
      expect(withoutAccess.canWrite).toBe(false);
      expect(withoutAccess.canEscalate).toBe(false);
      expect(withoutAccess.canAccessBilling).toBe(false);
    }
  });
});

describe('navigate_to_tab definition', () => {
  const def = TOOL_DEFINITIONS.find((d) => d.name === 'navigate_to_tab');

  it('enumerates exactly the ops tab ids', () => {
    const properties = def?.parameters.properties as Record<string, { enum?: string[] }>;
    expect(properties.tab_id.enum).toEqual([...OPS_TAB_IDS]);
  });

  it('covers every OSS playbook destination the sidebar exposes (no billing/referrals)', () => {
    expect([...OPS_TAB_IDS]).toEqual([
      'overview',
      'settings',
      'whatsapp',
      'listings',
      'inbox',
      'leads',
      'availability',
      'marketing',
      'analytics',
      'support',
      'team',
      'videos',
      'reports',
      'agenda',
    ]);
  });

  it('every OPS_TAB_IDS entry exists in OPS_PLAYBOOKS', () => {
    const playbookIds = new Set(OPS_PLAYBOOKS.map((p) => p.id));
    for (const id of OPS_TAB_IDS) {
      expect(playbookIds.has(id), id).toBe(true);
    }
  });

  it('repeats the ids in the description (the prompt only shows name + description)', () => {
    for (const id of OPS_TAB_IDS) {
      expect(def?.description).toContain(id);
    }
  });
});

describe('ops workspace-data tools', () => {
  const NEW_OPS_TOOLS = ['get_recent_videos', 'get_lead_summary', 'get_upcoming_viewings'];

  it('are ops-only and on the ops allowlist', () => {
    for (const name of NEW_OPS_TOOLS) {
      const def = TOOL_DEFINITIONS.find((d) => d.name === name);
      expect(def?.personas).toEqual(['ops']);
      expect(OPS_PERSONA.allowedTools).toContain(name);
    }
  });

  it('caps get_recent_videos limit at 10', async () => {
    const seen: number[] = [];
    const registry = opsRegistry({
      loadRecentVideos: async (_userId, limit) => {
        seen.push(limit);
        return [{ id: 'v1', status: 'ready' }];
      },
    });
    const def = TOOL_DEFINITIONS.find((d) => d.name === 'get_recent_videos');
    const properties = def?.parameters.properties as Record<string, { maximum?: number }>;
    expect(properties.limit.maximum).toBe(10);

    await registry.execute('get_recent_videos', { limit: 50 }, OPS_ENV, ['get_recent_videos']);
    await registry.execute('get_recent_videos', {}, OPS_ENV, ['get_recent_videos']);
    expect(seen).toEqual([10, 5]);
  });

  it('returns unavailable with null data when the dep or userId is missing', async () => {
    const noDeps = opsRegistry();
    for (const name of NEW_OPS_TOOLS) {
      const result = await noDeps.execute(name, {}, OPS_ENV, [name]);
      expect(result.status).toBe('ok');
      expect(result.summary).toContain('unavailable');
      expect(result.data).toBeNull();
    }

    const withDeps = opsRegistry({
      loadRecentVideos: async () => [{ id: 'v1' }],
      loadLeadSummary: async () => ({ total: 3 }),
      loadUpcomingViewings: async () => [{ id: 'vw1' }],
    });
    for (const name of NEW_OPS_TOOLS) {
      const anonymous = await withDeps.execute(name, {}, { locale: 'en' }, [name]);
      expect(anonymous.data).toBeNull();
      const signedIn = await withDeps.execute(name, {}, OPS_ENV, [name]);
      expect(signedIn.data).not.toBeNull();
    }
  });
});

describe('ops product knowledge', () => {
  const KNOWLEDGE_TOOLS = [
    'list_feature_categories',
    'get_feature_by_id',
    'search_product_knowledge',
  ];

  it('is wired into the ops persona', () => {
    for (const name of KNOWLEDGE_TOOLS) {
      const def = TOOL_DEFINITIONS.find((d) => d.name === name);
      expect(def?.personas).toEqual(['ops']);
      expect(OPS_PERSONA.allowedTools).toContain(name);
    }
  });

  it('does not expose removed SaaS sales tools in ops', () => {
    for (const name of [
      'get_pricing_overview',
      'get_demo_link',
      'get_trial_link',
      'get_free_tool_link',
      'compare_competitor',
      'capture_lead',
    ]) {
      expect(TOOL_DEFINITIONS.find((d) => d.name === name)).toBeUndefined();
      expect(OPS_PERSONA.allowedTools).not.toContain(name);
    }
  });

  it('exports exactly the three knowledge handlers and stays composable', () => {
    expect(Object.keys(createProductKnowledgeHandlers()).sort()).toEqual(
      [...KNOWLEDGE_TOOLS].sort(),
    );
    expect(
      () =>
        new ToolRegistry(undefined, {
          ...createOpsReadHandlers(),
          ...createProductKnowledgeHandlers(),
        }),
    ).not.toThrow();
  });

  it('answers ops capability questions through search_product_knowledge', async () => {
    const registry = opsRegistry();
    const result = await registry.execute(
      'search_product_knowledge',
      { query: 'whatsapp' },
      OPS_ENV,
      OPS_PERSONA.allowedTools,
    );
    expect(result.status).toBe('ok');
    expect(Array.isArray(result.data)).toBe(true);
  });
});

describe('delegate_to_strategy_or_analytics', () => {
  it('hands off to the dedicated reports page', async () => {
    const registry = opsRegistry();
    const result = await registry.execute(
      'delegate_to_strategy_or_analytics',
      { prompt: 'Why did revenue drop?' },
      { locale: 'es-AR' },
      ['delegate_to_strategy_or_analytics'],
    );
    const data = result.data as { targetHref: string; autoSubmit: boolean };
    expect(data.targetHref).toBe('/es-AR/app/reports');
    expect(data.autoSubmit).toBe(false);
  });
});
