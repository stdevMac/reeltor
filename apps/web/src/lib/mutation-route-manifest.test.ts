import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  INLINE_SERVER_ACTION_MANIFEST,
  MUTATION_ROUTE_MANIFEST,
  SERVER_ACTION_MANIFEST,
} from './mutation-route-manifest';

const API_ROOT = path.resolve(process.cwd(), 'src/app/api');
const MUTATION_METHOD = /export\s+(?:async\s+)?function\s+(POST|PUT|PATCH|DELETE)\b|export\s+const\s+(POST|PUT|PATCH|DELETE)\b/g;

function routeFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(dir, entry.name);
    return entry.isDirectory() ? routeFiles(absolute) : entry.name === 'route.ts' ? [absolute] : [];
  });
}

function discoveredMutationRoutes(): string[] {
  return routeFiles(API_ROOT).flatMap((absolute) => {
    const source = fs.readFileSync(absolute, 'utf8');
    const relative = path.relative(API_ROOT, absolute).replace(/\/route\.ts$/, '');
    const methods: string[] = [
      ...Array.from(source.matchAll(MUTATION_METHOD), (match) => match[1] ?? match[2]),
    ];
    const file = ts.createSourceFile(absolute, source, ts.ScriptTarget.Latest, true);
    for (const statement of file.statements) {
      if (
        ts.isVariableStatement(statement) &&
        statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
      ) {
        for (const declaration of statement.declarationList.declarations) {
          if (
            ts.isObjectBindingPattern(declaration.name) &&
            declaration.initializer !== undefined &&
            ts.isIdentifier(declaration.initializer) &&
            declaration.initializer.text === 'handlers'
          ) {
            for (const element of declaration.name.elements) {
              const method = element.name.getText(file);
              if (method === 'GET' || method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
                methods.push(method);
              }
            }
          }
        }
      }
    }
    const getBody = exportedFunctionBody(source, 'GET');
    if (
      getBody &&
      /\.insert\s*\(|\.update\s*\(|\.delete\s*\(|saveKapsoConnection\s*\(|register\w*Webhook\s*\(|publishCommand\s*\(/.test(getBody)
    ) {
      methods.push('GET');
    }
    return methods.map((method) => `${method} /api/${relative}`);
  }).sort();
}

function serverActionFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) return serverActionFiles(absolute);
    if (!entry.name.endsWith('.ts')) return [];
    const source = fs.readFileSync(absolute, 'utf8');
    return /^\s*['"]use server['"];?/m.test(source) ? [absolute] : [];
  });
}

function discoveredServerActions(): string[] {
  const srcRoot = path.resolve(process.cwd(), 'src');
  return serverActionFiles(srcRoot).flatMap((absolute) => {
    const source = fs.readFileSync(absolute, 'utf8');
    const relative = `src/${path.relative(srcRoot, absolute)}`;
    const file = ts.createSourceFile(absolute, source, ts.ScriptTarget.Latest, true);
    return file.statements.flatMap((statement) => {
      if (
        ts.isFunctionDeclaration(statement) &&
        statement.name &&
        statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) &&
        statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)
      ) {
        return [`${relative}#${statement.name.text}`];
      }
      if (
        ts.isVariableStatement(statement) &&
        statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
      ) {
        return statement.declarationList.declarations.flatMap((declaration) => {
          const initializer = declaration.initializer;
          if (
            ts.isIdentifier(declaration.name) &&
            initializer &&
            (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) &&
            initializer.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)
          ) {
            return [`${relative}#${declaration.name.text}`];
          }
          return [];
        });
      }
      return [];
    });
  }).sort();
}

function discoveredInlineServerActions(): string[] {
  const srcRoot = path.resolve(process.cwd(), 'src');
  const sourceFiles = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) return sourceFiles(absolute);
      return /\.tsx?$/.test(entry.name) ? [absolute] : [];
    });
  return sourceFiles(srcRoot).flatMap((absolute) => {
    const source = fs.readFileSync(absolute, 'utf8');
    if (!source.includes('use server')) return [];
    const file = ts.createSourceFile(
      absolute,
      source,
      ts.ScriptTarget.Latest,
      true,
      absolute.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    let count = 0;
    const found: string[] = [];
    const visit = (node: ts.Node) => {
      if (
        (ts.isFunctionDeclaration(node) ||
          ts.isFunctionExpression(node) ||
          ts.isArrowFunction(node) ||
          ts.isMethodDeclaration(node)) &&
        node.body &&
        ts.isBlock(node.body)
      ) {
        const first = node.body.statements[0];
        if (
          first &&
          ts.isExpressionStatement(first) &&
          ts.isStringLiteral(first.expression) &&
          first.expression.text === 'use server'
        ) {
          count += 1;
          const relative = `src/${path.relative(srcRoot, absolute)}`;
          found.push(`${relative}#inline:${count}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    return found;
  }).sort();
}

/**
 * Text of an exported handler, whether it is declared as `export async function
 * NAME(...)` or as `export const NAME = withAuth(async (...) => ...)`. The
 * const form matters because routes wrapped in `withAuth` (lib/api.ts) still
 * have to prove they call the Viewer guard before any side-effect seam; without
 * this branch the caller falls back to the WHOLE file and compares positions
 * across unrelated module-level helpers.
 */
function exportedFunctionBody(source: string, name: string): string {
  const file = ts.createSourceFile('manifest-source.ts', source, ts.ScriptTarget.Latest, true);
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) {
      return statement.getText(file);
    }
    if (
      ts.isVariableStatement(statement) &&
      statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      for (const declaration of statement.declarationList.declarations) {
        if (
          ts.isIdentifier(declaration.name) &&
          declaration.name.text === name &&
          declaration.initializer !== undefined
        ) {
          return statement.getText(file);
        }
      }
    }
  }
  return '';
}

describe('API mutation authorization manifest', () => {
  it('classifies viewing delivery reconciliation as operator-only', () => {
    expect(MUTATION_ROUTE_MANIFEST).toContainEqual({
      method: 'POST',
      path: '/api/admin/viewing-deliveries/[outboxId]',
      source: 'src/app/api/admin/viewing-deliveries/[outboxId]/route.ts',
      policy: {
        viewer: 'allow',
        authority: 'operator',
        reason: 'operator-only viewing delivery reconciliation control plane',
      },
    });
  });

  it('classifies every mutating route, including state-changing GETs, exactly once', () => {
    const classified = MUTATION_ROUTE_MANIFEST
      .map(({ method, path: routePath }) => `${method} ${routePath}`)
      .sort();
    expect(new Set(classified).size).toBe(classified.length);
    expect(classified).toEqual(discoveredMutationRoutes());
  });

  it('documents every Viewer exception', () => {
    for (const entry of MUTATION_ROUTE_MANIFEST) {
      if (entry.policy.viewer === 'allow') {
        expect(entry.policy.reason.trim().length, `${entry.method} ${entry.path}`).toBeGreaterThan(8);
      }
    }
  });

  it.each(MUTATION_ROUTE_MANIFEST.filter((entry) => entry.policy.viewer === 'deny'))(
    '$method $path invokes the centralized Viewer guard before side-effect seams',
    ({ method, source }) => {
      const wholeSource = fs.readFileSync(path.resolve(process.cwd(), source), 'utf8');
      let routeSource = exportedFunctionBody(wholeSource, method) || wholeSource;
      const delegatedHandler = routeSource.match(/return\s+await\s+(\w+)\s*\(/)?.[1];
      if (delegatedHandler) {
        routeSource += `\n${exportedFunctionBody(wholeSource, delegatedHandler)}`;
      }
      const guardIndex = routeSource.search(/authorizeWorkspaceMutation\s*\(|assertNotViewer\s*\(/);
      expect(guardIndex, `${source} is missing the centralized mutation guard`).toBeGreaterThan(-1);

      const sideEffectTokens = [
        /checkRateLimit\s*\(/,
        /getAppAccess\s*\(/,
        /presignUpload\s*\(/,
        /getObjectBuffer\s*\(/,
        /renderOverlayPng\s*\(/,
        /runAgentLoop\s*\(/,
        /\.insert\s*\(/,
        /\.update\s*\(/,
        /\.delete\s*\(/,
        /\.transaction\s*\(/,
        /enqueue[A-Z]\w*\s*\(/,
        /publish[A-Z]\w*\s*\(/,
        /kapsoClient\s*\(/,
      ];
      const firstSideEffect = sideEffectTokens
        .map((token) => routeSource.search(token))
        .filter((index) => index >= 0)
        .sort((a, b) => a - b)[0];
      if (firstSideEffect !== undefined) {
        expect(guardIndex, `${source} guards after a side-effect seam`).toBeLessThan(firstSideEffect);
      }
    },
  );

  it('passes the exact authoritative scope into listing import without reconstruction', () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'src/app/api/listings/import-from-url/route.ts'),
      'utf8',
    );
    const body = exportedFunctionBody(source, 'POST');
    expect(body).toMatch(/const \{ scope \} = await assertNotViewer\(\)/);
    expect(body).toMatch(/importScope = scope/);
    expect(body).not.toContain('resolveWorkspaceScope');
    expect(body).not.toMatch(/role:\s*(?:org|scope)\./);
  });
});

describe('server-action mutation authorization manifest', () => {
  it('classifies every exported async server action exactly once', () => {
    const classified = SERVER_ACTION_MANIFEST
      .map(({ name, source }) => `${source}#${name}`)
      .sort();
    expect(new Set(classified).size).toBe(classified.length);
    expect(classified).toEqual(discoveredServerActions());
  });

  it('documents every Viewer exception', () => {
    for (const entry of SERVER_ACTION_MANIFEST) {
      if (entry.policy.viewer === 'allow') {
        expect(entry.policy.reason.trim().length, `${entry.source}#${entry.name}`).toBeGreaterThan(8);
      }
    }
  });

  it('classifies the interview intake as personal, with the org-scoped seed denied inside it', () => {
    // A blanket deny here is what trapped an invited Viewer: the profile the
    // funnel gate demands is the actor's OWN row, so denying the whole action
    // left them bouncing back to the interview forever.
    for (const name of ['runInterview', 'completeInterview']) {
      const entry = SERVER_ACTION_MANIFEST.find((candidate) => candidate.name === name);
      expect(entry?.policy.viewer, name).toBe('allow');
      expect(entry?.policy.viewer === 'allow' && entry.policy.authority, name).toBe('personal_ui');
    }
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'src/app/[locale]/app/onboarding/interview/_actions.ts'),
      'utf8',
    );
    const body = exportedFunctionBody(source, 'runInterview');
    expect(body).toMatch(/assertNotViewer\s*\(/);
    expect(body).toMatch(/if\s*\(!viewer\)\s*await seedSampleListingSilent/);
    // The `allow` above is a claim about the RUNNING code, and it is only true
    // while the profile write opts out of upsertAgentProfile's own Viewer
    // fence. Drop the opt-in and the manifest starts lying: the action returns
    // `generic`, no agent_profile row lands, and the funnel gate traps the
    // Viewer in this interview again.
    expect(body).toMatch(/allowViewerSelfIntake:\s*true/);
    // completeInterview has no seam of its own — it delegates. Pin that, or the
    // `allow` covers a body nothing is checking.
    expect(exportedFunctionBody(source, 'completeInterview')).toMatch(
      /return\s+runInterview\s*\(/,
    );
  });

  it.each(SERVER_ACTION_MANIFEST.filter((entry) => entry.policy.viewer === 'deny'))(
    '$source#$name contains a Viewer-denial authority seam',
    ({ name, source }) => {
      const wholeSource = fs.readFileSync(path.resolve(process.cwd(), source), 'utf8');
      const actionSource = exportedFunctionBody(wholeSource, name);
      expect(actionSource, `${source}#${name} was not found`).not.toBe('');
      expect(
        actionSource,
        `${source}#${name} has no Viewer-denial authority seam`,
        // `managerOrFail` is the team actions' typed wrapper around
        // requireManager(): same authority call, but ForbiddenError comes back
        // as an ActionResult the UI localizes instead of an unhandled throw.
      ).toMatch(/authorizeWorkspaceMutation\s*\(|assertNotViewer\s*\(|viewerReadOnlyFail\s*\(|requireManager\s*\(|managerOrFail\s*\(|requireListingMutationAccess\s*\(|guardNotViewerOn(?:Create|Listing)\s*\(|generateMarketingPostAction\s*\(/);
    },
  );

  it('classifies inline TS/TSX server actions by authority', () => {
    const classified = INLINE_SERVER_ACTION_MANIFEST
      .map(({ ordinal, source }) => `${source}#inline:${ordinal}`)
      .sort();
    expect(new Set(classified).size).toBe(classified.length);
    expect(classified).toEqual(discoveredInlineServerActions());
  });
});
