import { runInThreadWorkspace } from '@reeltor/db';
import type { ThreadResumePayload } from '../outbox-publisher.js';
import type { Engine } from './engine';
import type { DrizzleMessageRecorder } from './message-recorder';
import type { WhatsappTransport } from './transport/index';

export interface ThreadResumeHandlerOptions {
  getEngine: () =>
    | Pick<Engine, 'resumeThread'>
    | null
    | Promise<Pick<Engine, 'resumeThread'> | null>;
  /** Null while the buyer's channel is down. */
  getTransport: (thread: {
    conversationId: string;
    buyerJid: string;
  }) => WhatsappTransport | null | Promise<WhatsappTransport | null>;
  messages: Pick<DrizzleMessageRecorder, 'loadOutboundConversation'>;
  hasServiceAccess: (scope: {
    userId: string;
    orgId: string | null;
  }) => Promise<boolean>;
}

/**
 * The agent gave a thread back to the AI from the inbox. Throws while nothing
 * can be sent, so the queue tries again.
 */
export function createThreadResumeHandler(
  opts: ThreadResumeHandlerOptions,
): (data: ThreadResumePayload) => Promise<void> {
  return async ({ command: { conversationId, buyerJid } }) => {
    const engine = await opts.getEngine();
    if (!engine || !(await opts.getTransport({ conversationId, buyerJid }))?.getOwnJid()) {
      throw new Error('thread resume: transport not connected');
    }
    const target = await opts.messages.loadOutboundConversation(
      conversationId,
      buyerJid,
    );
    if (!target || !(await opts.hasServiceAccess(target))) return;
    await runInThreadWorkspace(target, () => engine.resumeThread(buyerJid));
  };
}
