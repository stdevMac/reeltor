import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/client';
import {
  organizations,
  orgInvitations,
  orgMembers,
  users,
} from '../src/schema';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(here, '..', 'migrations');
const MIGRATION = '0001_init.sql';

/** C1 controls that app validation rejects (U+0080–U+009F). */
const C1_NEL = '\u0085'; // NEXT LINE
const C1_APC = '\u009F'; // APPLICATION PROGRAM COMMAND
const UNICODE_EDGE_SPACES = [
  '\u00A0',
  '\u1680',
  '\u2000',
  '\u2001',
  '\u2002',
  '\u2003',
  '\u2004',
  '\u2005',
  '\u2006',
  '\u2007',
  '\u2008',
  '\u2009',
  '\u200A',
  '\u2028',
  '\u2029',
  '\u202F',
  '\u205F',
  '\u3000',
];

async function wipe(): Promise<void> {
  await db.delete(orgInvitations);
  await db.delete(orgMembers);
  await db.update(users).set({ activeOrgId: null });
  await db.delete(organizations);
  await db.delete(users);
}

function migrationSql(): string {
  return readFileSync(path.join(MIGRATIONS_DIR, MIGRATION), 'utf8');
}

/** Extract section 6 (display-name validation function + idempotent CHECKs) from genesis migration. */
function displayNameSectionSql(): string {
  const full = migrationSql();
  const start = full.indexOf('CREATE OR REPLACE FUNCTION public.org_display_name_chars_valid');
  const end = full.indexOf('-- 7. Video legacy_attempt_token immutability');
  if (start < 0 || end < 0) throw new Error('0001_init.sql missing display-name section');
  return full.slice(start, end);
}

/** Apply the display-name function + CHECK constraints idempotently. */
async function ensureConstraints(): Promise<void> {
  await db.execute(sql.raw(displayNameSectionSql()));
}

async function dropConstraints(): Promise<void> {
  await db.execute(sql.raw(`
ALTER TABLE public.organizations
  DROP CONSTRAINT IF EXISTS organizations_name_display_check,
  DROP CONSTRAINT IF EXISTS organizations_brand_name_display_check;
ALTER TABLE public.users
  DROP CONSTRAINT IF EXISTS users_brand_name_display_check;
`));
}

async function seedOwnerOrg(name = 'Ok Co'): Promise<{
  ownerId: string;
  orgId: string;
}> {
  const [owner] = await db
    .insert(users)
    .values({ email: `${Math.random().toString(36).slice(2)}@test.local` })
    .returning();
  if (!owner) throw new Error('seed failed');
  const [org] = await db
    .insert(organizations)
    .values({
      name,
      slug: `ok-${Math.random().toString(36).slice(2, 8)}`,
      ownerUserId: owner.id,
    })
    .returning();
  if (!org) throw new Error('org seed failed');
  return { ownerId: owner.id, orgId: org.id };
}

describe('genesis migration 0001_init.sql display-name checks (static)', () => {
  it('encodes org_display_name_chars_valid and all three CHECK constraints', () => {
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    expect(files).toContain(MIGRATION);
    const sqlText = displayNameSectionSql();
    expect(sqlText).toMatch(/organizations_name_display_check/);
    expect(sqlText).toMatch(/organizations_brand_name_display_check/);
    expect(sqlText).toMatch(/users_brand_name_display_check/);
    expect(sqlText).toMatch(/org_display_name_chars_valid/);
    expect(sqlText).toMatch(/char_length/);
    expect(sqlText).toMatch(/format_ranges/);
    expect(sqlText).toMatch(/variation_selector_ranges/);
    expect(sqlText).toMatch(/extended_pictographic_ranges/);
    expect(sqlText).toMatch(/arabic_letter_ranges/);
    expect(sqlText).toMatch(/arabic_mark_ranges/);
    // Joiners are accepted only in their Unicode-defined contexts.
    expect(sqlText).toMatch(/ZWJ/);
    expect(sqlText).toMatch(/ZWNJ/);
    expect(sqlText).toMatch(/cp BETWEEN 127 AND 159/);
    expect(sqlText).toMatch(/ascii\(chars\[1\]\) <@ whitespace_ranges/);
    expect(sqlText).toMatch(
      /ascii\(chars\[char_count\]\) <@ whitespace_ranges/,
    );
    expect(sqlText).toMatch(/ALTER TABLE public\.organizations/);
    expect(sqlText).toMatch(/ALTER TABLE public\.users/);
  });
});

describe('org display-name CHECK constraints (direct write rejection)', () => {
  beforeAll(async () => {
    await wipe();
    await ensureConstraints();
  });

  afterAll(async () => {
    await ensureConstraints();
  });

  beforeEach(wipe);

  it('rejects direct insert/update of oversize / untrimmed / format-spoof names', async () => {
    const { ownerId, orgId } = await seedOwnerOrg();

    await expect(
      db
        .update(organizations)
        .set({ name: 'A'.repeat(81) })
        .where(eq(organizations.id, orgId)),
    ).rejects.toThrow();

    await expect(
      db
        .update(organizations)
        .set({ name: ' Ab' })
        .where(eq(organizations.id, orgId)),
    ).rejects.toThrow();

    await expect(
      db
        .update(organizations)
        .set({ name: 'A\u200BB' })
        .where(eq(organizations.id, orgId)),
    ).rejects.toThrow();

    await expect(
      db
        .update(organizations)
        .set({ brandName: 'X' })
        .where(eq(organizations.id, orgId)),
    ).rejects.toThrow();

    await expect(
      db
        .update(organizations)
        .set({ brandName: 'A\u00ADB' })
        .where(eq(organizations.id, orgId)),
    ).rejects.toThrow();

    await expect(
      db
        .update(users)
        .set({ brandName: 'B'.repeat(81) })
        .where(eq(users.id, ownerId)),
    ).rejects.toThrow();

    await expect(
      db
        .update(users)
        .set({ brandName: 'A\u202EB' })
        .where(eq(users.id, ownerId)),
    ).rejects.toThrow();

    // Family emoji with ZWJ is accepted (narrow exception).
    const family = '👨‍👩‍👧';
    await db
      .update(organizations)
      .set({ brandName: family })
      .where(eq(organizations.id, orgId));
    await db
      .update(users)
      .set({ brandName: family })
      .where(eq(users.id, ownerId));
    const [orgRow] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, orgId));
    const [userRow] = await db
      .select()
      .from(users)
      .where(eq(users.id, ownerId));
    expect(orgRow?.brandName).toBe(family);
    expect(userRow?.brandName).toBe(family);

    await db
      .update(organizations)
      .set({ brandName: null })
      .where(eq(organizations.id, orgId));
    await db
      .update(users)
      .set({ brandName: null })
      .where(eq(users.id, ownerId));
  });

  it('rejects C1 controls U+0085 and U+009F on name and brand_name CHECKs', async () => {
    const { ownerId, orgId } = await seedOwnerOrg();

    for (const bad of [`A${C1_NEL}B`, `A${C1_APC}B`]) {
      await expect(
        db
          .update(organizations)
          .set({ name: bad })
          .where(eq(organizations.id, orgId)),
      ).rejects.toThrow();

      await expect(
        db
          .update(organizations)
          .set({ brandName: bad })
          .where(eq(organizations.id, orgId)),
      ).rejects.toThrow();

      await expect(
        db
          .update(users)
          .set({ brandName: bad })
          .where(eq(users.id, ownerId)),
      ).rejects.toThrow();
    }

    // Sanity: clean two-char update still works.
    await db
      .update(organizations)
      .set({ name: 'Ok' })
      .where(eq(organizations.id, orgId));
  });

  it('rejects Unicode White_Space at either edge on every checked column', async () => {
    const { ownerId, orgId } = await seedOwnerOrg();

    for (const whitespace of UNICODE_EDGE_SPACES) {
      for (const bad of [`${whitespace}Acme`, `Acme${whitespace}`]) {
        await expect(
          db
            .update(organizations)
            .set({ name: bad })
            .where(eq(organizations.id, orgId)),
        ).rejects.toThrow();
        await expect(
          db
            .update(organizations)
            .set({ brandName: bad })
            .where(eq(organizations.id, orgId)),
        ).rejects.toThrow();
        await expect(
          db
            .update(users)
            .set({ brandName: bad })
            .where(eq(users.id, ownerId)),
        ).rejects.toThrow();
      }
    }

    const interior = 'Acme\u00A0Group';
    await expect(
      db
        .update(organizations)
        .set({ name: interior, brandName: interior })
        .where(eq(organizations.id, orgId)),
    ).resolves.toBeDefined();
    await expect(
      db
        .update(users)
        .set({ brandName: interior })
        .where(eq(users.id, ownerId)),
    ).resolves.toBeDefined();
  });

  it('enforces visible-base, contextual emoji, and Persian ContextJ rules', async () => {
    const { ownerId, orgId } = await seedOwnerOrg();
    for (const invalid of [
      '\u200D\u200D',
      '\uFE0F\uFE0F',
      '\u{E0100}\u{E0100}',
      '\u0301\u0301',
      'A\u200DB',
      'A\u200CB',
      '\u200Cمی',
    ]) {
      await expect(
        db
          .update(organizations)
          .set({ name: invalid })
          .where(eq(organizations.id, orgId)),
      ).rejects.toThrow();
      await expect(
        db
          .update(users)
          .set({ brandName: invalid })
          .where(eq(users.id, ownerId)),
      ).rejects.toThrow();
    }

    const persian = 'می\u200Cرود';
    const emoji = '👨‍👩‍👧 Studio';
    const variation = '☕️ House';
    for (const valid of [persian, emoji, variation]) {
      await expect(
        db
          .update(organizations)
          .set({ name: valid, brandName: valid })
          .where(eq(organizations.id, orgId)),
      ).resolves.toBeDefined();
      await expect(
        db.update(users).set({ brandName: valid }).where(eq(users.id, ownerId)),
      ).resolves.toBeDefined();
    }
  });
});

describe('genesis display-name CHECK constraint reinstall idempotency', () => {
  beforeEach(async () => {
    await wipe();
    await dropConstraints();
  });

  afterAll(async () => {
    await ensureConstraints();
  });

  it('re-installs all three validated constraints idempotently and rejects invalid existing rows', async () => {
    const { orgId } = await seedOwnerOrg('Ok Co');

    // Plant C1 into organizations.name while constraints are dropped.
    await db
      .update(organizations)
      .set({ name: `A${C1_NEL}B` })
      .where(eq(organizations.id, orgId));

    await expect(ensureConstraints()).rejects.toThrow();

    // Repair and re-install twice to prove idempotency.
    await db
      .update(organizations)
      .set({ name: 'Ok Co', brandName: null })
      .where(eq(organizations.id, orgId));

    await expect(ensureConstraints()).resolves.toBeUndefined();
    await expect(ensureConstraints()).resolves.toBeUndefined();

    const constraints = await db.execute(sql`
      SELECT conname, convalidated
      FROM pg_constraint
      WHERE conname IN (
        'organizations_name_display_check',
        'organizations_brand_name_display_check',
        'users_brand_name_display_check'
      )
      ORDER BY conname
    `);
    expect(constraints).toEqual([
      {
        conname: 'organizations_brand_name_display_check',
        convalidated: true,
      },
      { conname: 'organizations_name_display_check', convalidated: true },
      { conname: 'users_brand_name_display_check', convalidated: true },
    ]);
  });
});
