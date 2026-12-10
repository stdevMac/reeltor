import postgres from 'postgres';

function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  return url;
}

function viewingRecoveryFenceKey(messageId: string): string {
  return `wa-delivery-recovery:viewing:${messageId}`;
}

/**
 * Hold reminder authority on a dedicated database session. Cancellation uses
 * the same viewing row lock, so whichever operation owns it first determines
 * whether the reminder may cross the provider boundary. The primary Drizzle
 * pool remains available to the nested buyer-delivery transactions.
 */
export async function withViewingReminderAuthority<T>(
  input: {
    viewingId: string;
    userId: string;
    startAt: Date;
  },
  work: () => Promise<T>,
): Promise<{ authorized: false } | { authorized: true; value: T }> {
  const connection = postgres(databaseUrl(), { max: 1 });
  try {
    return await connection.begin(async (tx) => {
      const rows = await tx<{ id: string }[]>`
        SELECT id
        FROM viewings
        WHERE id = ${input.viewingId}::uuid
          AND user_id = ${input.userId}::uuid
          AND status = 'confirmed'
          AND start_at = ${input.startAt}
        FOR UPDATE
        LIMIT 1
      `;
      if (!rows[0]) return { authorized: false as const };
      return { authorized: true as const, value: await work() };
    });
  } finally {
    await connection.end({ timeout: 5 });
  }
}

/**
 * Fence one live buyer provider operation from recovery/operator settlement.
 * Recovery uses the matching transaction advisory key and skips or waits for
 * this dedicated session without consuming the primary application pool.
 */
export async function withViewingBuyerProviderLivenessFence<T>(
  messageId: string,
  work: () => Promise<T>,
): Promise<T> {
  const connection = postgres(databaseUrl(), { max: 1 });
  const key = viewingRecoveryFenceKey(messageId);
  try {
    await connection`SELECT pg_advisory_lock(hashtextextended(${key}, 0))`;
    return await work();
  } finally {
    try {
      await connection`SELECT pg_advisory_unlock(hashtextextended(${key}, 0))`;
    } finally {
      await connection.end({ timeout: 5 });
    }
  }
}
