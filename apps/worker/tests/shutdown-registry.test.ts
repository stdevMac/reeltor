import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const INDEX_PATH = fileURLToPath(new URL('../src/index.ts', import.meta.url));
const source = readFileSync(INDEX_PATH, 'utf8');
const sourceFile = ts.createSourceFile(
  INDEX_PATH,
  source,
  ts.ScriptTarget.ESNext,
  true,
);

type Kind = 'Worker' | 'Queue';
type Site = {
  kind: Kind;
  name: string;
  line: number;
  wrappedBy: string | null;
};

const TRACKER: Record<Kind, string> = {
  Worker: 'trackWorker',
  Queue: 'trackQueue',
};

function collectSites(): Site[] {
  const sites: Site[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      (node.expression.text === 'Worker' || node.expression.text === 'Queue')
    ) {
      const kind = node.expression.text as Kind;
      const parent = node.parent;
      const wrappedBy =
        parent &&
        ts.isCallExpression(parent) &&
        ts.isIdentifier(parent.expression)
          ? parent.expression.text
          : null;
      let cursor: ts.Node | undefined = node;
      while (cursor && !ts.isVariableDeclaration(cursor))
        cursor = cursor.parent;
      const name =
        cursor &&
        ts.isVariableDeclaration(cursor) &&
        ts.isIdentifier(cursor.name)
          ? cursor.name.text
          : '<anonymous>';
      sites.push({
        kind,
        name,
        line:
          sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1,
        wrappedBy,
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return sites;
}

function topLevelFunctions(): Map<string, ts.FunctionDeclaration> {
  const fns = new Map<string, ts.FunctionDeclaration>();
  for (const statement of sourceFile.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      fns.set(statement.name.text, statement);
    }
  }
  return fns;
}

function calleeNames(node: ts.Node): Set<string> {
  const names = new Set<string>();
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      names.add(n.expression.text);
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return names;
}

function shutdownSource(): string {
  const fns = topLevelFunctions();
  const shutdown = fns.get('shutdown');
  if (!shutdown) throw new Error('no shutdown() function in src/index.ts');
  const parts = [shutdown.getText(sourceFile)];
  for (const callee of calleeNames(shutdown)) {
    const helper = fns.get(callee);
    if (helper && callee !== 'shutdown') parts.push(helper.getText(sourceFile));
  }
  return parts.join('\n');
}

const sites = collectSites();

describe('3-queue BullMQ client shutdown registry', () => {
  it('consolidates worker to exactly 3 Queues and 3 Workers', () => {
    const queues = sites.filter((s) => s.kind === 'Queue');
    const workers = sites.filter((s) => s.kind === 'Worker');
    expect(queues.map((q) => q.name).sort()).toEqual([
      'importsQueue',
      'mediaQueue',
      'notificationsQueue',
    ]);
    expect(workers.map((w) => w.name).sort()).toEqual([
      'importsWorker',
      'mediaWorker',
      'notificationsWorker',
    ]);
  });

  it('registers every constructed Worker and Queue for close', () => {
    const unregistered = sites
      .filter((s) => s.wrappedBy !== TRACKER[s.kind])
      .map((s) => `${s.name} (${s.kind}, src/index.ts:${s.line})`);
    expect(unregistered).toEqual([]);
  });
});

describe('shutdown()', () => {
  const body = shutdownSource();

  it('stops messaging module, outbox publisher, and closes tracked clients safely', () => {
    expect(body).toContain('messaging.stop()');
    expect(body).toContain('trackedWorkers');
    expect(body).toContain('trackedQueues');
    expect(body).toContain('Promise.allSettled');
    expect(body).not.toMatch(/Promise\.all\(/);
    expect(body).toMatch(/if\s*\(\s*shuttingDown\s*\)/);
    expect(body).toContain('process.exit(1)');
    expect(body).toContain('process.exit(0)');
  });
});
