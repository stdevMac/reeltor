import { and, eq, type SQL } from 'drizzle-orm';
import {
  actorRecordPredicate,
  conversations,
  db,
  resolveWorkspaceScope,
  threadNumberAgent,
} from '@reeltor/db';
import {
  DisabledTransport,
  isTelegramPeerJid,
  NotSentError,
  type MessagingTransport,
} from '@reeltor/messaging';
import { SEND_METHODS, sendThrough, type SendMethod } from './send-through';

type AnyFn = (...args: unknown[]) => unknown;

const isSend = (name: string | symbol): name is SendMethod =>
  (SEND_METHODS as ReadonlyArray<string | symbol>).includes(name);

/**
 * An agent's transport that answers each buyer from the number they wrote to,
 * which in a team can be a teammate's. Anything else stays on the agent's own.
 * What can be sent is up to the transport that sends it, also when the agent has
 * none, so every send exists here and throws `UnsupportedSendError` if need be.
 */
export function createThreadTransport(
  getOwn: () => MessagingTransport | null,
  /** Throws when that number cannot send right now. */
  transportForPeer: (peerJid: string) => Promise<MessagingTransport>,
): MessagingTransport {
  const notConnected: MessagingTransport = new DisabledTransport();
  return new Proxy(notConnected, {
    get(_target, name) {
      if (isSend(name)) {
        return async (peerJid: string, ...rest: unknown[]) =>
          sendThrough(
            await transportForPeer(peerJid),
            name,
            ...([peerJid, ...rest] as never),
          );
      }
      const own = getOwn() ?? notConnected;
      const value: unknown = Reflect.get(own, name);
      return typeof value === 'function' ? (value as AnyFn).bind(own) : value;
    },
  });
}

/** Which connected transport writes to a buyer. */
export function createThreadRouting(deps: {
  /** The agent's own transport, if it can write to this person now. */
  transportOf: (
    userId: string,
    peerJid: string,
  ) => Promise<MessagingTransport | null>;
  personalJidOf: (userId: string) => Promise<string | undefined>;
}) {
  const ofThread = async (
    where: SQL | undefined,
    peerJid: string,
  ): Promise<{ transport: MessagingTransport | null } | null> => {
    const [thread] = await db
      .select({
        id: conversations.id,
        userId: conversations.userId,
        orgId: conversations.orgId,
      })
      .from(conversations)
      .where(where)
      .limit(1);
    if (!thread) return null;
    // Everybody shares the one Telegram bot.
    const agent = isTelegramPeerJid(peerJid)
      ? thread.userId
      : await threadNumberAgent(db, thread);
    return { transport: await deps.transportOf(agent, peerJid) };
  };
  return {
    /** Null while that number is not connected. */
    async forConversation(
      conversationId: string,
      peerJid: string,
    ): Promise<MessagingTransport | null> {
      const thread = await ofThread(
        eq(conversations.id, conversationId),
        peerJid,
      );
      return thread?.transport ?? null;
    },
    /** For the engine of this agent, which also writes to the agent. */
    async forPeer(userId: string, peerJid: string): Promise<MessagingTransport> {
      const thread =
        peerJid === (await deps.personalJidOf(userId))
          ? null
          : await ofThread(
              and(
                actorRecordPredicate(
                  await resolveWorkspaceScope(userId),
                  conversations,
                ),
                eq(conversations.buyerJid, peerJid),
              ),
              peerJid,
            );
      const transport = thread
        ? thread.transport
        : await deps.transportOf(userId, peerJid);
      if (!transport) throw new NotSentError('WhatsApp is not connected');
      return transport;
    },
  };
}
