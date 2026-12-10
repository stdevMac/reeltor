import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/client';
import {
  organizations,
  orgInvitations,
  orgMembers,
  users,
} from '../src/schema';
import {
  createOrganization,
  hasDisallowedOrgNameChars,
  OrgError,
  ORG_NAME_MAX,
  resolveBrandName,
  resolveBrandLogoKey,
  safeBrandName,
  unicodeCodePointLength,
  unicodeCodePointSlice,
  validateBrandName,
  validateCompanyName,
} from '../src/org';

/** Supplementary-plane emoji (1 code point, 2 UTF-16 code units). */
const EMOJI = '🎯';

async function seedUser(brandName?: string | null): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({
      email: `${Math.random().toString(36).slice(2)}@test.local`,
      brandName: brandName ?? null,
    })
    .returning();
  if (!u) throw new Error('seed failed');
  return u.id;
}

/** Make `userId` an ACTIVE member of `orgId` with the org as their active org,
 *  mirroring how org.test.ts seeds a non-owner member. */
async function addMember(orgId: string, userId: string): Promise<void> {
  await db
    .insert(orgMembers)
    .values({ orgId, userId, role: 'agent', status: 'active' });
  await db.update(users).set({ activeOrgId: orgId }).where(eq(users.id, userId));
}

/** FK-safe cleanup (ledger first: credit_ledger.org_id is ON DELETE RESTRICT). */
async function wipe(): Promise<void> {
  await db.delete(orgInvitations);
  await db.delete(orgMembers);
  await db.update(users).set({ activeOrgId: null });
  await db.delete(organizations);
  await db.delete(users);
}

describe('validateCompanyName / validateBrandName', () => {
  it('accepts 2- and 80-code-point company names after trim', () => {
    expect(validateCompanyName('AB')).toEqual('AB');
    expect(validateCompanyName('  AB  ')).toEqual('AB');
    expect(validateCompanyName('A'.repeat(80))).toHaveLength(80);
  });

  it('rejects empty, 1-char, and 81-code-point company names', () => {
    expect(() => validateCompanyName('')).toThrowError('name_too_short');
    expect(() => validateCompanyName('A')).toThrowError('name_too_short');
    expect(() => validateCompanyName('A'.repeat(81))).toThrowError('name_too_long');
    expect(() => validateCompanyName(`  ${'A'.repeat(81)}  `)).toThrowError(
      'name_too_long',
    );
  });

  it('counts Unicode code points at emoji / supplementary-plane boundaries', () => {
    // 79 ASCII + 1 emoji = 80 code points (81 UTF-16 units) — must accept.
    const at80 = 'A'.repeat(79) + EMOJI;
    expect(unicodeCodePointLength(at80)).toBe(80);
    expect(at80.length).toBeGreaterThan(80); // UTF-16 would mis-count as too long
    expect(validateCompanyName(at80)).toBe(at80);
    expect(validateBrandName(at80)).toBe(at80);
    expect(unicodeCodePointLength(validateCompanyName(at80))).toBe(80);

    // Exactly 80 code points of ASCII — accept.
    const eighty = 'A'.repeat(80);
    expect(validateCompanyName(eighty)).toBe(eighty);

    // 81 code points (79 ASCII + emoji + B) — reject even though UTF-16 is higher.
    const at81 = 'A'.repeat(79) + EMOJI + 'B';
    expect(unicodeCodePointLength(at81)).toBe(81);
    expect(() => validateCompanyName(at81)).toThrowError('name_too_long');
    expect(() => validateBrandName(at81)).toThrowError('name_too_long');
  });

  it('clears empty brand and bounds non-empty brands to 2–80 code points', () => {
    expect(validateBrandName('')).toBeNull();
    expect(validateBrandName('   ')).toBeNull();
    expect(validateBrandName(null)).toBeNull();
    expect(validateBrandName(undefined)).toBeNull();
    expect(validateBrandName('AB')).toEqual('AB');
    expect(validateBrandName('  AB  ')).toEqual('AB');
    expect(validateBrandName('A'.repeat(80))).toHaveLength(80);
    expect(() => validateBrandName('A')).toThrowError('name_too_short');
    expect(() => validateBrandName('A'.repeat(81))).toThrowError('name_too_long');
  });

  it('NFC-normalizes before measuring (decomposed accents collapse)', () => {
    // "e" + combining acute is 2 code points; NFC → single "é".
    const decomposed = 'e\u0301';
    expect(unicodeCodePointLength(decomposed)).toBe(2);
    // Alone would pass min=2 pre-NFC but must become 1 code point → too short.
    expect(() => validateCompanyName(decomposed)).toThrowError('name_too_short');
    // Two decomposed letters → two composed code points after NFC.
    expect(validateCompanyName(`${decomposed}${decomposed}`)).toBe('éé');
    expect(validateBrandName(`  ${decomposed}X  `)).toBe('éX');
  });

  it('rejects control characters (Cc) on write', () => {
    expect(() => validateCompanyName('A\u0000B')).toThrowError('name_invalid');
    expect(() => validateCompanyName('AB\u0007')).toThrowError('name_invalid');
    expect(() => validateCompanyName('AB\u001f')).toThrowError('name_invalid');
    expect(() => validateCompanyName('AB\u007f')).toThrowError('name_invalid');
    expect(() => validateBrandName('A\u0000B')).toThrowError('name_invalid');
    expect(() => validateBrandName('Hi\nThere')).toThrowError('name_invalid');
    // Tab is Cc — reject (whitespace interior still ok via normal spaces).
    expect(() => validateCompanyName('A\tB')).toThrowError('name_invalid');
  });

  it('rejects unpaired UTF-16 surrogates on write', () => {
    const loneHigh = '\uD800';
    const loneLow = '\uDC00';
    expect(() => validateCompanyName(`A${loneHigh}B`)).toThrowError(
      'name_invalid',
    );
    expect(() => validateCompanyName(`A${loneLow}B`)).toThrowError(
      'name_invalid',
    );
    expect(() => validateBrandName(`${loneHigh}${loneHigh}`)).toThrowError(
      'name_invalid',
    );
    // Well-formed surrogate pair (emoji) still accepted.
    expect(validateCompanyName(`A${EMOJI}`)).toBe(`A${EMOJI}`);
  });

  it('allows ZWJ emoji sequences (Cf format, not Cc)', () => {
    // Family emoji uses ZWJ (U+200D) between code points.
    const family = '👨‍👩‍👧';
    expect(validateCompanyName(family)).toBe(family);
    expect(validateBrandName(family)).toBe(family);
    expect(validateCompanyName('☕️ House')).toBe('☕️ House');
  });

  it('requires a visible base and contextualizes variation selectors / ZWJ', () => {
    for (const name of [
      '\u200D\u200D',
      '\uFE0F\uFE0F',
      '\u{E0100}\u{E0100}',
      '\u0301\u0301',
      'A\u200DB',
      '\u200D🎯',
      '🎯\u200D',
    ]) {
      expect(() => validateCompanyName(name)).toThrowError('name_invalid');
      expect(() => validateBrandName(name)).toThrowError('name_invalid');
    }
    expect(validateCompanyName('漢\u{E0100}字')).toBe('漢\u{E0100}字');
  });

  it('allows Persian ContextJ ZWNJ but rejects isolated / cross-script joiners', () => {
    const persian = 'می\u200Cرود';
    expect(validateCompanyName(persian)).toBe(persian);
    expect(validateBrandName(persian)).toBe(persian);
    for (const spoof of ['A\u200CB', '\u200Cمی', 'می\u200C', 'م\u200CA']) {
      expect(() => validateCompanyName(spoof)).toThrowError('name_invalid');
      expect(() => validateBrandName(spoof)).toThrowError('name_invalid');
    }
  });

  it('rejects spoofing format / default-ignorable chars outside valid contexts', () => {
    const cases = [
      'A\u200BB', // ZWSP
      'A\u200EB', // LRM
      'A\u200FB', // RLM
      'A\u202AB', // LRE
      'A\u202EB', // RLO
      'A\u2066B', // LRI
      'A\u2069B', // PDI
      'A\u00ADB', // soft hyphen
      'A\uFEFFB', // BOM / ZWNBSP
      '\u200B\u200B', // blank-looking
    ];
    for (const name of cases) {
      expect(() => validateCompanyName(name)).toThrowError('name_invalid');
      expect(() => validateBrandName(name)).toThrowError('name_invalid');
    }
  });

  it('safeBrandName clips by code points and never emits lone surrogates', () => {
    // UTF-16 .slice(0, 80) on (79 ASCII + emoji) yields a lone high surrogate.
    const boundary = 'A'.repeat(79) + EMOJI;
    expect(boundary.length).toBe(81);
    const brokenUtf16 = boundary.slice(0, 80);
    expect(brokenUtf16.endsWith(EMOJI)).toBe(false);

    // Within bound: keep intact emoji.
    expect(safeBrandName(boundary)).toBe(boundary);
    expect(unicodeCodePointLength(safeBrandName(boundary)!)).toBe(80);
    expect(safeBrandName(boundary)!.endsWith(EMOJI)).toBe(true);

    // Over bound: clip to 80 code points with emoji fully intact.
    const oversize = 'A'.repeat(79) + EMOJI + 'EXTRA';
    const clipped = safeBrandName(oversize);
    expect(clipped).toBe(boundary);
    expect(unicodeCodePointLength(clipped!)).toBe(ORG_NAME_MAX);
    expect(clipped!.endsWith(EMOJI)).toBe(true);
    // No unpaired surrogates in the clipped result.
    expect(clipped).toBe(unicodeCodePointSlice(oversize, ORG_NAME_MAX));
    for (const ch of clipped!) {
      const cp = ch.codePointAt(0)!;
      expect(cp).toBeGreaterThanOrEqual(0);
      // Each iterated unit is a full code point (emoji is one element).
      expect(ch.length === 1 || ch.length === 2).toBe(true);
      if (ch.length === 2) {
        expect(cp).toBeGreaterThan(0xffff);
      }
    }
  });

  it('safeBrandName backtracks to a context-safe Unicode boundary', () => {
    const zwjPrefix = 'A'.repeat(78) + '👨';
    const zwnjPrefix = 'A'.repeat(78) + 'م';
    const contextualVs = 'A'.repeat(78) + '☕\uFE0F';
    const contextualIvs = 'A'.repeat(78) + '漢\u{E0100}';

    const cases = [
      { input: `${zwjPrefix}\u200D👩Z`, expected: zwjPrefix },
      { input: `${zwnjPrefix}\u200CیZ`, expected: zwnjPrefix },
      { input: `${contextualVs}XZ`, expected: contextualVs },
      { input: `${contextualIvs}字Z`, expected: contextualIvs },
    ];

    for (const { input, expected } of cases) {
      const clipped = safeBrandName(input);
      expect(clipped).toBe(expected);
      expect(unicodeCodePointLength(clipped!)).toBeLessThanOrEqual(
        ORG_NAME_MAX,
      );
      expect(hasDisallowedOrgNameChars(clipped!)).toBe(false);
    }
  });

  it('safeBrandName strips legacy controls and lone surrogates for render', () => {
    expect(safeBrandName('A\u0000B')).toBe('AB');
    expect(safeBrandName(`A\uD800B`)).toBe('AB');
    expect(safeBrandName('\u0000\u0001')).toBeNull();
  });

  it('safeBrandName strips format spoofers then re-normalizes/trims', () => {
    // Strip ZWSP first, then trim edge spaces the strip left behind.
    expect(safeBrandName('\u200B AB \u200B')).toBe('AB');
    expect(safeBrandName('A\u200BB')).toBe('AB');
    expect(safeBrandName('A\u00ADB')).toBe('AB');
    expect(safeBrandName('\u200B\u200C\uFEFF')).toBeNull();
    const family = '👨‍👩‍👧';
    expect(safeBrandName(family)).toBe(family);
    expect(safeBrandName('می\u200Cرود')).toBe('می\u200Cرود');
    expect(safeBrandName('\uFE0F\u200D\uFE0F')).toBeNull();
  });

  it('createOrganization enforces the company name bound at the DB boundary', async () => {
    await wipe();
    const ownerId = await seedUser();
    await expect(
      createOrganization({ ownerUserId: ownerId, name: 'A'.repeat(81) }),
    ).rejects.toMatchObject({ code: 'name_too_long' } satisfies Partial<OrgError>);
    await expect(
      createOrganization({ ownerUserId: ownerId, name: 'A\u0000B' }),
    ).rejects.toMatchObject({ code: 'name_invalid' } satisfies Partial<OrgError>);
    await expect(
      createOrganization({ ownerUserId: ownerId, name: 'A\u200BB' }),
    ).rejects.toMatchObject({ code: 'name_invalid' } satisfies Partial<OrgError>);
  });
});

describe('resolveBrandName', () => {
  beforeEach(wipe);

  it('(a) a member of a branded org gets the ORG brand', async () => {
    const ownerId = await seedUser();
    const { org } = await createOrganization({ ownerUserId: ownerId, name: 'Team' });
    await db
      .update(organizations)
      .set({ brandName: 'Palermo Realty' })
      .where(eq(organizations.id, org.id));
    const memberId = await seedUser('Agent Personal Brand');
    await addMember(org.id, memberId);

    expect(await resolveBrandName(memberId)).toBe('Palermo Realty');
    // The owner (also an active member) inherits the org brand too.
    expect(await resolveBrandName(ownerId)).toBe('Palermo Realty');
  });

  it('(b) a member of an un-branded org falls back to their personal brandName', async () => {
    const ownerId = await seedUser();
    const { org } = await createOrganization({ ownerUserId: ownerId, name: 'Team' });
    // org.brand_name stays NULL.
    const memberId = await seedUser('Agent Personal Brand');
    await addMember(org.id, memberId);

    expect(await resolveBrandName(memberId)).toBe('Agent Personal Brand');
  });

  it('(c) a solo user (no org) gets their personal brandName', async () => {
    const soloId = await seedUser('Solo Brand');
    expect(await resolveBrandName(soloId)).toBe('Solo Brand');
  });

  it('(d) all-null returns null', async () => {
    // Solo user with no personal brand.
    const soloId = await seedUser(null);
    expect(await resolveBrandName(soloId)).toBeNull();

    // Member of an un-branded org with no personal brand.
    const ownerId = await seedUser();
    const { org } = await createOrganization({ ownerUserId: ownerId, name: 'Team' });
    const memberId = await seedUser(null);
    await addMember(org.id, memberId);
    expect(await resolveBrandName(memberId)).toBeNull();
  });

  it("does not leak another org's brand on a dangling active_org_id", async () => {
    // A stale pointer with no ACTIVE membership must fall back to the personal
    // brand (getOrgContext returns null), never the pointed-at org's brand.
    const ownerId = await seedUser();
    const { org } = await createOrganization({ ownerUserId: ownerId, name: 'Team' });
    await db
      .update(organizations)
      .set({ brandName: 'Secret Org Brand' })
      .where(eq(organizations.id, org.id));
    const outsiderId = await seedUser('Outsider Brand');
    // Pointer set with NO org_members row.
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, outsiderId));

    expect(await resolveBrandName(outsiderId)).toBe('Outsider Brand');
  });

  it('returns max-length org and personal brands unchanged (80 code points)', async () => {
    // Migration 0093 + CHECK constraints refuse oversize brand_name on write.
    // Legacy oversize rows can no longer be planted for a DB-backed test;
    // clip behavior for unbounded input is covered by the safeBrandName unit
    // tests above. Here we prove the resolve path still returns a legal max
    // brand from both org and personal storage.
    const maxOrg = 'O'.repeat(ORG_NAME_MAX);
    const maxPersonal = 'P'.repeat(ORG_NAME_MAX);
    const ownerId = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: ownerId,
      name: 'Max Brand Team',
    });
    await db
      .update(organizations)
      .set({ brandName: maxOrg })
      .where(eq(organizations.id, org.id));
    expect(await resolveBrandName(ownerId)).toBe(maxOrg);

    const soloId = await seedUser(maxPersonal);
    expect(await resolveBrandName(soloId)).toBe(maxPersonal);
  });

  it('resolveBrandName preserves emoji at the 80 code-point boundary', async () => {
    // Exactly 80 code points ending in a supplementary-plane emoji. Must
    // round-trip through the DB CHECK and come back intact (no lone surrogate).
    const brandWithEmoji = 'O'.repeat(79) + EMOJI;
    expect(unicodeCodePointLength(brandWithEmoji)).toBe(ORG_NAME_MAX);
    const ownerId = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: ownerId,
      name: 'Emoji Brand Team',
    });
    await db
      .update(organizations)
      .set({ brandName: brandWithEmoji })
      .where(eq(organizations.id, org.id));

    const resolved = await resolveBrandName(ownerId);
    expect(resolved).toBe(brandWithEmoji);
    expect(unicodeCodePointLength(resolved!)).toBe(80);
    expect(resolved!.endsWith(EMOJI)).toBe(true);
  });

  // Oversize brand_name writes are rejected by organizations_brand_name_display_check
  // / users_brand_name_display_check (migration 0093). That constraint path is
  // covered by org-display-name-constraints.test.ts; planting oversize rows
  // here is no longer possible once the CHECK is installed.
});

describe('resolveBrandLogoKey', () => {
  beforeEach(wipe);

  async function seedUserWithLogo(
    brandLogoR2Key: string | null,
  ): Promise<{ id: string }> {
    const [u] = await db
      .insert(users)
      .values({
        email: `${Math.random().toString(36).slice(2)}@test.local`,
        brandLogoR2Key,
      })
      .returning();
    if (!u) throw new Error('seed failed');
    return { id: u.id };
  }

  async function seedOrgWithMember(opts: {
    orgBrandName: string | null;
    ownerBrandLogoR2Key: string | null;
    memberBrandLogoR2Key: string | null;
  }) {
    const owner = await seedUserWithLogo(opts.ownerBrandLogoR2Key);
    const { org } = await createOrganization({
      ownerUserId: owner.id,
      name: 'Logo Team',
    });
    if (opts.orgBrandName !== undefined) {
      await db
        .update(organizations)
        .set({ brandName: opts.orgBrandName })
        .where(eq(organizations.id, org.id));
    }
    const member = await seedUserWithLogo(opts.memberBrandLogoR2Key);
    await addMember(org.id, member.id);
    return { owner, member, org };
  }

  it('returns the member own logo when there is no org', async () => {
    const solo = await seedUserWithLogo('uploads/solo/logo.png');
    await expect(resolveBrandLogoKey(solo.id)).resolves.toBe(
      'uploads/solo/logo.png',
    );
  });

  it('prefers the org owner logo for a team member with a branded org', async () => {
    const { owner, member } = await seedOrgWithMember({
      orgBrandName: 'Grupo Norte',
      ownerBrandLogoR2Key: 'uploads/owner/company.png',
      memberBrandLogoR2Key: 'uploads/member/personal.png',
    });
    expect(owner.id).not.toBe(member.id);
    await expect(resolveBrandLogoKey(member.id)).resolves.toBe(
      'uploads/owner/company.png',
    );
  });

  it('falls back to the member logo when the org has no brand name', async () => {
    const { member } = await seedOrgWithMember({
      orgBrandName: null,
      ownerBrandLogoR2Key: 'uploads/owner/company.png',
      memberBrandLogoR2Key: 'uploads/member/personal.png',
    });
    await expect(resolveBrandLogoKey(member.id)).resolves.toBe(
      'uploads/member/personal.png',
    );
  });

  it('returns null when nobody uploaded a logo', async () => {
    const solo = await seedUserWithLogo(null);
    await expect(resolveBrandLogoKey(solo.id)).resolves.toBeNull();
  });
});
