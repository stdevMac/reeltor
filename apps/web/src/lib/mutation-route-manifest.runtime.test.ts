/// <reference types="vite/client" />

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MUTATION_ROUTE_MANIFEST,
  type MutationRouteManifestEntry,
} from './mutation-route-manifest';

type MutationMethod = MutationRouteManifestEntry['method'];
type RouteContext = { params: Promise<Record<string, string>> };
type RouteHandler = (request: Request, context: RouteContext) => Promise<Response>;
type RouteModule = Partial<Record<MutationMethod, RouteHandler>>;

const runtimeHarness = vi.hoisted(() => {
  const adminGuard = vi.fn();
  const downstreamEffect = vi.fn();
  const resolveWorkspaceScope = vi.fn(async (userId: string) => ({
    kind: 'organization' as const,
    orgId: 'org-viewer',
    actorUserId: userId,
    role: 'viewer' as const,
  }));
  const ensureUser = vi.fn(async () => ({
    id: 'viewer-user',
    email: 'viewer@test.local',
    name: 'View Only',
    locale: 'en',
  }));
  const fail = (category: string, name: string, args: unknown[]): never => {
    downstreamEffect({ category, name, args });
    throw new Error(`downstream effect reached: ${category}:${name}`);
  };
  const db = new Proxy(Object.create(null) as Record<string, unknown>, {
    get: (_target, property) =>
      (...args: unknown[]) => fail('write', `db.${String(property)}`, args),
  });

  return {
    adminGuard,
    db,
    downstreamEffect,
    ensureUser,
    fail,
    resolveWorkspaceScope,
  };
});

vi.mock('@/lib/admin', () => ({ adminGuard: runtimeHarness.adminGuard }));

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: runtimeHarness.ensureUser,
  UnauthenticatedError: class UnauthenticatedError extends Error {},
}));

vi.mock('@reeltor/db', () => {
  const errors = new Map<PropertyKey, new (...args: never[]) => Error>();
  const wrappedFunctions = new Map<PropertyKey, (...args: unknown[]) => never>();
  const target = {
    db: runtimeHarness.db,
    PLAN_ALLOWANCES: {
      solo: { messages: 100, videos: 5, touchups: 25, posts: 10 },
      pro: { messages: 1_000, videos: 20, touchups: 100, posts: 50 },
    },
    resolveWorkspaceScope: runtimeHarness.resolveWorkspaceScope,
  };

  return new Proxy(target, {
    has: () => true,
    get: (module, property, receiver) => {
      if (property === '__esModule') return true;
      if (property === 'then') return undefined;
      if (property === Symbol.toStringTag) return 'Module';
      if (property === 'db') return runtimeHarness.db;
      if (property === 'resolveWorkspaceScope') {
        return runtimeHarness.resolveWorkspaceScope;
      }
      const value = Reflect.get(module, property, receiver);
      if (value !== undefined) return value;
      if (String(property).endsWith('Error')) {
        let ErrorType = errors.get(property);
        if (!ErrorType) {
          ErrorType = class RuntimeDbError extends Error {};
          Object.defineProperty(ErrorType, 'name', { value: String(property) });
          errors.set(property, ErrorType);
        }
        return ErrorType;
      }
      let wrapped = wrappedFunctions.get(property);
      if (!wrapped) {
        const category = /balance|credit|debit|reserve|spend|consume/i.test(
          String(property),
        )
          ? 'debit'
          : 'write';
        wrapped = (...args: unknown[]) =>
          runtimeHarness.fail(category, `@reeltor/db.${String(property)}`, args);
        wrappedFunctions.set(property, wrapped);
      }
      return wrapped;
    },
  });
});

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args: unknown[]) =>
    runtimeHarness.fail('rate-limit', 'checkRateLimit', args),
  tryAcquireLock: (...args: unknown[]) =>
    runtimeHarness.fail('rate-limit', 'tryAcquireLock', args),
}));

vi.mock('@reeltor/storage-notify/r2', () => {
  const storage = (name: string) => (...args: unknown[]) =>
    runtimeHarness.fail('storage', name, args);
  return {
    deleteObject: storage('deleteObject'),
    getObjectBuffer: storage('getObjectBuffer'),
    headObject: storage('headObject'),
    presignUpload: storage('presignUpload'),
    publicDownload: storage('publicDownload'),
    putObject: storage('putObject'),
  };
});

vi.mock('@reeltor/media/overlay', () => ({
  renderOverlayPng: (...args: unknown[]) =>
    runtimeHarness.fail('storage', 'renderOverlayPng', args),
}));

vi.mock('@reeltor/media/closing-card', () => ({
  renderClosingCardPng: (...args: unknown[]) =>
    runtimeHarness.fail('storage', 'renderClosingCardPng', args),
}));

vi.mock('@reeltor/media/touchup', () => ({
  TOUCHUP_MODEL_ID: 'auto-enhance',
  touchupImage: (...args: unknown[]) =>
    runtimeHarness.fail('provider', 'touchupImage', args),
}));

vi.mock('@reeltor/listings/geo', () => ({
  geocode: (...args: unknown[]) =>
    runtimeHarness.fail('provider', 'geocode', args),
}));

vi.mock('@reeltor/agent', () => ({
  ToolRegistry: class ToolRegistry {},
  createOpsReadHandlers: (...args: unknown[]) =>
    runtimeHarness.fail('write', 'createOpsReadHandlers', args),
  createProductKnowledgeHandlers: (...args: unknown[]) =>
    runtimeHarness.fail('write', 'createProductKnowledgeHandlers', args),
  defaultFailureResponse: (...args: unknown[]) =>
    runtimeHarness.fail('provider', 'defaultFailureResponse', args),
  resolveOpsPermissions: (...args: unknown[]) =>
    runtimeHarness.fail('write', 'resolveOpsPermissions', args),
  resolvePersona: (...args: unknown[]) =>
    runtimeHarness.fail('provider', 'resolvePersona', args),
  runAgentLoop: (...args: unknown[]) =>
    runtimeHarness.fail('provider', 'runAgentLoop', args),
  validateMessage: (...args: unknown[]) =>
    runtimeHarness.fail('provider', 'validateMessage', args),
}));

vi.mock('@reeltor/scheduling', () => ({
  approveViewing: (...args: unknown[]) =>
    runtimeHarness.fail('write', 'approveViewing', args),
  cancelViewing: (...args: unknown[]) =>
    runtimeHarness.fail('write', 'cancelViewing', args),
  declineViewing: (...args: unknown[]) =>
    runtimeHarness.fail('write', 'declineViewing', args),
  recordViewingOutcome: (...args: unknown[]) =>
    runtimeHarness.fail('write', 'recordViewingOutcome', args),
  statusForOutcome: (...args: unknown[]) =>
    runtimeHarness.fail('write', 'statusForOutcome', args),
}));

vi.mock('@/lib/wa-control', () => {
  const publisher = new Proxy(Object.create(null) as Record<string, unknown>, {
    get: (_target, property) =>
      (...args: unknown[]) =>
        runtimeHarness.fail('queue', `waPublisher.${String(property)}`, args),
  });
  return { waOutboundPublisher: publisher, waPublisher: publisher };
});

vi.mock('@reeltor/messaging', () => ({
  e164ToJid: (...args: unknown[]) =>
    runtimeHarness.fail('provider', 'e164ToJid', args),
  isRunnerLive: (...args: unknown[]) =>
    runtimeHarness.fail('provider', 'isRunnerLive', args),
  isTelegramPeerJid: (...args: unknown[]) =>
    runtimeHarness.fail('provider', 'isTelegramPeerJid', args),
  isWebPeerJid: (...args: unknown[]) =>
    runtimeHarness.fail('provider', 'isWebPeerJid', args),
  isWhatsappPeerJid: (...args: unknown[]) =>
    runtimeHarness.fail('provider', 'isWhatsappPeerJid', args),
  resolveMessagingConfig: (...args: unknown[]) =>
    runtimeHarness.fail('provider', 'resolveMessagingConfig', args),
  webChatChannel: (...args: unknown[]) =>
    runtimeHarness.fail('provider', 'webChatChannel', args),
  webSessionIdFromJid: (...args: unknown[]) =>
    runtimeHarness.fail('provider', 'webSessionIdFromJid', args),
}));

vi.mock('@/lib/scrape-listing-queue', () => ({
  enqueueScrapeListing: (...args: unknown[]) =>
    runtimeHarness.fail('queue', 'enqueueScrapeListing', args),
}));

vi.mock('@/lib/listing-import', () => {
  class ImportWorkspaceAuthorizationError extends Error {}
  return {
    ImportWorkspaceAuthorizationError,
    createImageImport: (...args: unknown[]) =>
      runtimeHarness.fail('write', 'createImageImport', args),
    createImportWithScrapeOutbox: (...args: unknown[]) =>
      runtimeHarness.fail('write', 'createImportWithScrapeOutbox', args),
    detectProfileSource: (...args: unknown[]) =>
      runtimeHarness.fail('provider', 'detectProfileSource', args),
    detectSource: (...args: unknown[]) =>
      runtimeHarness.fail('provider', 'detectSource', args),
    loadImportForCurrentWorkspace: (...args: unknown[]) =>
      runtimeHarness.fail('write', 'loadImportForCurrentWorkspace', args),
  };
});

vi.mock('@/app/[locale]/app/listings/[id]/_actions', () => ({
  firstTouchAction: (...args: unknown[]) =>
    runtimeHarness.fail('queue', 'firstTouchAction', args),
  revalidateAfterFirstTouch: (...args: unknown[]) =>
    runtimeHarness.fail('write', 'revalidateAfterFirstTouch', args),
}));

const routeModules = import.meta.glob<RouteModule>('../app/api/**/route.ts');
const deniedRoutes = MUTATION_ROUTE_MANIFEST.filter(
  (entry) => entry.policy.viewer === 'deny',
);

function moduleKey(entry: (typeof deniedRoutes)[number]): string {
  return entry.source.replace(/^src\//, '../');
}

function executableRequest(entry: (typeof deniedRoutes)[number]): Request {
  const concretePath = entry.path.replace(/\[[^\]]+\]/g, 'test-resource');
  const url = new URL(concretePath, 'http://localhost');
  url.searchParams.set('locale', 'en');
  url.searchParams.set('state', 'viewer-runtime-state');
  url.searchParams.set('phone_number_id', 'phone-1');
  url.searchParams.set('display_phone_number', '+5491112345678');
  return new Request(url, {
    method: entry.method,
    headers: {
      'content-type': 'application/json',
      cookie: 'kapso_connect_state=viewer-runtime-state',
    },
    body:
      entry.method === 'GET'
        ? undefined
        : JSON.stringify({ priceId: 'price_solo_monthly_test' }),
  });
}

const routeContext: RouteContext = {
  params: Promise.resolve({
    id: '00000000-0000-4000-8000-000000000001',
    messageId: '00000000-0000-4000-8000-000000000002',
    photoId: '00000000-0000-4000-8000-000000000003',
    requestId: '00000000-0000-4000-8000-000000000004',
    userId: '00000000-0000-4000-8000-000000000005',
    outboxId: '00000000-0000-4000-8000-000000000006',
  }),
};

describe('API mutation manifest runtime Viewer enforcement', () => {
  beforeEach(() => {
    process.env.APP_URL = 'http://localhost';
    process.env.KAPSO_API_KEY = 'kapso-runtime-test-key';
    process.env.PUBLIC_URL = 'http://localhost';
    process.env.WA_AUTH_ENCRYPTION_KEY = 'runtime-test-encryption-key';
    runtimeHarness.downstreamEffect.mockClear();
    runtimeHarness.ensureUser.mockClear();
    runtimeHarness.resolveWorkspaceScope.mockClear();
  });

  it.each(deniedRoutes)(
    '$method $path denies a Viewer through the real authority resolver before downstream effects',
    async (entry) => {
      const loadRoute = routeModules[moduleKey(entry)];
      expect(loadRoute, `${entry.source} has no executable route adapter`).toBeTypeOf(
        'function',
      );

      const routeModule = await loadRoute!();
      expect(runtimeHarness.resolveWorkspaceScope).not.toHaveBeenCalled();
      expect(runtimeHarness.downstreamEffect).not.toHaveBeenCalled();

      const handler = routeModule[entry.method];
      expect(
        handler,
        `${entry.method} ${entry.path} has no executable exported handler`,
      ).toBeTypeOf('function');

      const response = await handler!(executableRequest(entry), routeContext);

      expect(runtimeHarness.resolveWorkspaceScope).toHaveBeenCalledTimes(1);
      expect(runtimeHarness.resolveWorkspaceScope).toHaveBeenCalledWith(
        'viewer-user',
        expect.anything(),
      );
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: 'viewer_read_only' });
      expect(runtimeHarness.downstreamEffect).not.toHaveBeenCalled();
    },
  );
});

describe('operator viewing delivery manifest contract', () => {
  const entry = MUTATION_ROUTE_MANIFEST.find(
    (candidate) =>
      candidate.method === 'POST' &&
      candidate.path === '/api/admin/viewing-deliveries/[outboxId]',
  );

  beforeEach(() => {
    runtimeHarness.adminGuard.mockReset();
    runtimeHarness.downstreamEffect.mockClear();
  });

  it('discovers an executable POST handler for the operator entry', async () => {
    expect(entry?.policy).toMatchObject({ viewer: 'allow', authority: 'operator' });
    const loadRoute = entry
      ? routeModules[entry.source.replace(/^src\//, '../')]
      : undefined;
    expect(loadRoute).toBeTypeOf('function');
    const route = await loadRoute!();
    expect(route.POST).toBeTypeOf('function');
  });

  it('denies a non-operator before audit or reconciliation effects', async () => {
    runtimeHarness.adminGuard.mockResolvedValueOnce({
      response: Response.json({ error: 'forbidden' }, { status: 403 }),
    });
    const loadRoute = routeModules[entry!.source.replace(/^src\//, '../')]!;
    const route = await loadRoute();
    const response = await route.POST!(new Request('http://localhost', {
      method: 'POST',
      body: JSON.stringify({
        leaseReference: 'a'.repeat(64),
        outcome: 'confirmed_not_sent',
        reason: 'Provider logs prove no request reached the provider.',
      }),
    }), routeContext);

    expect(response.status).toBe(403);
    expect(runtimeHarness.downstreamEffect).not.toHaveBeenCalled();
  });

  it('lets an operator reach the audited reconciliation seam', async () => {
    runtimeHarness.adminGuard.mockResolvedValueOnce({
      actor: { id: 'operator-user', email: 'operator@test.local' },
    });
    const loadRoute = routeModules[entry!.source.replace(/^src\//, '../')]!;
    const route = await loadRoute();

    await expect(route.POST!(new Request('http://localhost', {
      method: 'POST',
      body: JSON.stringify({
        leaseReference: 'b'.repeat(64),
        outcome: 'confirmed_not_sent',
        reason: 'Provider logs prove no request reached the provider.',
      }),
    }), routeContext)).rejects.toThrow(
      'downstream effect reached: write:@reeltor/db.recordAdminAction',
    );
    expect(runtimeHarness.downstreamEffect).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'write',
        name: '@reeltor/db.recordAdminAction',
      }),
    );
  });
});
