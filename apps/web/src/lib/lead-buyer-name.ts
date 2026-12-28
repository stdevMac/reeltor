import { sql } from 'drizzle-orm';
import { conversations, leads } from '@reeltor/db';

/** The name a lead goes by: from its chat, else from the contacts the agent imported. */
export const leadBuyerName = sql<
  string | null
>`COALESCE(NULLIF(TRIM(${conversations.buyerName}), ''), ${leads.preferences}->>'name')`;
