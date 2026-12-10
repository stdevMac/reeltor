import { eq, and, sql } from 'drizzle-orm';
import { db } from '../client';
import {
  users,
  agentProfile,
  listings,
  listingPhotos,
  videos,
  conversations,
  messages,
  leads,
  viewings,
  schedulingSettings,
  availabilityWindows,
} from '../schema';
import type { MarketCatalogue } from './market-catalogue';

const DEMO_AGENT_SLUG = 'reeltor-demo';
const DEMO_TIMEZONE = 'America/Argentina/Buenos_Aires';

function minutesAgo(minutes: number): Date {
  return new Date(Date.now() - minutes * 60_000);
}

/**
 * Compute a 30-minute viewing window strictly inside "today" in the given IANA
 * timezone so dashboard `today.viewings` always renders a realistic entry no
 * matter what hour of day the seed runs.
 */
function todayViewingSlot(timeZone: string): { startAt: Date; endAt: Date } {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(now).map((p) => [p.type, p.value]),
  );
  const y = Number(parts.year);
  const m = Number(parts.month);
  const d = Number(parts.day);
  const h = Number(parts.hour);
  const min = Number(parts.minute);
  const sec = Number(parts.second);

  // Offset between UTC and local wall clock at `now`
  const localAsUtcMs = Date.UTC(y, m - 1, d, h, min, sec);
  const offsetMs = localAsUtcMs - now.getTime();
  const localMidnightUtcMs = Date.UTC(y, m - 1, d, 0, 0, 0) - offsetMs;
  const dayEndUtcMs = localMidnightUtcMs + 24 * 60 * 60_000;

  // Prefer 16:00 local; if past 15:30 local, pick ~45m from now (clamped before
  // 23:15 local), otherwise fall back to 15:00 local so startAt/endAt stay in today.
  const fourPmMs = localMidnightUtcMs + 16 * 60 * 60_000;
  let startMs = fourPmMs;
  if (now.getTime() > fourPmMs - 30 * 60_000) {
    const soonMs = now.getTime() + 45 * 60_000;
    startMs = soonMs + 30 * 60_000 < dayEndUtcMs ? soonMs : localMidnightUtcMs + 15 * 60 * 60_000;
  }
  // Round to nearest 15-minute mark for a clean calendar display
  startMs = Math.round(startMs / (15 * 60_000)) * (15 * 60_000);
  if (startMs < localMidnightUtcMs) startMs = localMidnightUtcMs + 10 * 60 * 60_000;
  if (startMs + 30 * 60_000 >= dayEndUtcMs) startMs = dayEndUtcMs - 60 * 60_000;

  return {
    startAt: new Date(startMs),
    endAt: new Date(startMs + 30 * 60_000),
  };
}

export interface SeedDemoAccountArgs {
  email: string;
  catalogue: MarketCatalogue;
  /** Probe whether an R2 key is reachable; default always-true. */
  assetExists?: (r2Key: string) => Promise<boolean>;
}

export interface SeedDemoAccountResult {
  userId: string;
}

type CatalogueAsset = { listingSlug: string; kind: 'photo' | 'video' | 'avatar'; key: string };

/**
 * Collect every media key the catalogue requires. Seed refuses to replace
 * existing demo rows unless every key passes assetExists.
 */
export function collectCatalogueAssets(catalogue: MarketCatalogue): CatalogueAsset[] {
  const assets: CatalogueAsset[] = [];
  for (const l of catalogue.listings) {
    for (const key of l.photos) {
      assets.push({ listingSlug: l.slug, kind: 'photo', key });
    }
    for (const [lang, key] of Object.entries(l.videosByLang ?? {})) {
      if (!key) continue;
      assets.push({ listingSlug: l.slug, kind: 'video', key: key as string });
      void lang;
    }
  }
  if (catalogue.agent?.avatarR2Key) {
    assets.push({ listingSlug: '*', kind: 'avatar', key: catalogue.agent.avatarR2Key });
  }
  return assets;
}

/**
 * Pre-flight: every catalogue listing must have ≥1 photo and every declared
 * video language, and every key must be reachable.
 */
export async function validateCatalogueAssets(
  catalogue: MarketCatalogue,
  assetExists: (r2Key: string) => Promise<boolean>,
): Promise<void> {
  const missing: CatalogueAsset[] = [];

  for (const l of catalogue.listings) {
    if (!l.photos.length) {
      throw new Error(
        `seedDemoAccount: catalogue listing "${l.slug}" has no photos — refusing to seed empty media`,
      );
    }
    const videoLangs = Object.entries(l.videosByLang ?? {}).filter(([, key]) => Boolean(key));
    if (videoLangs.length === 0) {
      throw new Error(
        `seedDemoAccount: catalogue listing "${l.slug}" has no videosByLang — refusing to seed empty media`,
      );
    }
  }

  for (const asset of collectCatalogueAssets(catalogue)) {
    // Avatar is optional for display (brand logo fallback); do not fail seed on it.
    if (asset.kind === 'avatar') continue;
    if (!(await assetExists(asset.key))) {
      missing.push(asset);
    }
  }

  if (missing.length > 0) {
    const detail = missing
      .map((m) => `${m.listingSlug} ${m.kind}=${m.key}`)
      .join('; ');
    throw new Error(
      `seedDemoAccount: catalogue media incomplete — refusing to replace demo rows. Missing: ${detail}`,
    );
  }
}

/**
 * Idempotently provision the demo account + a market catalogue. Safe to run on
 * every deploy. Demo listings are isSample=false (so the AI answers) and
 * isDemo=true (so they are hidden from public surfaces + lead notifications).
 *
 * Media attachment is atomic: the complete catalogue is validated before any
 * existing demo rows are deleted, and listings/photos/videos are inserted in
 * one transaction so a partial retry cannot leave detached media.
 */
export async function seedDemoAccount(args: SeedDemoAccountArgs): Promise<SeedDemoAccountResult> {
  const assetExists = args.assetExists ?? (async () => true);
  const { catalogue } = args;

  // 0. Refuse to convert a REAL account into the demo. A mis-set
  // DEMO_AGENT_EMAIL pointing at a live agent would otherwise flip is_demo,
  // overwrite their profile, delete their videos, and bind the demo WhatsApp
  // number to them (all of which happened in prod). If an account with this
  // email already exists and is NOT already the demo, fail loudly when it
  // carries real data (any non-demo listing or a personal WhatsApp number).
  const [existingUser] = await db
    .select({ id: users.id, isDemo: users.isDemo })
    .from(users)
    .where(eq(users.email, args.email))
    .limit(1);
  if (existingUser && !existingUser.isDemo) {
    const realRows = await db
      .select({ realListings: sql<number>`count(*)::int` })
      .from(listings)
      .where(and(eq(listings.userId, existingUser.id), eq(listings.isDemo, false)));
    const realListings = realRows[0]?.realListings ?? 0;
    const [profile] = await db
      .select({ personal: agentProfile.personalWhatsappE164 })
      .from(agentProfile)
      .where(eq(agentProfile.userId, existingUser.id))
      .limit(1);
    if (realListings > 0 || profile?.personal) {
      throw new Error(
        `seedDemoAccount: refusing to seed onto existing non-demo account "${args.email}" ` +
          `(realListings=${realListings}, personalWhatsapp=${profile?.personal ? 'set' : 'none'}). ` +
          `Point DEMO_AGENT_EMAIL at a dedicated demo address (e.g. demo@<your-domain>).`,
      );
    }
  }

  // 0b. Validate the full catalogue BEFORE mutating any demo rows.
  await validateCatalogueAssets(catalogue, assetExists);

  // 1. Upsert the demo user (isDemo=true) keyed by email.
  const [user] = await db
    .insert(users)
    .values({ email: args.email, isDemo: true, locale: catalogue.webLocale })
    .onConflictDoUpdate({ target: users.email, set: { isDemo: true, locale: catalogue.webLocale } })
    .returning();
  if (!user) throw new Error('seedDemoAccount: user upsert failed');
  const userId = user.id;

  // 2. Ensure the agent profile (languages so the AI localizes; market AR).
  const a = catalogue.agent ?? {};
  const avatarR2Key = a.avatarR2Key && (await assetExists(a.avatarR2Key)) ? a.avatarR2Key : null;
  const agentFields = {
    slug: DEMO_AGENT_SLUG,
    displayName: 'Realtor Demo',
    languages: ['es', 'en', 'pt'] as string[],
    market: catalogue.market,
    timezone: DEMO_TIMEZONE,
    bio: a.bio ?? null,
    specialty: a.specialty ?? null,
    city: a.city ?? null,
    licenseNumber: a.licenseNumber ?? null,
    areasServed: a.areasServed ?? [],
    businessHours: a.businessHours ?? null,
    instagramHandle: a.instagramHandle ?? null,
    tiktokHandle: a.tiktokHandle ?? null,
    avatarR2Key,
  };
  await db
    .insert(agentProfile)
    .values({
      userId,
      ...agentFields,
      // personalWhatsappE164 intentionally left null: demo escalations are
      // narrated by DemoConversationPolicy and never notify a real person.
    })
    .onConflictDoUpdate({
      target: agentProfile.userId,
      set: agentFields,
    });

  // 3. Scheduling settings + availability windows (so acceptsViewings works).
  await db
    .insert(schedulingSettings)
    .values({ userId, bookingsEnabledDefault: true })
    .onConflictDoUpdate({
      target: schedulingSettings.userId,
      set: { bookingsEnabledDefault: true },
    });
  await db.delete(availabilityWindows).where(eq(availabilityWindows.userId, userId));
  if (catalogue.availability.length) {
    await db.insert(availabilityWindows).values(
      catalogue.availability.map((w) => ({
        userId,
        weekday: w.weekday,
        startMinute: w.startMinute,
        endMinute: w.endMinute,
      })),
    );
  }

  // 4. Replace the demo listing set + sample buyer activity atomically
  // (delete + re-insert listings, photos, locale videos, conversations, hot
  // leads, and today's viewing in one transaction).
  await db.transaction(async (tx) => {
    await tx.delete(viewings).where(eq(viewings.userId, userId));
    await tx.delete(leads).where(eq(leads.userId, userId));
    await tx.delete(conversations).where(eq(conversations.userId, userId));
    await tx.delete(videos).where(eq(videos.userId, userId));
    await tx.delete(listings).where(and(eq(listings.userId, userId), eq(listings.isDemo, true)));

    const insertedListings: Array<{ id: string; slug: string }> = [];

    for (const l of catalogue.listings) {
      // Seed the catalogue default locale into the DB (AI/chat baseline).
      // Public pages overlay request-locale copy from the catalogue at read time.
      const seedCopy = l.copy[catalogue.webLocale];
      const [inserted] = await tx
        .insert(listings)
        .values({
          userId,
          slug: l.slug,
          publicSlug: l.slug,
          status: l.status,
          isSample: false,
          isDemo: true,
          isPublished: true,
          publishedAt: new Date(),
          addressFull: seedCopy.addressFull,
          addressPublicPart: seedCopy.addressPublicPart,
          neighborhood: seedCopy.neighborhood,
          priceCents: l.priceCents,
          currency: l.currency,
          operationType: l.operationType,
          market: catalogue.market,
          propertyType: l.propertyType,
          beds: l.beds,
          baths: l.baths,
          m2: l.m2,
          amenities: seedCopy.amenities,
          descriptionLong: seedCopy.descriptionLong,
          acceptsViewings: l.acceptsViewings,
          rentalRequirements: l.rentalRequirements ?? null,
        })
        .returning();
      if (!inserted) {
        throw new Error(`seedDemoAccount: failed to insert listing "${l.slug}"`);
      }
      insertedListings.push({ id: inserted.id, slug: l.slug });

      // Photos — all keys pre-validated; attach every catalogue photo.
      if (l.photos.length) {
        await tx.insert(listingPhotos).values(
          l.photos.map((key, orderIndex) => ({
            listingId: inserted.id,
            orderIndex,
            r2Key: key,
            isPublic: true,
          })),
        );
      }

      // Locale videos — all keys pre-validated; attach every declared language.
      for (const [lang, key] of Object.entries(l.videosByLang ?? {})) {
        if (!key) continue;
        await tx.insert(videos).values({
          userId,
          listingId: inserted.id,
          language: lang,
          status: 'ready',
          inputType: 'url',
          outputMasterR2Key: key,
          listingMeta: { demo: true, listingId: inserted.id },
          completedAt: new Date(),
        });
      }
    }

    // 5. Seed realistic active dashboard KPIs (2 hot leads, 1 thread awaiting
    // agent reply, 1 confirmed viewing today) so a freshly seeded --demo
    // dashboard demonstrates the full platform immediately.
    const primaryListing = insertedListings[0];
    const secondaryListing = insertedListings[1] ?? primaryListing;
    if (primaryListing && secondaryListing) {
      const [awaitingConv] = await tx
        .insert(conversations)
        .values({
          userId,
          listingId: primaryListing.id,
          buyerJid: 'web:demo_buyer_lucia',
          buyerName: 'Lucía Fernández',
          buyerLocale: catalogue.webLocale,
          channel: 'web',
          pendingContact: false,
          mode: 'awaiting_agent',
          isDemo: true,
          lastMessageAt: minutesAgo(22),
          lastEscalatedAt: minutesAgo(20),
        })
        .returning();

      if (awaitingConv) {
        await tx.insert(messages).values([
          {
            conversationId: awaitingConv.id,
            direction: 'in',
            senderJid: 'web:demo_buyer_lucia',
            bodyText:
              'Hola! Me encantó la propiedad. ¿Aceptan crédito hipotecario o pago contado con ajuste?',
            createdAt: minutesAgo(32),
          },
          {
            conversationId: awaitingConv.id,
            direction: 'out',
            senderJid: null,
            bodyText:
              '¡Hola Lucía! Gracias por escribir. La propiedad está lista para escriturar y ya derivé tu consulta al asesor para confirmar condiciones de financiación y oferta.',
            aiMeta: { source: 'ai_assist', model: 'demo' },
            createdAt: minutesAgo(31),
          },
          {
            conversationId: awaitingConv.id,
            direction: 'in',
            senderJid: 'web:demo_buyer_lucia',
            bodyText:
              'Genial, ya tenemos pre-aprobación bancaria y nos gustaría coordinar visita esta semana.',
            createdAt: minutesAgo(22),
          },
        ]);

        await tx.insert(leads).values({
          userId,
          conversationId: awaitingConv.id,
          listingId: primaryListing.id,
          buyerJid: 'web:demo_buyer_lucia',
          state: 'qualified',
          stage: 'contacted',
          preferences: {
            budgetMaxUsd: 350000,
            neighborhoods: ['Palermo', 'Recoleta'],
            financing: 'mortgage_preapproved',
            timeline: '30_days',
            source: 'web_chat',
            notes: 'Pre-aprobación bancaria lista; quiere confirmar condiciones de pago y visitar.',
          },
          lastUpdatedAt: minutesAgo(22),
          lastMessageAt: minutesAgo(22),
        });
      }

      const [bookedConv] = await tx
        .insert(conversations)
        .values({
          userId,
          listingId: secondaryListing.id,
          buyerJid: 'web:demo_buyer_martin',
          buyerName: 'Martín Álvarez',
          buyerLocale: catalogue.webLocale,
          channel: 'web',
          pendingContact: false,
          mode: 'auto',
          isDemo: true,
          lastMessageAt: minutesAgo(65),
        })
        .returning();

      if (bookedConv) {
        await tx.insert(messages).values([
          {
            conversationId: bookedConv.id,
            direction: 'in',
            senderJid: 'web:demo_buyer_martin',
            bodyText:
              'Buenas! ¿Sigue disponible para visitar hoy? Busco algo luminoso con balcón.',
            createdAt: minutesAgo(78),
          },
          {
            conversationId: bookedConv.id,
            direction: 'out',
            senderJid: null,
            bodyText:
              '¡Hola Martín! Sí, sigue disponible y tiene excelente luz natural. Tengo un horario libre hoy para visitarla; ¿querés que te lo reserve?',
            aiMeta: { source: 'ai_assist', model: 'demo' },
            createdAt: minutesAgo(77),
          },
          {
            conversationId: bookedConv.id,
            direction: 'in',
            senderJid: 'web:demo_buyer_martin',
            bodyText: 'Sí por favor, reservame ese horario de hoy.',
            createdAt: minutesAgo(66),
          },
          {
            conversationId: bookedConv.id,
            direction: 'out',
            senderJid: null,
            bodyText:
              '¡Listo Martín! Quedó confirmada tu visita para hoy. Te enviamos la dirección exacta antes de salir.',
            aiMeta: { source: 'ai_assist', model: 'demo' },
            createdAt: minutesAgo(65),
          },
        ]);

        await tx.insert(leads).values({
          userId,
          conversationId: bookedConv.id,
          listingId: secondaryListing.id,
          buyerJid: 'web:demo_buyer_martin',
          state: 'qualified',
          stage: 'viewing_scheduled',
          preferences: {
            budgetMaxUsd: 260000,
            neighborhoods: ['Belgrano', 'Palermo'],
            timeline: 'immediate',
            source: 'web_chat',
            notes: 'Visita confirmada para hoy desde el chat de la propiedad.',
          },
          lastUpdatedAt: minutesAgo(65),
          lastMessageAt: minutesAgo(65),
        });

        const { startAt, endAt } = todayViewingSlot(DEMO_TIMEZONE);
        await tx.insert(viewings).values({
          userId,
          listingId: secondaryListing.id,
          conversationId: bookedConv.id,
          buyerJid: 'web:demo_buyer_martin',
          buyerName: 'Martín Álvarez',
          startAt,
          endAt,
          status: 'confirmed',
          source: 'public_page',
          decidedAt: minutesAgo(65),
          notes: 'Confirmada por el asistente de chat web',
        });
      }
    }
  });

  return { userId };
}
