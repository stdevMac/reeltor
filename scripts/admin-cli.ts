#!/usr/bin/env tsx

async function loadDotenvIfAvailable(): Promise<void> {
  try {
    await import('dotenv/config');
  } catch {
    // Optional: production containers (e.g. reeltor-worker) supply env vars
    // directly without bundling dotenv at the repo root.
  }
}

interface ParsedArgs {
  command: string;
  flags: Record<string, string | boolean>;
}

export function parseAdminCliArgs(argv: string[]): ParsedArgs {
  const [command = '', ...rest] = argv;
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]!;
    if (!token.startsWith('--')) continue;
    const eqIdx = token.indexOf('=');
    if (eqIdx !== -1) {
      flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      continue;
    }
    const key = token.slice(2);
    const next = rest[i + 1];
    if (next && !next.startsWith('--')) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = true;
    }
  }
  return { command, flags };
}

async function readPasswordFromStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

function usage(): string {
  return [
    'Usage: tsx scripts/admin-cli.ts <command> [options]',
    '',
    'Commands:',
    '  create          --email <email> [--name <name>] [--role admin|member] --password-stdin',
    '  reset-password  --email <email> --password-stdin',
    '  invite          [--email <email>] [--role member|admin] [--expires-hours <n>]',
    '  bootstrap       Create initial admin from ADMIN_EMAIL + ADMIN_PASSWORD env vars',
  ].join('\n');
}

function stringFlag(
  flags: Record<string, string | boolean>,
  name: string,
): string | undefined {
  const v = flags[name];
  return typeof v === 'string' ? v : undefined;
}

export async function runAdminCli(argv: string[]): Promise<void> {
  await loadDotenvIfAvailable();
  const { command, flags } = parseAdminCliArgs(argv);

  if (!command || command === 'help' || command === '--help' || flags.help) {
    console.log(usage());
    return;
  }

  const {
    bootstrapFirstAdmin,
    createPasswordUser,
    createRegistrationInvite,
    resetUserPassword,
  } = await import('../packages/db/src/admin-bootstrap');

  switch (command) {
    case 'create': {
      const email = stringFlag(flags, 'email');
      const name = stringFlag(flags, 'name');
      const roleRaw = stringFlag(flags, 'role') ?? 'admin';
      if (!email) {
        throw new Error('create requires --email <email>');
      }
      if (roleRaw !== 'admin' && roleRaw !== 'member') {
        throw new Error(`Invalid --role "${roleRaw}" (expected admin or member)`);
      }
      if (!flags['password-stdin']) {
        throw new Error('create requires --password-stdin (pipe password on stdin)');
      }
      const password = await readPasswordFromStdin();
      const user = await createPasswordUser({
        email,
        password,
        name,
        role: roleRaw,
      });
      console.log(
        JSON.stringify({
          ok: true,
          action: 'create',
          userId: user.id,
          email: user.email,
          role: user.role,
        }),
      );
      return;
    }

    case 'reset-password': {
      const email = stringFlag(flags, 'email');
      if (!email) {
        throw new Error('reset-password requires --email <email>');
      }
      if (!flags['password-stdin']) {
        throw new Error('reset-password requires --password-stdin (pipe password on stdin)');
      }
      const password = await readPasswordFromStdin();
      const result = await resetUserPassword({ email, password });
      console.log(
        JSON.stringify({
          ok: true,
          action: 'reset-password',
          userId: result.userId,
          email: result.email,
          sessionVersion: result.sessionVersion,
        }),
      );
      return;
    }

    case 'invite': {
      const email = stringFlag(flags, 'email');
      const roleRaw = stringFlag(flags, 'role') ?? 'member';
      const expiresRaw = stringFlag(flags, 'expires-hours');
      if (roleRaw !== 'admin' && roleRaw !== 'member') {
        throw new Error(`Invalid --role "${roleRaw}" (expected member or admin)`);
      }
      const expiresInHours = expiresRaw ? Number(expiresRaw) : undefined;
      if (expiresInHours !== undefined && (!Number.isFinite(expiresInHours) || expiresInHours < 1)) {
        throw new Error(`Invalid --expires-hours "${expiresRaw}"`);
      }
      const invite = await createRegistrationInvite({
        email: email ?? null,
        role: roleRaw,
        expiresInHours,
      });
      console.log(
        JSON.stringify({
          ok: true,
          action: 'invite',
          id: invite.id,
          code: invite.code,
          email: invite.email,
          role: invite.role,
          expiresAt: invite.expiresAt?.toISOString() ?? null,
        }),
      );
      return;
    }

    case 'bootstrap': {
      const result = await bootstrapFirstAdmin();
      console.log(JSON.stringify({ ok: true, action: 'bootstrap', ...result }));
      return;
    }

    default:
      throw new Error(`Unknown command: "${command}"\n\n${usage()}`);
  }
}

async function closePool() {
  const client = (globalThis as { __reeltorPgClient__?: { end(opts?: { timeout?: number }): Promise<void> } })
    .__reeltorPgClient__;
  if (client) {
    await client.end({ timeout: 5 });
  }
}

const isMain =
  process.argv[1]?.endsWith('admin-cli.ts') ||
  process.argv[1]?.endsWith('admin-cli.js');

if (isMain) {
  runAdminCli(process.argv.slice(2))
    .then(async () => {
      await closePool();
    })
    .catch(async (err) => {
      console.error(err instanceof Error ? err.message : String(err));
      await closePool();
      process.exit(1);
    });
}
