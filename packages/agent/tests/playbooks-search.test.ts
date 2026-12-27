import { describe, expect, it } from 'vitest';
import {
  OPS_PLAYBOOKS,
  getActiveTabHelp,
  listAccessibleTabs,
  searchOperatorHelp,
} from '../src/playbooks';
import {
  FEATURE_CATEGORIES,
  PRODUCT_FEATURES,
  searchProductKnowledge,
} from '../src/knowledge/features';

const ids = (playbooks: { id: string }[]) => playbooks.map((p) => p.id);

describe('OPS_PLAYBOOKS catalog', () => {
  it('covers every dashboard surface with a unique id', () => {
    const seen = new Set<string>();
    for (const p of OPS_PLAYBOOKS) {
      expect(seen.has(p.id)).toBe(false);
      seen.add(p.id);
    }
    for (const id of ['team', 'videos', 'reports', 'agenda', 'referrals']) {
      expect(seen.has(id)).toBe(true);
    }
  });

  it('points the new playbooks at their real routes', () => {
    const byId = Object.fromEntries(OPS_PLAYBOOKS.map((p) => [p.id, p]));
    expect(byId.team?.destination).toBe('/app/team');
    expect(byId.videos?.destination).toBe('/app/videos');
    expect(byId.reports?.destination).toBe('/app/reports');
    expect(byId.agenda?.destination).toBe('/app/agenda');
    // Neither /app/referrals nor /app/billing exists in the self-hosted app.
    expect(byId.referrals?.destination).toBe('/app/team');
    expect(byId.billing?.destination).toBe('/app/settings');
    // The stale analytics playbook used to send agents to Listings → Activity.
    expect(byId.analytics?.destination).toBe('/app/reports');
    expect(byId.analytics?.steps.join(' ')).toMatch(/Reports/);
  });

  it('never repeats a common intent inside a playbook', () => {
    for (const p of OPS_PLAYBOOKS) {
      expect(new Set(p.commonIntents).size).toBe(p.commonIntents.length);
    }
  });

  it('is reachable from es-AR and pt-BR wording, playbook by playbook', () => {
    const probes: Array<[string, string, string]> = [
      ['overview', 'primeros pasos', 'primeiros passos'],
      ['settings', 'cambiar idioma', 'mudar idioma'],
      ['whatsapp', 'conectar whatsapp', 'conexão whatsapp'],
      ['listings', 'agregar propiedad', 'cadastrar imóvel'],
      ['inbox', 'pausar la ia', 'caixa de entrada'],
      ['leads', 'calificar lead', 'qualificar lead'],
      ['billing', 'facturación', 'faturamento'],
      ['availability', 'disponibilidad', 'disponibilidade'],
      ['marketing', 'redes sociales', 'redes sociais'],
      ['team', 'invitar agente', 'convidar corretor'],
      ['videos', 'mis videos', 'meus vídeos'],
      ['reports', 'reportes', 'relatórios'],
      ['agenda', 'calendario', 'visitas de hoje'],
      ['referrals', 'referidos', 'indicações'],
      ['analytics', 'rendimiento', 'desempenho'],
      ['support', 'ayuda', 'ajuda'],
    ];
    expect(probes.length).toBe(OPS_PLAYBOOKS.length);
    for (const [id, es, pt] of probes) {
      expect(ids(searchOperatorHelp(es))[0], `es-AR: ${es}`).toBe(id);
      expect(ids(searchOperatorHelp(pt))[0], `pt-BR: ${pt}`).toBe(id);
    }
  });
});

describe('searchOperatorHelp', () => {
  it('finds the approve-a-viewing surfaces', () => {
    const hits = ids(searchOperatorHelp('How do I approve a viewing request?'));
    expect(hits[0]).toBe('inbox');
    expect(hits).toContain('availability');
  });

  it('matches Spanish with accents folded away', () => {
    const hits = ids(searchOperatorHelp('cómo conecto whatsapp'));
    expect(hits[0]).toBe('whatsapp');
  });

  it('matches Portuguese team wording', () => {
    const hits = ids(searchOperatorHelp('como convido um corretor'));
    expect(hits[0]).toBe('team');
  });

  it('folds diacritics on both sides of the match', () => {
    expect(ids(searchOperatorHelp('facturacion'))[0]).toBe('billing');
    expect(ids(searchOperatorHelp('relatórios'))[0]).toBe('reports');
    expect(ids(searchOperatorHelp('indicacoes'))[0]).toBe('referrals');
    expect(ids(searchOperatorHelp('próximas visitas'))[0]).toBe('agenda');
  });

  it('keeps the empty query returning the first N playbooks', () => {
    expect(ids(searchOperatorHelp(''))).toEqual(ids(OPS_PLAYBOOKS.slice(0, 5)));
    expect(ids(searchOperatorHelp('', 3))).toEqual(ids(OPS_PLAYBOOKS.slice(0, 3)));
    // A query with nothing but 1-character noise is treated as empty.
    expect(ids(searchOperatorHelp('a ?'))).toEqual(ids(OPS_PLAYBOOKS.slice(0, 5)));
  });

  it('returns nothing when no token matches', () => {
    expect(searchOperatorHelp('zzzqqq')).toEqual([]);
  });

  it('is deterministic — ties break on catalog order', () => {
    const first = ids(searchOperatorHelp('video'));
    expect(ids(searchOperatorHelp('video'))).toEqual(first);
    expect(first[0]).toBe('listings');
  });

  it('respects the limit', () => {
    expect(searchOperatorHelp('video credits plan', 2).length).toBeLessThanOrEqual(2);
  });
});

describe('getActiveTabHelp', () => {
  it('resolves each new tab to its own playbook', () => {
    for (const tab of ['team', 'videos', 'reports', 'agenda', 'referrals']) {
      // 'reports' is the sharp one: the analytics playbook now shares that
      // destination, so an id match has to win over a destination substring.
      expect(getActiveTabHelp(tab)?.id, tab).toBe(tab);
    }
  });

  it('falls back to the overview playbook with no active tab', () => {
    expect(getActiveTabHelp(null)?.id).toBe('overview');
  });
});

describe('listAccessibleTabs', () => {
  it('treats custom as pro-tier', () => {
    const pro = listAccessibleTabs('en', 'pro');
    const custom = listAccessibleTabs('en', 'custom');
    expect(custom).toEqual(pro);
  });

  it('prefixes every href with the locale', () => {
    const tabs = listAccessibleTabs('pt-BR', 'solo');
    expect(tabs.find((t) => t.id === 'agenda')?.href).toBe('/pt-BR/app/agenda');
  });
});

describe('searchProductKnowledge', () => {
  it('every category feature id resolves to a real feature', () => {
    for (const c of FEATURE_CATEGORIES) {
      for (const id of c.featureIds) {
        expect(PRODUCT_FEATURES[id], `${c.id} → ${id}`).toBeDefined();
      }
    }
  });

  it('every feature is reachable from a category', () => {
    const reachable = new Set(FEATURE_CATEGORIES.flatMap((c) => c.featureIds));
    for (const id of Object.keys(PRODUCT_FEATURES)) {
      expect(reachable.has(id), id).toBe(true);
    }
  });

  it('finds features by token, diacritics folded', () => {
    expect(searchProductKnowledge('referrals')[0]?.id).toBe('referrals');
    expect(searchProductKnowledge('agenda calendar')[0]?.id).toBe('agenda');
    expect(searchProductKnowledge('team')[0]?.id).toBe('team-workspace');
    expect(searchProductKnowledge('WORKSPACE TEAM')[0]?.id).toBe('team-workspace');
  });

  it('matches a multi-word query without needing the whole phrase verbatim', () => {
    // The old substring search could not answer this — "no-show rate" never
    // appears as a contiguous run inside any single summary.
    const hits = searchProductKnowledge('no-show rate report').map((h) => h.id);
    expect(hits).toContain('agent-reports');
  });

  it('preserves the {id,title,summary,score} shape', () => {
    const [hit] = searchProductKnowledge('whatsapp');
    expect(Object.keys(hit ?? {}).sort()).toEqual(['id', 'score', 'summary', 'title']);
    expect(typeof hit?.score).toBe('number');
  });

  it('keeps the empty query returning the first N features', () => {
    const hits = searchProductKnowledge('');
    expect(hits.map((h) => h.id)).toEqual(Object.keys(PRODUCT_FEATURES).slice(0, 5));
    expect(hits.every((h) => h.score === 0)).toBe(true);
  });

  it('gates no feature behind a paid plan', () => {
    expect(Object.values(PRODUCT_FEATURES).every((f) => f.plan === 'all')).toBe(true);
    expect(PRODUCT_FEATURES['team-workspace']?.status).toBe('shipped');
  });
});
