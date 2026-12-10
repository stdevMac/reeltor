import { describe, it, expect } from 'vitest';
import { decideAppGate } from '@/lib/app-gate';

const complete = { profileComplete: true };
const incomplete = { profileComplete: false };

describe('decideAppGate — incomplete profile', () => {
  it('sends an incomplete user on product routes to the interview', () => {
    expect(decideAppGate({ stripped: '/app/listings', ...incomplete }))
      .toEqual({ redirectTo: '/app/onboarding/interview' });
    expect(decideAppGate({ stripped: '/app/whatsapp', ...incomplete }))
      .toEqual({ redirectTo: '/app/onboarding/interview' });
    expect(decideAppGate({ stripped: '/app/inbox', ...incomplete }))
      .toEqual({ redirectTo: '/app/onboarding/interview' });
  });

  it('does not loop an incomplete user already on the interview route', () => {
    expect(decideAppGate({ stripped: '/app/onboarding/interview', ...incomplete }))
      .toEqual({ redirectTo: null });
  });
});

describe('decideAppGate — complete profile', () => {
  it('lets a complete user through to product routes', () => {
    expect(decideAppGate({ stripped: '/app/listings', ...complete }))
      .toEqual({ redirectTo: null });
    expect(decideAppGate({ stripped: '/app', ...complete }))
      .toEqual({ redirectTo: null });
  });
});

describe('decideAppGate — admin console (never interview-gated)', () => {
  it('lets an operator reach /app/admin regardless of profile state', () => {
    expect(decideAppGate({ stripped: '/app/admin', ...incomplete }))
      .toEqual({ redirectTo: null });
    expect(decideAppGate({ stripped: '/app/admin/users', ...incomplete }))
      .toEqual({ redirectTo: null });
    expect(decideAppGate({ stripped: '/app/admin/ops', ...complete }))
      .toEqual({ redirectTo: null });
  });
});

describe('decideAppGate — team pages (never interview-gated)', () => {
  it('lets an invited member with an incomplete profile reach /app/team/join', () => {
    expect(decideAppGate({ stripped: '/app/team/join', ...incomplete }))
      .toEqual({ redirectTo: null });
  });

  it('lets a manager reach /app/team without their own profile', () => {
    expect(decideAppGate({ stripped: '/app/team', ...incomplete }))
      .toEqual({ redirectTo: null });
  });

  it('does not exempt a lookalike prefix like /app/teams', () => {
    expect(decideAppGate({ stripped: '/app/teams', ...incomplete }))
      .toEqual({ redirectTo: '/app/onboarding/interview' });
  });
});

describe('decideAppGate — fail open', () => {
  it('no-ops when pathname is absent (stripped empty)', () => {
    expect(decideAppGate({ stripped: '', ...incomplete }))
      .toEqual({ redirectTo: null });
  });
});
