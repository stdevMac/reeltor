import { describe, expect, it } from 'vitest';
import {
  marketCodeEnum,
  listings,
  agentProfile,
  agentFocusEnum,
  viewings,
  availabilityWindows,
  schedulingSettings,
  viewingStatusEnum,
  viewingSourceEnum,
  viewingOutcomeEnum,
  briefingSends,
  conversations,
  videos,
  users,
  registrationInvites,
  instanceSettings,
  usageCounters,
} from './schema';
import type { ListingFee } from './schema';

describe('market schema', () => {
  it('marketCodeEnum has the seven markets', () => {
    expect(marketCodeEnum.enumValues).toEqual(['AR', 'BR', 'UAE', 'US', 'MX', 'ES', 'UK']);
  });
  it('listings has fees + market, no expensasCents', () => {
    expect('fees' in listings).toBe(true);
    expect('market' in listings).toBe(true);
    expect('expensasCents' in listings).toBe(false);
  });
  it('agentProfile has market', () => {
    expect('market' in agentProfile).toBe(true);
  });
  it('ListingFee shape compiles', () => {
    const f: ListingFee = { key: 'expensas', amountCents: 5460_00, currency: 'ARS', cadence: 'monthly' };
    expect(f.currency).toBe('ARS');
  });
});

describe('video attempt generation schema', () => {
  it('exposes a durable generated attempt token on every video row', () => {
    expect(videos.attemptToken).toBeDefined();
    expect(videos.attemptToken.notNull).toBe(true);
    expect(videos.attemptToken.hasDefault).toBe(true);
    expect(videos.legacyAttemptToken).toBeDefined();
    expect(videos.legacyAttemptToken.notNull).toBe(false);
  });
});

describe('viewing scheduling schema', () => {
  it('exposes the three scheduling tables with key columns', () => {
    expect(viewings.startAt).toBeDefined();
    expect(viewings.endAt).toBeDefined();
    expect(viewings.status).toBeDefined();
    expect(viewings.holdExpiresAt).toBeDefined();
    expect(availabilityWindows.weekday).toBeDefined();
    expect(availabilityWindows.startMinute).toBeDefined();
    expect(schedulingSettings.slotLengthMin).toBeDefined();
    expect(schedulingSettings.holdExpiryHours).toBeDefined();
  });

  it('defines viewing status + source + outcome enum values', () => {
    expect(viewingStatusEnum.enumValues).toEqual([
      'pending', 'confirmed', 'declined', 'cancelled', 'expired', 'completed',
    ]);
    expect(viewingSourceEnum.enumValues).toEqual(['whatsapp_ai', 'public_page']);
    expect(viewingOutcomeEnum.enumValues).toEqual(['attended', 'no_show', 'cancelled_onsite']);
  });

  it('adds the per-listing acceptsViewings toggle', () => {
    expect(listings.acceptsViewings).toBeDefined();
  });
});

describe('open-source auth, settings, and quota schema', () => {
  it('adds credentials auth and role columns to users', () => {
    expect(users.passwordHash).toBeDefined();
    expect(users.passwordUpdatedAt).toBeDefined();
    expect(users.role).toBeDefined();
    expect(users.sessionVersion).toBeDefined();
    expect(users.failedLoginAttempts).toBeDefined();
    expect(users.lockedUntil).toBeDefined();
  });

  it('defines registration_invites, instance_settings, and usage_counters', () => {
    expect(registrationInvites.code).toBeDefined();
    expect(instanceSettings.key).toBeDefined();
    expect(instanceSettings.valueEncrypted).toBeDefined();
    expect(usageCounters.ownerUserId).toBeDefined();
    expect(usageCounters.periodKey).toBeDefined();
    expect(usageCounters.count).toBeDefined();
  });
});

describe('shared foundations schema', () => {
  it('agent_profile exposes agent_knowledge and interview fields', () => {
    expect('agentKnowledge' in agentProfile).toBe(true);
    expect(agentFocusEnum.enumValues).toEqual(['buyer_side', 'listing_side', 'both']);
    expect(agentProfile.focus).toBeDefined();
    expect(agentProfile.onboardingListingUrl).toBeDefined();
    expect(agentProfile.onboardingListingImportedAt).toBeDefined();
  });
  it('conversations exposes is_demo', () => {
    expect('isDemo' in conversations).toBe(true);
  });
  it('briefing_sends table has user_id + sent_date', () => {
    expect(briefingSends.userId).toBeDefined();
    expect(briefingSends.sentDate).toBeDefined();
  });
});
