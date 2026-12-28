import { eq } from 'drizzle-orm';
import { agentProfile, db, users } from '@reeltor/db';

/**
 * The agent a buyer's thread belongs to now. In a team it need not be the agent
 * of the listing: alerts, the AI's introduction and the lead follow this one;
 * facts, calendar and bookings stay with the listing's.
 */
export async function loadThreadAgent(userId: string) {
  const [agent] = await db
    .select({
      email: users.email,
      locale: users.locale,
      name: users.name,
      displayName: agentProfile.displayName,
      bio: agentProfile.bio,
      webChatAiEnabled: agentProfile.webChatAiEnabled,
    })
    .from(users)
    .leftJoin(agentProfile, eq(agentProfile.userId, users.id))
    .where(eq(users.id, userId))
    .limit(1);
  if (!agent) throw new Error('thread agent not found');
  return {
    userId,
    email: agent.email,
    locale: agent.locale,
    displayName: agent.displayName ?? agent.name ?? agent.email,
    bio: agent.bio,
    webChatAiEnabled: agent.webChatAiEnabled ?? true,
  };
}
