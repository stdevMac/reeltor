import { describe, expect, it } from 'vitest';
import type { User } from '@reeltor/db';
import { toPublicMeUser } from './me-api-payload';

const createdAt = new Date('2026-09-07T12:00:00.000Z');

function user(overrides: Partial<User> = {}): User {
  return {
    id: 'u1',
    email: 'agent@example.com',
    emailVerified: createdAt,
    name: 'Agent',
    image: null,
    locale: 'en',
    brandName: 'Studio',
    brandLogoR2Key: 'uploads/u1/logo.png',
    firstLeadCelebratedAt: createdAt,
    marketingOptOutAt: null,
    passwordHash: 'scrypt$secret',
    passwordUpdatedAt: null,
    role: 'member',
    sessionVersion: 1,
    failedLoginAttempts: 0,
    lockedUntil: null,
    isDemo: false,
    activeOrgId: null,
    createdAt,
    ...overrides,
  };
}

describe('toPublicMeUser', () => {
  it('keeps profile fields and drops internal auth / unused timestamps', () => {
    const payload = toPublicMeUser(user());
    expect(payload).toEqual({
      id: 'u1',
      email: 'agent@example.com',
      name: 'Agent',
      image: null,
      locale: 'en',
      brandName: 'Studio',
      brandLogoR2Key: 'uploads/u1/logo.png',
      isDemo: false,
      activeOrgId: null,
      createdAt,
    });
    expect('passwordHash' in payload).toBe(false);
    expect('emailVerified' in payload).toBe(false);
    expect('firstLeadCelebratedAt' in payload).toBe(false);
    expect('marketingOptOutAt' in payload).toBe(false);
    expect(JSON.stringify(payload)).not.toContain('scrypt$secret');
  });
});
