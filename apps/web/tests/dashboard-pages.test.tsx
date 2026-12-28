// The server pages rendered against the real database and message catalogs.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { renderToString } from 'react-dom/server';
import messages from '@reeltor/i18n/messages/en.json' with { type: 'json' };
import {
  agentProfile,
  conversations,
  createOrganization,
  db,
  leads,
  listings,
  orgMembers,
  organizations,
  reassignLead,
  users,
  videos,
  viewings,
  type User,
} from '@reeltor/db';

let currentUser: User;
vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => currentUser,
  ensureUserCached: async () => currentUser,
  UnauthenticatedError: class UnauthenticatedError extends Error {},
}));
vi.mock('next-intl/server', () => ({
  setRequestLocale: () => {},
  getTranslations: async ({ namespace }: { namespace: string }) =>
    createTranslator({ locale: 'en', messages, namespace: namespace as never }),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not found');
  },
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/en/app',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@reeltor/storage-notify/r2', () => ({ publicDownload: async () => null }));

import LeadsPage from '../src/app/[locale]/app/leads/page';
import LeadPage from '../src/app/[locale]/app/leads/[id]/page';
import ConversationPage from '../src/app/[locale]/app/inbox/[id]/page';

const tag = () => Math.random().toString(36).slice(2);
const userIds: string[] = [];
const orgIds: string[] = [];

async function seedUser(): Promise<User> {
  const [user] = await db
    .insert(users)
    .values({ email: `pages-${tag()}@test.local`, locale: 'en' })
    .returning();
  userIds.push(user!.id);
  await db
    .insert(agentProfile)
    .values({ userId: user!.id, slug: `pages-${tag()}`, displayName: 'Agent' });
  return user!;
}

afterEach(async () => {
  await db.update(users).set({ activeOrgId: null }).where(inArray(users.id, userIds));
  await db.delete(viewings).where(inArray(viewings.userId, userIds));
  await db.delete(videos).where(inArray(videos.userId, userIds));
  await db.delete(leads).where(inArray(leads.userId, userIds));
  await db.delete(conversations).where(inArray(conversations.userId, userIds));
  await db.delete(listings).where(inArray(listings.userId, userIds));
  await db.delete(orgMembers).where(inArray(orgMembers.userId, userIds));
  if (orgIds.length) await db.delete(organizations).where(inArray(organizations.id, orgIds));
  await db.delete(users).where(inArray(users.id, userIds));
  userIds.length = 0;
  orgIds.length = 0;
});

const html = (page: React.ReactNode) =>
  renderToString(
    <NextIntlClientProvider locale="en" messages={messages}>
      {page}
    </NextIntlClientProvider>,
  );

async function leadsHtml(sp: { dormant?: string } = {}) {
  return html(
    await LeadsPage({
      params: Promise.resolve({ locale: 'en' }),
      searchParams: Promise.resolve(sp),
    }),
  );
}

async function threadHtml(id: string) {
  return html(
    await ConversationPage({
      params: Promise.resolve({ locale: 'en', id }),
      searchParams: Promise.resolve({}),
    }),
  );
}

describe('leads page with nothing to list', () => {
  it('points at the sleeping leads instead of the first-run steps', async () => {
    currentUser = await seedUser();
    expect(await leadsHtml()).toContain('data-testid="onboarding-empty"');

    await db.insert(leads).values({
      userId: currentUser.id,
      buyerJid: '5491122223333@s.whatsapp.net',
      state: 'soft',
      dormantAt: new Date(),
    });
    const page = await leadsHtml();
    expect(page).not.toContain('data-testid="onboarding-empty"');
    expect(page).toContain(messages.leads.allSleeping.title);
    expect(page).toContain('/en/app/leads?dormant=1');
    expect(await leadsHtml({ dormant: '1' })).toContain('+5491122223333');
  });
});

describe('conversation page', () => {
  async function seedTeamThread() {
    const [manager, agent] = [await seedUser(), await seedUser()];
    const { org } = await createOrganization({ ownerUserId: manager.id, name: `T ${tag()}` });
    orgIds.push(org.id);
    await db.insert(orgMembers).values({ orgId: org.id, userId: agent.id, role: 'agent' });
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(inArray(users.id, [manager.id, agent.id]));
    const [listing] = await db
      .insert(listings)
      .values({
        userId: agent.id,
        orgId: org.id,
        slug: `l-${tag()}`,
        status: 'active',
        title: 'Corner flat',
        addressFull: 'Secret Street 123, 4B',
        neighborhood: 'Palermo',
      })
      .returning();
    await db.insert(videos).values({
      userId: agent.id,
      orgId: org.id,
      listingId: listing!.id,
      status: 'ready',
      inputType: 'upload',
      publicSlug: `v-${tag()}`,
    });
    const [thread] = await db
      .insert(conversations)
      .values({
        userId: agent.id,
        orgId: org.id,
        listingId: listing!.id,
        buyerJid: '5491122223333@s.whatsapp.net',
        buyerName: 'Ana',
        mode: 'auto',
      })
      .returning();
    const asUser = async (id: string) => {
      const [row] = await db.select().from(users).where(eq(users.id, id));
      currentUser = row!;
    };
    return { manager, agent, listing: listing!, thread: thread!, asUser };
  }

  it("shows a manager a teammate's thread without controls that would fail", async () => {
    const { manager, agent, listing, thread, asUser } = await seedTeamThread();

    await asUser(agent.id);
    const own = await threadHtml(thread.id);
    expect(own).toContain('Pause automatic replies');
    expect(own).toContain('Connect WhatsApp');
    expect(own).toContain(`/en/app/listings/${listing.id}`);

    await asUser(manager.id);
    const other = await threadHtml(thread.id);
    expect(other).toContain('Ana');
    expect(other).not.toContain('Pause automatic replies');
    expect(other).not.toContain('Connect WhatsApp');
    expect(other).toContain(`/en/app/listings/company/${listing.id}`);
    expect(other).not.toContain(`/en/app/listings/${listing.id}`);
  });

  it('leaves the visit with its agent when the lead goes to a teammate', async () => {
    const { manager, agent, listing, thread, asUser } = await seedTeamThread();
    const other = await seedUser();
    const orgId = thread.orgId!;
    await db.insert(orgMembers).values({ orgId, userId: other.id, role: 'agent' });
    await db.update(users).set({ activeOrgId: orgId }).where(eq(users.id, other.id));
    await db.update(users).set({ name: 'Caro Díaz' }).where(eq(users.id, agent.id));
    const [lead] = await db
      .insert(leads)
      .values({
        userId: agent.id,
        orgId,
        conversationId: thread.id,
        buyerJid: thread.buyerJid,
        state: 'soft',
      })
      .returning();
    const startAt = new Date(Date.now() + 86_400_000);
    await db.insert(viewings).values({
      userId: agent.id,
      orgId,
      listingId: listing.id,
      conversationId: thread.id,
      startAt,
      endAt: new Date(startAt.getTime() + 1_800_000),
      source: 'public_page',
    });
    const leadHtml = async () =>
      html(await LeadPage({ params: Promise.resolve({ locale: 'en', id: lead!.id }) }));

    await asUser(agent.id);
    expect(await threadHtml(thread.id)).toContain('>Approve<');
    expect(await leadHtml()).toContain(`/en/app/listings/${listing.id}`);

    await reassignLead({ orgId, leadId: lead!.id, toUserId: other.id });
    await asUser(other.id);
    const page = await threadHtml(thread.id);
    expect(page).toContain('Viewing request');
    expect(page).not.toContain('>Approve<');
    expect(page).toContain('This visit is on Caro Díaz');
    expect(page).toContain('Corner flat');
    expect(page).toContain('No video yet');
    expect(page).not.toContain('/app/listings/');
    // An agent cannot open a teammate's listing, so its name is not a link.
    const theirs = await leadHtml();
    expect(theirs).toContain('Corner flat');
    expect(theirs).not.toContain(`/app/listings/company/${listing.id}`);

    await asUser(manager.id);
    expect(await leadHtml()).toContain(`/en/app/listings/company/${listing.id}`);

    // The visit's own agent may see the thread as a manager, and still decides.
    await db.update(orgMembers).set({ role: 'manager' }).where(eq(orgMembers.userId, agent.id));
    await asUser(agent.id);
    const seen = await threadHtml(thread.id);
    expect(seen).toContain('>Approve<');
    expect(seen).not.toContain('Pause automatic replies');
    await db.update(orgMembers).set({ role: 'agent' }).where(eq(orgMembers.userId, agent.id));
  });

  it('never puts the private address in the text shared with the buyer', async () => {
    const { agent, listing, thread, asUser } = await seedTeamThread();
    await asUser(agent.id);
    const shared = async () =>
      [...(await threadHtml(thread.id)).matchAll(/https:\/\/wa\.me\/[^"]+/g)].map((m) =>
        decodeURIComponent(m[0]),
      );
    const setPublished = (isPublished: boolean) =>
      db.update(listings).set({ isPublished }).where(eq(listings.id, listing.id));
    // The video page is closed while the listing is not published.
    await setPublished(false);
    expect((await shared()).join()).not.toContain('/v/');
    await setPublished(true);
    const share = await shared();
    expect(share.length).toBeGreaterThan(0);
    expect(share.join()).not.toContain('Secret Street');
    expect(share.join()).not.toContain('Corner flat');
  });
});
