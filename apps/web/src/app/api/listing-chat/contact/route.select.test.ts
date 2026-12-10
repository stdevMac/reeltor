import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const route = readFileSync(resolve(__dirname, 'route.ts'), 'utf8');

function listingSelect(): string {
  const match = route.match(
    /\.select\(\{([\s\S]*?)\}\)\s*\n\s*\.from\(listings\)/,
  );
  expect(match, 'missing listings column select').not.toBeNull();
  return match![1];
}

function conversationSelect(): string {
  const match = route.match(
    /\.select\(\{([\s\S]*?)\}\)\s*\n\s*\.from\(conversations\)/,
  );
  expect(match, 'missing conversations column select').not.toBeNull();
  return match![1];
}

describe('POST /api/listing-chat/contact column select', () => {
  it('never spreads listings or agentProfile into the handler', () => {
    const columns = listingSelect();
    expect(columns).not.toContain('listings,');
    expect(columns).not.toContain('listing: listings');
    expect(columns).not.toContain('agent: agentProfile');
    expect(columns).not.toContain('agentProfile,');
  });

  it('still selects listing identity, agent market, and notify fields', () => {
    const columns = listingSelect();
    expect(columns).toContain('listings.id');
    expect(columns).toContain('listings.userId');
    expect(columns).toContain('listings.orgId');
    expect(columns).toContain('agentProfile.market');
    expect(columns).toContain('agentProfile.displayName');
    expect(columns).toContain('users.email');
    expect(columns).toContain('users.locale');
  });

  it('never loads replyToken, pendingDraft, or adReferral from conversations', () => {
    const columns = conversationSelect();
    expect(columns).not.toContain('replyToken');
    expect(columns).not.toContain('pendingDraft');
    expect(columns).not.toContain('pendingViewingOffer');
    expect(columns).not.toContain('adReferral');
    expect(columns).not.toContain('buyerJid');
    expect(route).not.toMatch(/\.select\(\)\s*\n\s*\.from\(conversations\)/);
  });

  it('still selects conversation id, ownership, mode, and buyerLocale', () => {
    const columns = conversationSelect();
    expect(columns).toContain('conversations.id');
    expect(columns).toContain('conversations.userId');
    expect(columns).toContain('conversations.listingId');
    expect(columns).toContain('conversations.mode');
    expect(columns).toContain('conversations.buyerLocale');
  });
});
