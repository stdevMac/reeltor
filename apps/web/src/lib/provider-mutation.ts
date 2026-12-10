import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import {
  abortKnownProviderFailure,
  acquireWorkspaceMutationLease,
  beginProviderMutation,
  finalizeWorkspaceMutation,
  markProviderOutcomeUnknown,
  type Tx,
  type WorkspaceMutationLease,
  type WorkspaceScope,
  whatsappSessions,
} from '@reeltor/db';

const RESERVED_TTL_MS = 30_000;
const PROVIDER_TTL_MS = 120_000;

export type ProviderFailureDisposition = 'known_failure' | 'outcome_unknown';

export class KnownProviderFailure extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = 'KnownProviderFailure';
  }
}

export function classifyProviderFailure(error: unknown): ProviderFailureDisposition {
  if (error instanceof KnownProviderFailure) return 'known_failure';
  const value = error as { statusCode?: unknown; status?: unknown; message?: unknown };
  const status =
    typeof value?.statusCode === 'number'
      ? value.statusCode
      : typeof value?.status === 'number'
        ? value.status
        : null;
  if (status !== null && status >= 400 && status < 500 && status !== 408) {
    return 'known_failure';
  }
  const message = typeof value?.message === 'string' ? value.message : '';
  if (/\b(?:→|status(?: code)?[:=]?)\s*4\d\d\b/i.test(message) && !/\b408\b/.test(message)) {
    return 'known_failure';
  }
  return 'outcome_unknown';
}

export function deterministicProviderKey(parts: readonly string[]): string {
  return createHash('sha256').update(parts.join('\0')).digest('hex');
}

export async function acquireProviderOperation(input: {
  userId: string;
  kind: string;
  operationKey: string;
}): Promise<WorkspaceMutationLease> {
  return acquireWorkspaceMutationLease(input.userId, {
    kind: input.kind,
    operationKey: input.operationKey,
    reservedTtlMs: RESERVED_TTL_MS,
  });
}

export async function beginProviderOperation(
  lease: WorkspaceMutationLease,
): Promise<void> {
  await beginProviderMutation(lease, { providerTtlMs: PROVIDER_TTL_MS });
}

export async function finalizeProviderOperation<T>(
  lease: WorkspaceMutationLease,
  callback: (tx: Tx, scope: WorkspaceScope) => Promise<T>,
): Promise<T> {
  return finalizeWorkspaceMutation(lease, callback);
}

export async function settleProviderFailure(
  lease: WorkspaceMutationLease,
  error: unknown,
): Promise<ProviderFailureDisposition> {
  const disposition = classifyProviderFailure(error);
  if (disposition === 'known_failure') {
    await abortKnownProviderFailure(lease);
  } else {
    await markProviderOutcomeUnknown(lease);
  }
  return disposition;
}

/**
 * A provider call succeeded but the local finalize could not commit. Only a
 * confirmed cleanup may release the lease; cleanup uncertainty is quarantined.
 */
export async function compensateProviderSuccess(
  lease: WorkspaceMutationLease,
  cleanup: () => Promise<void>,
): Promise<ProviderFailureDisposition> {
  try {
    await cleanup();
    await abortKnownProviderFailure(lease);
    return 'known_failure';
  } catch {
    await markProviderOutcomeUnknown(lease);
    return 'outcome_unknown';
  }
}

export async function persistKapsoCustomer(
  tx: Tx,
  userId: string,
  customerId: string,
): Promise<void> {
  await tx.insert(whatsappSessions).values({
    userId,
    kapsoCustomerId: customerId,
  }).onConflictDoUpdate({
    target: whatsappSessions.userId,
    set: { kapsoCustomerId: customerId, updatedAt: sql`now()` },
  });
}

export async function persistKapsoConnection(
  tx: Tx,
  args: {
    userId: string;
    kapsoCustomerId: string;
    phoneNumberId: string;
    displayPhoneNumber: string;
    webhookSecretEncrypted: string;
    workJid: string;
  },
): Promise<void> {
  await tx.insert(whatsappSessions).values({
    ...args,
    lastConnectedAt: new Date(),
  }).onConflictDoUpdate({
    target: whatsappSessions.userId,
    set: {
      kapsoCustomerId: args.kapsoCustomerId,
      phoneNumberId: args.phoneNumberId,
      displayPhoneNumber: args.displayPhoneNumber,
      webhookSecretEncrypted: args.webhookSecretEncrypted,
      workJid: args.workJid,
      lastConnectedAt: new Date(),
      lastDisconnectReason: null,
      updatedAt: sql`now()`,
    },
  });
}

export async function persistKapsoDisconnect(tx: Tx, userId: string): Promise<void> {
  await tx.insert(whatsappSessions).values({
    userId,
    webhookSecretEncrypted: null,
    lastDisconnectReason: 'manual_disconnect',
  }).onConflictDoUpdate({
    target: whatsappSessions.userId,
    set: {
      webhookSecretEncrypted: null,
      lastDisconnectReason: 'manual_disconnect',
      updatedAt: sql`now()`,
    },
  });
}
