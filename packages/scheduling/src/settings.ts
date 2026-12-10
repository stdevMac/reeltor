import { eq } from 'drizzle-orm';
import { db, schedulingSettings, availabilityWindows } from '@reeltor/db';

type Settings = typeof schedulingSettings.$inferSelect;
export interface WindowInput { weekday: number; startMinute: number; endMinute: number; }

export async function getOrCreateSchedulingSettings(userId: string): Promise<Settings> {
  const existing = await db.select().from(schedulingSettings).where(eq(schedulingSettings.userId, userId)).limit(1);
  if (existing[0]) return existing[0];
  const created = await db.insert(schedulingSettings).values({ userId }).onConflictDoNothing().returning();
  if (created[0]) return created[0];
  const row = await db.select().from(schedulingSettings).where(eq(schedulingSettings.userId, userId)).limit(1);
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return row[0]!;
}

export async function getAvailabilityWindows(userId: string) {
  return db.select().from(availabilityWindows).where(eq(availabilityWindows.userId, userId))
    .orderBy(availabilityWindows.weekday, availabilityWindows.startMinute);
}

/** Replace ALL of an agent's windows in one transaction (the editor saves whole). */
export async function setAvailabilityWindows(userId: string, windows: WindowInput[]): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(availabilityWindows).where(eq(availabilityWindows.userId, userId));
    if (windows.length > 0) {
      await tx.insert(availabilityWindows).values(windows.map((w) => ({ userId, ...w })));
    }
  });
}

export async function updateSchedulingSettings(
  userId: string,
  patch: Partial<Omit<Settings, 'userId' | 'createdAt' | 'updatedAt'>>,
): Promise<Settings> {
  await getOrCreateSchedulingSettings(userId);
  const rows = await db.update(schedulingSettings).set({ ...patch, updatedAt: new Date() })
    .where(eq(schedulingSettings.userId, userId)).returning();
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return rows[0]!;
}
